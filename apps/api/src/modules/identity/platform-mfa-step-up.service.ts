import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { SecurityAuditService } from '../audit/security-audit.service';
import {
  AuthorizationPolicyService,
  type PlatformAuthorizationPrincipal,
} from './authorization-policy.service';
import {
  digestPlatformMfaStepUpAction,
  digestPlatformMfaStepUpToken,
  normalizePlatformMfaStepUpAction,
  permissionForPlatformMfaStepUpPurpose,
  type PlatformMfaStepUpAction,
} from './platform-mfa-step-up.action';
import {
  PlatformSessionContextService,
} from './platform-session-context.service';

interface LockedStepUpEvidence {
  id: string;
  staff_identity_id: string;
  browser_session_id: string;
  purpose: string;
  action_digest: string;
  verified_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  database_now: Date;
}

@Injectable()
export class PlatformMfaStepUpService {
  constructor(
    private readonly audit: SecurityAuditService,
    private readonly sessionContext: PlatformSessionContextService,
    private readonly authorizationPolicy: AuthorizationPolicyService,
  ) {}

  async consume(
    transaction: Prisma.TransactionClient,
    principal: PlatformAuthorizationPrincipal,
    token: string,
    action: PlatformMfaStepUpAction,
  ): Promise<boolean> {
    const normalizedAction = normalizePlatformMfaStepUpAction(action);
    const actionDigest = digestPlatformMfaStepUpAction(normalizedAction);
    const tokenDigest = digestPlatformMfaStepUpToken(token);

    try {
      await this.sessionContext.lockActivePlatformSession(
        transaction,
        principal,
      );
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) {
        throw error;
      }
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        'SESSION_REVALIDATION_FAILED',
      );
      return false;
    }

    try {
      this.authorizationPolicy.authorizePlatform(
        principal,
        permissionForPlatformMfaStepUpPurpose(normalizedAction.purpose),
      );
    } catch (error) {
      if (!(error instanceof ForbiddenException)) {
        throw error;
      }
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        'PURPOSE_PERMISSION_DENIED',
      );
      return false;
    }

    const rows = tokenDigest
      ? await transaction.$queryRaw<LockedStepUpEvidence[]>`
          SELECT
            evidence."id"::text AS "id",
            evidence."staff_identity_id"::text AS "staff_identity_id",
            evidence."browser_session_id"::text AS "browser_session_id",
            evidence."purpose"::text AS "purpose",
            evidence."action_digest",
            evidence."verified_at",
            evidence."expires_at",
            evidence."consumed_at",
            clock_timestamp() AS "database_now"
          FROM "platform_mfa_step_up_evidence" AS evidence
          WHERE evidence."token_digest" = ${tokenDigest}::char(64)
          FOR UPDATE
        `
      : [];

    const evidence = rows[0];
    let failureCategory: string | null = null;

    if (!evidence) {
      failureCategory = 'EVIDENCE_NOT_AVAILABLE';
    } else if (
      evidence.staff_identity_id !== principal.staffIdentityId ||
      evidence.browser_session_id !== principal.sessionId
    ) {
      failureCategory = 'SESSION_BINDING_MISMATCH';
    } else if (
      evidence.purpose !== normalizedAction.purpose ||
      evidence.action_digest !== actionDigest
    ) {
      failureCategory = 'PURPOSE_OR_ACTION_MISMATCH';
    } else if (evidence.consumed_at !== null) {
      failureCategory = 'EVIDENCE_ALREADY_CONSUMED';
    } else if (
      evidence.expires_at <= evidence.database_now ||
      evidence.verified_at > evidence.database_now ||
      evidence.verified_at.getTime() <
        evidence.database_now.getTime() - 2 * 60 * 1000
    ) {
      failureCategory = 'EVIDENCE_EXPIRED';
    }

    if (failureCategory) {
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        failureCategory,
        evidence?.id,
      );
      return false;
    }

    await transaction.platformMfaStepUpEvidence.update({
      where: { id: evidence!.id },
      data: { consumedAt: evidence!.database_now },
    });

    await this.audit.record(transaction, {
      actorDomain: 'PLATFORM',
      actorUserId: principal.userId,
      actorStaffIdentityId: principal.staffIdentityId,
      sessionId: principal.sessionId,
      eventType: 'PLATFORM.MFA_STEP_UP_CONSUMED',
      targetType: 'PLATFORM_MFA_STEP_UP_EVIDENCE',
      targetId: evidence!.id,
      outcome: 'SUCCEEDED',
      reasonCode: 'MFA_STEP_UP_CONSUMED',
      metadata: {
        authMethod: 'WEBAUTHN',
        mfaPurpose: normalizedAction.purpose,
      },
    });

    return true;
  }

  private async recordDenied(
    transaction: Prisma.TransactionClient,
    principal: PlatformAuthorizationPrincipal,
    action: PlatformMfaStepUpAction,
    failureCategory: string,
    evidenceId?: string,
  ): Promise<void> {
    await this.audit.record(transaction, {
      actorDomain: 'PLATFORM',
      actorUserId: principal.userId,
      actorStaffIdentityId: principal.staffIdentityId,
      sessionId: principal.sessionId ?? null,
      eventType: 'PLATFORM.MFA_STEP_UP_DENIED',
      targetType: evidenceId
        ? 'PLATFORM_MFA_STEP_UP_EVIDENCE'
        : 'PLATFORM_STAFF_IDENTITY',
      targetId: evidenceId ?? principal.staffIdentityId,
      outcome: 'DENIED',
      reasonCode: 'MFA_STEP_UP_DENIED',
      metadata: {
        authMethod: 'WEBAUTHN',
        mfaPurpose: action.purpose,
        failureCategory,
      },
    });
  }
}
