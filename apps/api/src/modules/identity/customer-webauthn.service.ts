import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
} from '@simplewebauthn/server';
import type { CustomerMfaStepUpPurpose } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';
import type { CustomerAuthorizationPrincipal } from './authorization-policy.service';
import { AuthorizationPolicyService } from './authorization-policy.service';
import {
  createCustomerMfaStepUpToken,
  digestCustomerMfaStepUpToken,
  normalizeCustomerMfaStepUpAction,
  type CustomerMfaStepUpAction,
} from './customer-mfa-step-up.action';
import { CustomerSessionContextService } from './customer-session-context.service';
import { CustomerWebAuthnConfiguration } from './customer-webauthn.configuration';
import { CustomerWebAuthnVerifier } from './customer-webauthn.verifier';
import {
  assertCustomerWebAuthnResponseSize,
  digestCustomerWebAuthnChallenge,
  type VerifiedCustomerAuthentication,
} from './customer-webauthn.policy';

const CHALLENGE_TTL_MS = 4 * 60 * 1000;
const STEP_UP_EVIDENCE_TTL_MS = 2 * 60 * 1000;
const MAX_SIGNATURE_COUNTER = 4_294_967_295n;
const CREDENTIAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface LockedCustomerChallenge {
  id: string;
  challenge_digest: string;
  purpose: CustomerMfaStepUpPurpose;
  action_digest: string;
  database_now: Date;
}

