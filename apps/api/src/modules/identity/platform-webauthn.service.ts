import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from '@simplewebauthn/server';
import type { PlatformMfaStepUpPurpose, PlatformWebAuthnCeremony } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';
import { AuthorizationDecisionService } from './authorization-decision.service';
import type { PlatformAuthorizationPrincipal } from './authorization-policy.service';
import { PlatformWebAuthnConfiguration } from './platform-webauthn.configuration';
import { PlatformSessionContextService } from './platform-session-context.service';
import {
  digestPlatformMfaStepUpAction,
  digestPlatformMfaStepUpToken,
  normalizePlatformMfaStepUpAction,
  permissionForPlatformMfaStepUpPurpose,
  type PlatformMfaStepUpAction,
} from './platform-mfa-step-up.action';

const SUPPORTED_ALGORITHM_IDS = [-7, -257];
const CHALLENGE_TTL_MS = 4 * 60 * 1000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CREDENTIAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/;
const AAGUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LockedChallenge {
  id: string;
  challenge_digest: string;
  purpose: PlatformMfaStepUpPurpose | null;
  action_digest: string | null;
  database_now: Date;
}

interface LockedCredential {
  id: string;
  sign_count: bigint;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

export interface PlatformWebAuthnChallengeResult<TOptions> {
  challengeId: string;
  options: TOptions;
}

const issuedPlatformMfaStepUpEvidenceBrand: unique symbol = Symbol(
  'issued-platform-mfa-step-up-evidence',
);

export interface IssuedPlatformMfaStepUpEvidence {
  readonly [issuedPlatformMfaStepUpEvidenceBrand]: true;
  readonly token: string;
  readonly purpose: PlatformMfaStepUpPurpose;
  readonly expiresAt: number;
}

@Injectable()
export class PlatformWebAuthnService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationDecisionService,
    private readonly audit: SecurityAuditService,
    private readonly configuration: PlatformWebAuthnConfiguration,
    private readonly sessionContext: PlatformSessionContextService,
  ) {}

  async beginRegistration(
    principal: PlatformAuthorizationPrincipal,
  ): Promise<
    PlatformWebAuthnChallengeResult<Awaited<ReturnType<typeof generateRegistrationOptions>>>
  > {
    await this.authorizeCredentialManagement(principal);
    const settings = this.configuration.getSettings();

    return this.prisma.$transaction(async (transaction) => {
      const context = await this.sessionContext.lockActivePlatformSession(transaction, principal);
      const existingCredentials = await transaction.platformWebAuthnCredential.findMany({
        where: { staffIdentityId: principal.staffIdentityId, revokedAt: null },
        select: { credentialId: true, transports: true },
      });

      const options = await generateRegistrationOptions({
        rpName: settings.rpName,
        rpID: settings.rpId,
        userID: this.webAuthnUserId(principal.staffIdentityId),
        userName: `platform-staff-${principal.staffIdentityId.slice(0, 8)}`,
        userDisplayName: 'KIVORA Platform Staff',
        attestationType: 'none',
        authenticatorSelection: {
          residentKey: 'required',
          userVerification: 'required',
        },
        supportedAlgorithmIDs: SUPPORTED_ALGORITHM_IDS,
        timeout: CHALLENGE_TTL_MS,
        excludeCredentials: existingCredentials.map((credential) => ({
          id: credential.credentialId,
          ...(credential.transports.length > 0
            ? { transports: credential.transports as AuthenticatorTransport[] }
            : {}),
        })),
      });

      const challenge = await transaction.platformWebAuthnChallenge.create({
        data: {
          staffIdentityId: principal.staffIdentityId,
          browserSessionId: principal.sessionId!,
          ceremony: 'REGISTRATION',
          challengeDigest: this.digestChallenge(options.challenge),
          expiresAt: new Date(context.database_now.getTime() + CHALLENGE_TTL_MS),
        },
        select: { id: true },
      });

      await this.audit.record(transaction, {
        actorDomain: 'PLATFORM',
        actorUserId: principal.userId,
        actorStaffIdentityId: principal.staffIdentityId,
        sessionId: principal.sessionId,
        eventType: 'PLATFORM.WEBAUTHN_REGISTRATION_CHALLENGE_CREATED',
        targetType: 'PLATFORM_WEBAUTHN_CHALLENGE',
        targetId: challenge.id,
        outcome: 'SUCCEEDED',
        reasonCode: 'WEBAUTHN_CHALLENGE_CREATED',
        metadata: { authMethod: 'WEBAUTHN' },
      });

      return { challengeId: challenge.id, options };
    });
  }

  async completeRegistration(
    principal: PlatformAuthorizationPrincipal,
    challengeId: string,
    response: RegistrationResponseJSON,
  ): Promise<{ credentialRecordId: string; createdAt: Date }> {
    await this.authorizeCredentialManagement(principal);
    this.assertResponseSize(response);

    const challenge = await this.consumeChallenge(principal, challengeId, 'REGISTRATION');
    const settings = this.configuration.getSettings();

    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: (candidate) =>
          this.digestChallenge(candidate) === challenge.challenge_digest,
        expectedOrigin: settings.allowedOrigins,
        expectedRPID: settings.rpId,
        requireUserVerification: true,
        supportedAlgorithmIDs: SUPPORTED_ALGORITHM_IDS,
      });
    } catch {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_REGISTRATION_FAILED',
        'INVALID_REGISTRATION_RESPONSE',
      );
      throw new UnauthorizedException('WebAuthn registration could not be verified.');
    }

    if (!verification.verified || !verification.registrationInfo?.userVerified) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_REGISTRATION_FAILED',
        'USER_VERIFICATION_REQUIRED',
      );
      throw new UnauthorizedException('WebAuthn registration could not be verified.');
    }

    const info = verification.registrationInfo;
    const credential = info.credential;
    if (
      !CREDENTIAL_ID_PATTERN.test(credential.id) ||
      Buffer.from(credential.id, 'base64url').toString('base64url') !== credential.id ||
      !AAGUID_PATTERN.test(info.aaguid) ||
      !Number.isInteger(credential.counter) ||
      credential.counter < 0
    ) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_REGISTRATION_FAILED',
        'INVALID_CREDENTIAL_DATA',
      );
      throw new UnauthorizedException('WebAuthn registration could not be verified.');
    }

    try {
      const saved = await this.prisma.$transaction(async (transaction) => {
        const context = await this.sessionContext.lockActivePlatformSession(transaction, principal);
        const duplicate = await transaction.platformWebAuthnCredential.findUnique({
          where: { credentialId: credential.id },
          select: { id: true },
        });
        if (duplicate) {
          await this.audit.record(transaction, {
            actorDomain: 'PLATFORM',
            actorUserId: principal.userId,
            actorStaffIdentityId: principal.staffIdentityId,
            sessionId: principal.sessionId,
            eventType: 'PLATFORM.WEBAUTHN_REGISTRATION_FAILED',
            targetType: 'PLATFORM_STAFF_IDENTITY',
            targetId: principal.staffIdentityId,
            outcome: 'FAILED',
            reasonCode: 'WEBAUTHN_CREDENTIAL_ALREADY_REGISTERED',
            metadata: { authMethod: 'WEBAUTHN', failureCategory: 'CREDENTIAL_ALREADY_REGISTERED' },
          });
          return null;
        }

        const record = await transaction.platformWebAuthnCredential.create({
          data: {
            staffIdentityId: principal.staffIdentityId,
            credentialId: credential.id,
            publicKey: Buffer.from(credential.publicKey),
            signCount: BigInt(credential.counter),
            aaguid: info.aaguid,
            credentialDeviceType: info.credentialDeviceType,
            backedUp: info.credentialBackedUp,
            transports: credential.transports ?? [],
          },
          select: { id: true, createdAt: true },
        });

        await this.audit.record(transaction, {
          actorDomain: 'PLATFORM',
          actorUserId: principal.userId,
          actorStaffIdentityId: principal.staffIdentityId,
          sessionId: principal.sessionId,
          eventType: 'PLATFORM.WEBAUTHN_CREDENTIAL_REGISTERED',
          targetType: 'PLATFORM_WEBAUTHN_CREDENTIAL',
          targetId: record.id,
          outcome: 'SUCCEEDED',
          reasonCode: 'WEBAUTHN_CREDENTIAL_REGISTERED',
          metadata: { authMethod: 'WEBAUTHN' },
        });

        if (context.session_id !== principal.sessionId) {
          throw new UnauthorizedException('Platform session is no longer available.');
        }
        return record;
      });

      if (!saved) {
        throw new ConflictException('This authenticator is already registered.');
      }
      return { credentialRecordId: saved.id, createdAt: saved.createdAt };
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_REGISTRATION_FAILED',
        'REGISTRATION_PERSISTENCE_FAILED',
      );
      throw new UnauthorizedException('WebAuthn registration could not be completed.');
    }
  }

  async beginAuthentication(
    principal: PlatformAuthorizationPrincipal,
    action: PlatformMfaStepUpAction,
  ): Promise<
    PlatformWebAuthnChallengeResult<Awaited<ReturnType<typeof generateAuthenticationOptions>>>
  > {
    await this.authorizeCredentialManagement(principal);
    const normalizedAction = normalizePlatformMfaStepUpAction(action);
    await this.authorization.authorizePlatform(
      principal,
      permissionForPlatformMfaStepUpPurpose(normalizedAction.purpose),
    );
    const actionDigest = digestPlatformMfaStepUpAction(normalizedAction);
    const settings = this.configuration.getSettings();

    return this.prisma.$transaction(async (transaction) => {
      const context = await this.sessionContext.lockActivePlatformSession(transaction, principal);
      const credentials = await transaction.platformWebAuthnCredential.findMany({
        where: { staffIdentityId: principal.staffIdentityId, revokedAt: null },
        select: { credentialId: true, transports: true },
      });

      if (credentials.length === 0) {
        throw new ConflictException('No active platform WebAuthn credential is registered.');
      }

      const options = await generateAuthenticationOptions({
        rpID: settings.rpId,
        userVerification: 'required',
        timeout: CHALLENGE_TTL_MS,
        allowCredentials: credentials.map((credential) => ({
          id: credential.credentialId,
          ...(credential.transports.length > 0
            ? { transports: credential.transports as AuthenticatorTransport[] }
            : {}),
        })),
      });

      const challenge = await transaction.platformWebAuthnChallenge.create({
        data: {
          staffIdentityId: principal.staffIdentityId,
          browserSessionId: principal.sessionId!,
          ceremony: 'AUTHENTICATION',
          purpose: normalizedAction.purpose,
          actionDigest,
          challengeDigest: this.digestChallenge(options.challenge),
          expiresAt: new Date(context.database_now.getTime() + CHALLENGE_TTL_MS),
        },
        select: { id: true },
      });

      await this.audit.record(transaction, {
        actorDomain: 'PLATFORM',
        actorUserId: principal.userId,
        actorStaffIdentityId: principal.staffIdentityId,
        sessionId: principal.sessionId,
        eventType: 'PLATFORM.WEBAUTHN_AUTHENTICATION_CHALLENGE_CREATED',
        targetType: 'PLATFORM_WEBAUTHN_CHALLENGE',
        targetId: challenge.id,
        outcome: 'SUCCEEDED',
        reasonCode: 'WEBAUTHN_CHALLENGE_CREATED',
        metadata: { authMethod: 'WEBAUTHN', mfaPurpose: normalizedAction.purpose },
      });

      return { challengeId: challenge.id, options };
    });
  }

  async completeAuthentication(
    principal: PlatformAuthorizationPrincipal,
    challengeId: string,
    action: PlatformMfaStepUpAction,
    response: AuthenticationResponseJSON,
  ): Promise<IssuedPlatformMfaStepUpEvidence> {
    await this.authorizeCredentialManagement(principal);
    const normalizedAction = normalizePlatformMfaStepUpAction(action);
    this.assertResponseSize(response);

    const actionDigest = digestPlatformMfaStepUpAction(normalizedAction);
    const challenge = await this.consumeChallenge(principal, challengeId, 'AUTHENTICATION');
    if (
      challenge.purpose !== normalizedAction.purpose ||
      challenge.action_digest !== actionDigest
    ) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'PURPOSE_OR_ACTION_MISMATCH',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('WebAuthn authentication could not be verified.');
    }

    await this.authorization.authorizePlatform(
      principal,
      permissionForPlatformMfaStepUpPurpose(normalizedAction.purpose),
    );

    const credentialId = this.getCredentialId(response);
    if (!credentialId) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'INVALID_CREDENTIAL_IDENTIFIER',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('WebAuthn authentication could not be verified.');
    }

    const credential = await this.prisma.platformWebAuthnCredential.findFirst({
      where: {
        credentialId,
        staffIdentityId: principal.staffIdentityId,
        revokedAt: null,
      },
      select: {
        id: true,
        credentialId: true,
        publicKey: true,
        signCount: true,
        lastUsedAt: true,
        transports: true,
      },
    });

    if (!credential || credential.signCount > 4_294_967_295n) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'CREDENTIAL_NOT_AVAILABLE',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('WebAuthn authentication could not be verified.');
    }

    const expectedUserHandle = Buffer.from(this.webAuthnUserId(principal.staffIdentityId)).toString(
      'base64url',
    );
    if (
      response.response.userHandle !== null &&
      response.response.userHandle !== undefined &&
      response.response.userHandle !== expectedUserHandle
    ) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'USER_HANDLE_MISMATCH',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('WebAuthn authentication could not be verified.');
    }

    const settings = this.configuration.getSettings();
    let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
    try {
      const webAuthnCredential: WebAuthnCredential = {
        id: credential.credentialId,
        publicKey: new Uint8Array(credential.publicKey),
        counter: Number(credential.signCount),
        transports: credential.transports as AuthenticatorTransport[],
      };

      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (candidate) =>
          this.digestChallenge(candidate) === challenge.challenge_digest,
        expectedOrigin: settings.allowedOrigins,
        expectedRPID: settings.rpId,
        requireUserVerification: true,
        credential: webAuthnCredential,
      });
    } catch {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'INVALID_AUTHENTICATION_RESPONSE',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('WebAuthn authentication could not be verified.');
    }

    if (
      !verification.verified ||
      !verification.authenticationInfo.userVerified ||
      !Number.isInteger(verification.authenticationInfo.newCounter) ||
      verification.authenticationInfo.newCounter < 0
    ) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'USER_VERIFICATION_REQUIRED',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('WebAuthn authentication could not be verified.');
    }

    try {
      const issued = await this.prisma.$transaction(async (transaction) => {
        const context = await this.sessionContext.lockActivePlatformSession(transaction, principal);
        const locked = await transaction.$queryRaw<LockedCredential[]>`
          SELECT
            credential."id"::text AS "id",
            credential."sign_count",
            credential."last_used_at",
            credential."revoked_at"
          FROM "platform_webauthn_credentials" AS credential
          WHERE credential."id" = ${credential.id}::uuid
            AND credential."staff_identity_id" = ${principal.staffIdentityId}::uuid
          FOR UPDATE
        `;

        const currentCredential = locked[0];
        if (
          !currentCredential ||
          currentCredential.revoked_at !== null ||
          currentCredential.sign_count !== credential.signCount ||
          (currentCredential.last_used_at?.getTime() ?? null) !==
            (credential.lastUsedAt?.getTime() ?? null)
        ) {
          return null;
        }

        const nextCounter = BigInt(verification.authenticationInfo.newCounter);
        if (nextCounter < credential.signCount) {
          return null;
        }

        await transaction.platformWebAuthnCredential.update({
          where: { id: credential.id },
          data: {
            signCount: nextCounter,
            backedUp: verification.authenticationInfo.credentialBackedUp,
            lastUsedAt: context.database_now,
          },
        });

        await this.audit.record(transaction, {
          actorDomain: 'PLATFORM',
          actorUserId: principal.userId,
          actorStaffIdentityId: principal.staffIdentityId,
          sessionId: principal.sessionId,
          eventType: 'PLATFORM.WEBAUTHN_AUTHENTICATION_SUCCEEDED',
          targetType: 'PLATFORM_WEBAUTHN_CREDENTIAL',
          targetId: credential.id,
          outcome: 'SUCCEEDED',
          reasonCode: 'WEBAUTHN_ASSERTION_VERIFIED',
          metadata: { authMethod: 'WEBAUTHN', mfaPurpose: normalizedAction.purpose },
        });

        const token = randomBytes(32).toString('base64url');
        const tokenDigest = digestPlatformMfaStepUpToken(token);
        if (!tokenDigest || !challenge.purpose || !challenge.action_digest) {
          throw new Error('Verified WebAuthn challenge is missing step-up evidence binding.');
        }

        const evidence = await transaction.platformMfaStepUpEvidence.create({
          data: {
            staffIdentityId: principal.staffIdentityId,
            browserSessionId: principal.sessionId!,
            challengeId: challenge.id,
            purpose: challenge.purpose,
            actionDigest: challenge.action_digest,
            tokenDigest,
            verifiedAt: context.database_now,
            expiresAt: new Date(context.database_now.getTime() + 2 * 60 * 1000),
          },
          select: { id: true, expiresAt: true },
        });

        await this.audit.record(transaction, {
          actorDomain: 'PLATFORM',
          actorUserId: principal.userId,
          actorStaffIdentityId: principal.staffIdentityId,
          sessionId: principal.sessionId,
          eventType: 'PLATFORM.MFA_STEP_UP_ISSUED',
          targetType: 'PLATFORM_MFA_STEP_UP_EVIDENCE',
          targetId: evidence.id,
          outcome: 'SUCCEEDED',
          reasonCode: 'MFA_STEP_UP_ISSUED',
          metadata: { authMethod: 'WEBAUTHN', mfaPurpose: normalizedAction.purpose },
        });

        return Object.freeze({
          [issuedPlatformMfaStepUpEvidenceBrand]: true as const,
          token,
          purpose: normalizedAction.purpose,
          expiresAt: evidence.expiresAt.getTime(),
        });
      });

      if (!issued) {
        await this.recordFailure(
          principal,
          'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
          'CREDENTIAL_STATE_CHANGED',
          normalizedAction.purpose,
        );
        throw new UnauthorizedException('WebAuthn authentication could not be verified.');
      }
      return issued;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        await this.recordFailure(
          principal,
          'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
          'SESSION_REVALIDATION_FAILED',
          normalizedAction.purpose,
        );
        throw error;
      }
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'AUTHENTICATION_PERSISTENCE_FAILED',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('WebAuthn authentication could not be completed.');
    }
  }

  private async authorizeCredentialManagement(
    principal: PlatformAuthorizationPrincipal,
  ): Promise<void> {
    if (
      principal.domain !== 'PLATFORM' ||
      principal.sessionPrincipalDomain !== 'PLATFORM' ||
      principal.staffStatus !== 'ACTIVE' ||
      principal.mfaVerified !== true ||
      !principal.sessionId ||
      !UUID_PATTERN.test(principal.sessionId)
    ) {
      throw new UnauthorizedException('An active platform session is required.');
    }
    await this.authorization.authorizePlatform(principal, 'platform.mfa.credential.manage');
  }

  private async consumeChallenge(
    principal: PlatformAuthorizationPrincipal,
    challengeId: string,
    ceremony: PlatformWebAuthnCeremony,
  ): Promise<{
    id: string;
    challenge_digest: string;
    purpose: PlatformMfaStepUpPurpose | null;
    action_digest: string | null;
  }> {
    if (!UUID_PATTERN.test(challengeId)) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_CHALLENGE_REJECTED',
        'INVALID_CHALLENGE_REFERENCE',
      );
      throw new UnauthorizedException('WebAuthn challenge is invalid or no longer available.');
    }

    try {
      return await this.prisma.$transaction(async (transaction) => {
        const context = await this.sessionContext.lockActivePlatformSession(transaction, principal);
        const rows = await transaction.$queryRaw<LockedChallenge[]>`
          SELECT
            challenge."id"::text AS "id",
            challenge."challenge_digest",
            challenge."purpose"::text AS "purpose",
            challenge."action_digest",
            clock_timestamp() AS "database_now"
          FROM "platform_webauthn_challenges" AS challenge
          WHERE challenge."id" = ${challengeId}::uuid
            AND challenge."staff_identity_id" = ${principal.staffIdentityId}::uuid
            AND challenge."browser_session_id" = ${principal.sessionId!}::uuid
            AND challenge."principal_domain" = 'PLATFORM'
            AND challenge."ceremony" = ${ceremony}::"platform_webauthn_ceremony"
            AND challenge."consumed_at" IS NULL
            AND challenge."expires_at" > ${context.database_now}
          FOR UPDATE
        `;

        const challengeRow = rows[0];
        if (!challengeRow) {
          throw new UnauthorizedException('WebAuthn challenge is invalid or no longer available.');
        }

        await transaction.platformWebAuthnChallenge.update({
          where: { id: challengeId },
          data: { consumedAt: challengeRow.database_now },
        });

        await this.audit.record(transaction, {
          actorDomain: 'PLATFORM',
          actorUserId: principal.userId,
          actorStaffIdentityId: principal.staffIdentityId,
          sessionId: principal.sessionId,
          eventType: 'PLATFORM.WEBAUTHN_CHALLENGE_CONSUMED',
          targetType: 'PLATFORM_WEBAUTHN_CHALLENGE',
          targetId: challengeId,
          outcome: 'SUCCEEDED',
          reasonCode: 'WEBAUTHN_CHALLENGE_CONSUMED',
          metadata: {
            authMethod: 'WEBAUTHN',
            ...(challengeRow.purpose ? { mfaPurpose: challengeRow.purpose } : {}),
          },
        });

        return {
          id: challengeRow.id,
          challenge_digest: challengeRow.challenge_digest,
          purpose: challengeRow.purpose,
          action_digest: challengeRow.action_digest,
        };
      });
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        await this.recordFailure(
          principal,
          'PLATFORM.WEBAUTHN_CHALLENGE_REJECTED',
          'CHALLENGE_REJECTED',
        );
        throw error;
      }
      throw error;
    }
  }

  private async recordFailure(
    principal: PlatformAuthorizationPrincipal,
    eventType: string,
    failureCategory: string,
    purpose?: PlatformMfaStepUpPurpose,
  ): Promise<void> {
    await this.prisma.$transaction((transaction) =>
      this.audit.record(transaction, {
        actorDomain: 'PLATFORM',
        actorUserId: principal.userId,
        actorStaffIdentityId: principal.staffIdentityId,
        sessionId: principal.sessionId ?? null,
        eventType,
        targetType: 'PLATFORM_STAFF_IDENTITY',
        targetId: principal.staffIdentityId,
        outcome: 'FAILED',
        reasonCode: failureCategory,
        metadata: {
          authMethod: 'WEBAUTHN',
          failureCategory,
          ...(purpose ? { mfaPurpose: purpose } : {}),
        },
      }),
    );
  }

  private webAuthnUserId(staffIdentityId: string): Uint8Array<ArrayBuffer> {
    const digest = createHash('sha256')
      .update('KIVORA:PLATFORM:WEBAUTHN:USER:')
      .update(staffIdentityId)
      .digest();
    const userIdBuffer = new ArrayBuffer(32);
    const userId = new Uint8Array(userIdBuffer) as Uint8Array<ArrayBuffer>;
    userId.set(digest);
    return userId;
  }

  private digestChallenge(challenge: string): string {
    return createHash('sha256').update(challenge, 'utf8').digest('hex');
  }

  private getCredentialId(response: AuthenticationResponseJSON): string | null {
    const id = response?.id;
    if (
      typeof id !== 'string' ||
      !CREDENTIAL_ID_PATTERN.test(id) ||
      Buffer.from(id, 'base64url').length === 0 ||
      Buffer.from(id, 'base64url').toString('base64url') !== id
    ) {
      return null;
    }
    return id;
  }

  private assertResponseSize(response: unknown): void {
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(response);
    } catch {
      throw new UnauthorizedException('WebAuthn response is invalid.');
    }

    if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_RESPONSE_BYTES) {
      throw new UnauthorizedException('WebAuthn response is invalid.');
    }
  }
}
