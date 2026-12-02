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
import type { PlatformRole, PlatformWebAuthnCeremony, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';
import { AuthorizationDecisionService } from './authorization-decision.service';
import type { PlatformAuthorizationPrincipal } from './authorization-policy.service';
import { PlatformWebAuthnConfiguration } from './platform-webauthn.configuration';

const SUPPORTED_ALGORITHM_IDS = [-7, -257];
const CHALLENGE_TTL_MS = 4 * 60 * 1000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CREDENTIAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/;
const AAGUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LockedPlatformContext {
  session_id: string;
  user_id: string;
  staff_identity_id: string;
  principal_domain: string;
  assurance_level: string;
  assurance_at: Date | null;
  session_revoked_at: Date | null;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  user_status: string;
  staff_status: string;
  platform_role: PlatformRole;
  database_now: Date;
}

interface LockedChallenge {
  id: string;
  challenge_digest: string;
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

const verifiedPlatformWebAuthnAssertionBrand: unique symbol = Symbol(
  'verified-platform-webauthn-assertion',
);

export interface VerifiedPlatformWebAuthnAssertion {
  readonly [verifiedPlatformWebAuthnAssertionBrand]: true;
  readonly staffIdentityId: string;
  readonly sessionId: string;
  readonly challengeId: string;
  readonly credentialRecordId: string;
  readonly verifiedAt: number;
  readonly userVerified: true;
}

@Injectable()
export class PlatformWebAuthnService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationDecisionService,
    private readonly audit: SecurityAuditService,
    private readonly configuration: PlatformWebAuthnConfiguration,
  ) {}

  async beginRegistration(
    principal: PlatformAuthorizationPrincipal,
  ): Promise<
    PlatformWebAuthnChallengeResult<Awaited<ReturnType<typeof generateRegistrationOptions>>>
  > {
    await this.authorizeCredentialManagement(principal);
    const settings = this.configuration.getSettings();

    return this.prisma.$transaction(async (transaction) => {
      const context = await this.assertCurrentPlatformContext(transaction, principal);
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
        const context = await this.assertCurrentPlatformContext(transaction, principal);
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
  ): Promise<
    PlatformWebAuthnChallengeResult<Awaited<ReturnType<typeof generateAuthenticationOptions>>>
  > {
    await this.authorizeCredentialManagement(principal);
    const settings = this.configuration.getSettings();

    return this.prisma.$transaction(async (transaction) => {
      const context = await this.assertCurrentPlatformContext(transaction, principal);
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
        metadata: { authMethod: 'WEBAUTHN' },
      });

      return { challengeId: challenge.id, options };
    });
  }

  async completeAuthentication(
    principal: PlatformAuthorizationPrincipal,
    challengeId: string,
    response: AuthenticationResponseJSON,
  ): Promise<VerifiedPlatformWebAuthnAssertion> {
    await this.authorizeCredentialManagement(principal);
    this.assertResponseSize(response);

    const challenge = await this.consumeChallenge(principal, challengeId, 'AUTHENTICATION');
    const credentialId = this.getCredentialId(response);
    if (!credentialId) {
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'INVALID_CREDENTIAL_IDENTIFIER',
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
      );
      throw new UnauthorizedException('WebAuthn authentication could not be verified.');
    }

    try {
      const updated = await this.prisma.$transaction(async (transaction) => {
        const context = await this.assertCurrentPlatformContext(transaction, principal);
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
          metadata: { authMethod: 'WEBAUTHN' },
        });

        return Object.freeze({
          [verifiedPlatformWebAuthnAssertionBrand]: true as const,
          staffIdentityId: principal.staffIdentityId,
          sessionId: principal.sessionId!,
          challengeId,
          credentialRecordId: credential.id,
          verifiedAt: context.database_now.getTime(),
          userVerified: true as const,
        });
      });

      if (!updated) {
        await this.recordFailure(
          principal,
          'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
          'CREDENTIAL_STATE_CHANGED',
        );
        throw new UnauthorizedException('WebAuthn authentication could not be verified.');
      }
      return updated;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      await this.recordFailure(
        principal,
        'PLATFORM.WEBAUTHN_AUTHENTICATION_FAILED',
        'AUTHENTICATION_PERSISTENCE_FAILED',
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

  private async assertCurrentPlatformContext(
    transaction: Prisma.TransactionClient,
    principal: PlatformAuthorizationPrincipal,
  ): Promise<LockedPlatformContext> {
    const rows = await transaction.$queryRaw<LockedPlatformContext[]>`
      SELECT
        session."id"::text AS "session_id",
        session."user_id"::text AS "user_id",
        session."platform_staff_identity_id"::text AS "staff_identity_id",
        session."principal_domain"::text AS "principal_domain",
        session."assurance_level"::text AS "assurance_level",
        session."assurance_at",
        session."revoked_at" AS "session_revoked_at",
        session."idle_expires_at",
        session."absolute_expires_at",
        account."status"::text AS "user_status",
        staff."status"::text AS "staff_status",
        assignment."role"::text AS "platform_role",
        clock_timestamp() AS "database_now"
      FROM "browser_sessions" AS session
      INNER JOIN "users" AS account ON account."id" = session."user_id"
      INNER JOIN "platform_staff_identities" AS staff
        ON staff."id" = session."platform_staff_identity_id"
        AND staff."user_id" = account."id"
      INNER JOIN "platform_role_assignments" AS assignment
        ON assignment."staff_identity_id" = staff."id"
        AND assignment."revoked_at" IS NULL
        AND assignment."effective_at" <= clock_timestamp()
      WHERE session."id" = ${principal.sessionId!}::uuid
        AND session."user_id" = ${principal.userId}::uuid
        AND session."platform_staff_identity_id" = ${principal.staffIdentityId}::uuid
        AND session."principal_domain" = 'PLATFORM'
      FOR UPDATE OF session, account, staff, assignment
    `;

    const context = rows[0];
    if (
      rows.length !== 1 ||
      !context ||
      context.session_id !== principal.sessionId ||
      context.user_id !== principal.userId ||
      context.staff_identity_id !== principal.staffIdentityId ||
      context.principal_domain !== 'PLATFORM' ||
      context.assurance_level !== 'MFA_WEBAUTHN' ||
      !context.assurance_at ||
      context.assurance_at > context.database_now ||
      context.session_revoked_at !== null ||
      context.idle_expires_at <= context.database_now ||
      context.absolute_expires_at <= context.database_now ||
      context.user_status !== 'ACTIVE' ||
      context.staff_status !== 'ACTIVE' ||
      context.platform_role !== principal.role ||
      principal.mfaVerified !== true
    ) {
      throw new UnauthorizedException('Platform session is invalid or no longer available.');
    }

    return context;
  }

  private async consumeChallenge(
    principal: PlatformAuthorizationPrincipal,
    challengeId: string,
    ceremony: PlatformWebAuthnCeremony,
  ): Promise<{ challenge_digest: string }> {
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
        const context = await this.assertCurrentPlatformContext(transaction, principal);
        const rows = await transaction.$queryRaw<LockedChallenge[]>`
          SELECT challenge."id"::text AS "id", challenge."challenge_digest"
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
          data: { consumedAt: context.database_now },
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
          metadata: { authMethod: 'WEBAUTHN' },
        });

        return { challenge_digest: challengeRow.challenge_digest };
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
        metadata: { authMethod: 'WEBAUTHN', failureCategory },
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