interface LockedCustomerCredential {
  id: string;
  sign_count: bigint;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

export interface CustomerWebAuthnChallengeResult<TOptions> {
  challengeId: string;
  options: TOptions;
}

const issuedCustomerMfaStepUpEvidenceBrand: unique symbol = Symbol(
  'issued-customer-mfa-step-up-evidence',
);

export interface IssuedCustomerMfaStepUpEvidence {
  readonly [issuedCustomerMfaStepUpEvidenceBrand]: true;
  readonly token: string;
  readonly purpose: CustomerMfaStepUpPurpose;
  readonly expiresAt: number;
}

/**
 * CUSTOMER assertion orchestration. This is not an HTTP controller: callers
 * must still use the CUSTOMER cookie/Origin guard and consume the returned
 * evidence in the same transaction as the protected mutation.
 */
@Injectable()
export class CustomerWebAuthnService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationPolicy: AuthorizationPolicyService,
    private readonly audit: SecurityAuditService,
    private readonly configuration: CustomerWebAuthnConfiguration,
    private readonly sessionContext: CustomerSessionContextService,
    private readonly verifier: CustomerWebAuthnVerifier,
  ) {}

  async beginAuthentication(
    principal: CustomerAuthorizationPrincipal,
    action: CustomerMfaStepUpAction,
  ): Promise<
    CustomerWebAuthnChallengeResult<Awaited<ReturnType<typeof generateAuthenticationOptions>>>
  > {
    const normalizedAction = normalizeCustomerMfaStepUpAction(principal, action);

    // Eligibility preflight only; it does not elevate session assurance.
    this.authorizationPolicy.authorizeCustomer(principal, normalizedAction.permission, {
      ...normalizedAction.context,
      stepUpVerified: true,
    });

    const settings = this.configuration.getSettings();

    return this.prisma.$transaction(async (transaction) => {
      const context = await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const credentials = await transaction.customerWebAuthnCredential.findMany({
        where: { userId: principal.userId, revokedAt: null },
        select: { credentialId: true, transports: true },
      });

      if (credentials.length === 0) {
        throw new ConflictException('No active CUSTOMER passkey is registered.');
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

      const challenge = await transaction.customerWebAuthnChallenge.create({
        data: {
          userId: principal.userId,
          organizationId: principal.organizationId,
          membershipId: principal.membershipId,
          browserSessionId: principal.sessionId,
          principalDomain: 'CUSTOMER',
          ceremony: 'AUTHENTICATION',
          purpose: normalizedAction.purpose,
          actionDigest: normalizedAction.actionDigest,
          challengeDigest: digestCustomerWebAuthnChallenge(options.challenge),
          expiresAt: new Date(context.databaseNow.getTime() + CHALLENGE_TTL_MS),
        },
        select: { id: true },
      });

      await this.audit.record(transaction, {
        actorDomain: 'CUSTOMER',
        actorUserId: principal.userId,
        organizationId: principal.organizationId,
        sessionId: principal.sessionId,
        eventType: 'CUSTOMER.WEBAUTHN_AUTHENTICATION_CHALLENGE_CREATED',
        targetType: 'CUSTOMER_WEBAUTHN_CHALLENGE',
        targetId: challenge.id,
        outcome: 'SUCCEEDED',
        reasonCode: 'WEBAUTHN_CHALLENGE_CREATED',
        metadata: {
          authMethod: 'WEBAUTHN',
          mfaPurpose: normalizedAction.purpose,
        },
      });

      return { challengeId: challenge.id, options };
    });
  }

  async completeAuthentication(
    principal: CustomerAuthorizationPrincipal,
    challengeId: string,
    action: CustomerMfaStepUpAction,
    response: AuthenticationResponseJSON,
  ): Promise<IssuedCustomerMfaStepUpEvidence> {
    const normalizedAction = normalizeCustomerMfaStepUpAction(principal, action);
    assertCustomerWebAuthnResponseSize(response);

    const challenge = await this.consumeChallenge(principal, challengeId);
    if (
      challenge.purpose !== normalizedAction.purpose ||
      challenge.action_digest !== normalizedAction.actionDigest
    ) {
      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
        'PURPOSE_OR_ACTION_MISMATCH',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be verified.');
    }

    try {
      this.authorizationPolicy.authorizeCustomer(principal, normalizedAction.permission, {
        ...normalizedAction.context,
        stepUpVerified: true,
      });
    } catch {
      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
        'AUTHORIZATION_REVOKED',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be verified.');
    }

    const credentialId = this.getCredentialId(response);
    if (!credentialId) {
      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
        'INVALID_CREDENTIAL_IDENTIFIER',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be verified.');
    }

    const credential = await this.prisma.customerWebAuthnCredential.findFirst({
      where: {
        credentialId,
        userId: principal.userId,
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

    if (!credential || credential.signCount > MAX_SIGNATURE_COUNTER) {
      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
        'CREDENTIAL_NOT_AVAILABLE',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be verified.');
    }

    let verification: VerifiedCustomerAuthentication;
    try {
      verification = await this.verifier.verifyAuthentication(
        response,
        challenge.challenge_digest,
        this.expectedUserHandle(principal.userId),
        {
          credentialId: credential.credentialId,
          publicKey: new Uint8Array(credential.publicKey),
          signCount: Number(credential.signCount),
          transports: credential.transports,
        },
      );
    } catch {
      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
        'INVALID_AUTHENTICATION_RESPONSE',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be verified.');
    }

    if (verification.newCounter > Number(MAX_SIGNATURE_COUNTER)) {
      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
        'INVALID_SIGNATURE_COUNTER',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be verified.');
    }

    let issued: IssuedCustomerMfaStepUpEvidence | null;
    try {
      issued = await this.prisma.$transaction(async (transaction) => {
        const context = await this.sessionContext.lockActiveCustomerSession(transaction, principal);
        const locked = await transaction.$queryRawUnsafe<LockedCustomerCredential[]>(
          'SELECT credential."id"::text AS "id", credential."sign_count", ' +
            'credential."last_used_at", credential."revoked_at" ' +
            'FROM "customer_webauthn_credentials" AS credential ' +
            'WHERE credential."id" = $1::uuid AND credential."user_id" = $2::uuid FOR UPDATE',
          credential.id,
          principal.userId,
        );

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

        const nextCounter = BigInt(verification.newCounter);
        if (nextCounter < credential.signCount) {
          return null;
        }

        await transaction.customerWebAuthnCredential.update({
          where: { id: credential.id },
          data: {
            signCount: nextCounter,
            credentialDeviceType: verification.credentialDeviceType,
            backedUp: verification.backedUp,
            lastUsedAt: context.databaseNow,
          },
        });

        await this.audit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: principal.userId,
          organizationId: principal.organizationId,
          sessionId: principal.sessionId,
          eventType: 'CUSTOMER.WEBAUTHN_AUTHENTICATION_SUCCEEDED',
          targetType: 'CUSTOMER_WEBAUTHN_CREDENTIAL',
          targetId: credential.id,
          outcome: 'SUCCEEDED',
          reasonCode: 'WEBAUTHN_ASSERTION_VERIFIED',
          metadata: {
            authMethod: 'WEBAUTHN',
            mfaPurpose: normalizedAction.purpose,
          },
        });

        const token = createCustomerMfaStepUpToken();
        const tokenDigest = digestCustomerMfaStepUpToken(token);
        if (!tokenDigest || !challenge.purpose || !challenge.action_digest) {
          throw new Error('Verified CUSTOMER WebAuthn challenge has no step-up binding.');
        }

        const evidence = await transaction.customerMfaStepUpEvidence.create({
          data: {
            userId: principal.userId,
            organizationId: principal.organizationId,
            membershipId: principal.membershipId,
            browserSessionId: principal.sessionId,
            challengeId: challenge.id,
            purpose: challenge.purpose,
            actionDigest: challenge.action_digest,
            tokenDigest,
            verifiedAt: context.databaseNow,
            expiresAt: new Date(context.databaseNow.getTime() + STEP_UP_EVIDENCE_TTL_MS),
          },
          select: { id: true, expiresAt: true },
        });

        await this.audit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: principal.userId,
          organizationId: principal.organizationId,
          sessionId: principal.sessionId,
          eventType: 'CUSTOMER.MFA_STEP_UP_ISSUED',
          targetType: 'CUSTOMER_MFA_STEP_UP_EVIDENCE',
          targetId: evidence.id,
          outcome: 'SUCCEEDED',
          reasonCode: 'MFA_STEP_UP_ISSUED',
          metadata: {
            authMethod: 'WEBAUTHN',
            mfaPurpose: normalizedAction.purpose,
          },
        });

        return Object.freeze({
          [issuedCustomerMfaStepUpEvidenceBrand]: true as const,
          token,
          purpose: normalizedAction.purpose,
          expiresAt: evidence.expiresAt.getTime(),
        });
      });

    } catch (error) {
      if (error instanceof UnauthorizedException) {
        await this.recordFailure(
          principal,
          'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
          'SESSION_REVALIDATION_FAILED',
          normalizedAction.purpose,
        );
        throw error;
      }

      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
        'AUTHENTICATION_PERSISTENCE_FAILED',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be completed.');
    }

    if (!issued) {
      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_AUTHENTICATION_FAILED',
        'CREDENTIAL_STATE_CHANGED',
        normalizedAction.purpose,
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be verified.');
    }

    return issued;
  }

  private async consumeChallenge(
    principal: CustomerAuthorizationPrincipal,
    challengeId: string,
  ): Promise<{
    id: string;
    challenge_digest: string;
    purpose: CustomerMfaStepUpPurpose;
    action_digest: string;
  }> {
    if (!UUID_PATTERN.test(challengeId)) {
      await this.recordFailure(
        principal,
        'CUSTOMER.WEBAUTHN_CHALLENGE_REJECTED',
        'INVALID_CHALLENGE_REFERENCE',
      );
      throw new UnauthorizedException('CUSTOMER WebAuthn challenge is invalid or unavailable.');
    }

    try {
      return await this.prisma.$transaction(async (transaction) => {
        await this.sessionContext.lockActiveCustomerSession(transaction, principal);
        const rows = await transaction.$queryRawUnsafe<LockedCustomerChallenge[]>(
          'SELECT challenge."id"::text AS "id", challenge."challenge_digest", ' +
            'challenge."purpose"::text AS "purpose", challenge."action_digest", ' +
            'clock_timestamp() AS "database_now" ' +
            'FROM "customer_webauthn_challenges" AS challenge ' +
            'WHERE challenge."id" = $1::uuid AND challenge."user_id" = $2::uuid ' +
            'AND challenge."organization_id" = $3::uuid AND challenge."membership_id" = $4::uuid ' +
            'AND challenge."browser_session_id" = $5::uuid ' +
            "AND challenge.\"principal_domain\" = 'CUSTOMER' " +
            "AND challenge.\"ceremony\" = 'AUTHENTICATION' " +
            'AND challenge."consumed_at" IS NULL ' +
            'AND challenge."expires_at" > clock_timestamp() FOR UPDATE',
          challengeId,
          principal.userId,
          principal.organizationId,
          principal.membershipId,
          principal.sessionId,
        );

        const challenge = rows[0];
        if (!challenge) {
          throw new UnauthorizedException(
            'CUSTOMER WebAuthn challenge is invalid or unavailable.',
          );
        }

        await transaction.customerWebAuthnChallenge.update({
          where: { id: challengeId },
          data: { consumedAt: challenge.database_now },
        });

        await this.audit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: principal.userId,
          organizationId: principal.organizationId,
          sessionId: principal.sessionId,
          eventType: 'CUSTOMER.WEBAUTHN_CHALLENGE_CONSUMED',
          targetType: 'CUSTOMER_WEBAUTHN_CHALLENGE',
          targetId: challengeId,
          outcome: 'SUCCEEDED',
          reasonCode: 'WEBAUTHN_CHALLENGE_CONSUMED',
          metadata: {
            authMethod: 'WEBAUTHN',
            mfaPurpose: challenge.purpose,
          },
        });

        return {
          id: challenge.id,
          challenge_digest: challenge.challenge_digest,
          purpose: challenge.purpose,
          action_digest: challenge.action_digest,
        };
      });
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        await this.recordFailure(
          principal,
          'CUSTOMER.WEBAUTHN_CHALLENGE_REJECTED',
          'CHALLENGE_REJECTED',
        );
      }
      throw error;
    }
  }

  private async recordFailure(
    principal: CustomerAuthorizationPrincipal,
    eventType: string,
    failureCategory: string,
    purpose?: CustomerMfaStepUpPurpose,
  ): Promise<void> {
    await this.prisma.$transaction((transaction) =>
      this.audit.record(transaction, {
        actorDomain: 'CUSTOMER',
        actorUserId: principal.userId,
        organizationId: principal.organizationId,
        sessionId: principal.sessionId,
        eventType,
        targetType: 'CUSTOMER_MEMBERSHIP',
        targetId: principal.membershipId,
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

  private expectedUserHandle(userId: string): string {
    return createHash('sha256')
      .update('KIVORA:CUSTOMER:WEBAUTHN:USER:')
      .update(userId)
      .digest('base64url');
  }
}
