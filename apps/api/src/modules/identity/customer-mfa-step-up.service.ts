import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { SecurityAuditService } from '../audit/security-audit.service';
import type { CustomerAuthorizationPrincipal } from './authorization-policy.service';
import { AuthorizationPolicyService } from './authorization-policy.service';
import {
  digestCustomerMfaStepUpToken,
  normalizeCustomerMfaStepUpAction,
  type CustomerMfaStepUpAction,
  type NormalizedCustomerMfaStepUpAction,
} from './customer-mfa-step-up.action';
import { CustomerSessionContextService } from './customer-session-context.service';

interface CustomerMfaEvidenceRow {
  id: string;
  user_id: string;
  organization_id: string;
  membership_id: string;
  browser_session_id: string;
  purpose: string;
  action_digest: string;
  verified_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
}

interface DatabaseClockRow {
  database_now: Date;
}

type StepUpFailureCategory =
  | 'SESSION_CONTEXT_INVALID'
  | 'EVIDENCE_NOT_FOUND'
  | 'EVIDENCE_CONTEXT_MISMATCH'
  | 'EVIDENCE_ACTION_MISMATCH'
  | 'EVIDENCE_ALREADY_CONSUMED'
  | 'EVIDENCE_EXPIRED'
  | 'PERMISSION_DENIED';

@Injectable()
export class CustomerMfaStepUpService {
  constructor(
    private readonly sessionContext: CustomerSessionContextService,
    private readonly authorizationPolicy: AuthorizationPolicyService,
    private readonly audit: SecurityAuditService,
  ) {}

  async consume(
    transaction: Prisma.TransactionClient,
    principal: CustomerAuthorizationPrincipal,
    rawToken: string,
    action: CustomerMfaStepUpAction,
  ): Promise<boolean> {
    const normalizedAction = normalizeCustomerMfaStepUpAction(principal, action);
    const tokenDigest = digestCustomerMfaStepUpToken(rawToken);
    if (!tokenDigest) {
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        null,
        'EVIDENCE_NOT_FOUND',
      );
      return false;
    }

    try {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) {
        throw error;
      }
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        null,
        'SESSION_CONTEXT_INVALID',
      );
      return false;
    }

    const evidenceRows = await transaction.$queryRaw<CustomerMfaEvidenceRow[]>`
      SELECT
        "id",
        "user_id",
        "organization_id",
        "membership_id",
        "browser_session_id",
        "purpose",
        "action_digest",
        "verified_at",
        "expires_at",
        "consumed_at"
      FROM "customer_mfa_step_up_evidence"
      WHERE "token_digest" = ${tokenDigest}::char(64)
      FOR UPDATE
    `;
    const evidence = evidenceRows[0];
    if (!evidence) {
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        null,
        'EVIDENCE_NOT_FOUND',
      );
      return false;
    }

    const contextMatches =
      evidence.user_id === principal.userId &&
      evidence.organization_id === principal.organizationId &&
      evidence.membership_id === principal.membershipId &&
      evidence.browser_session_id === principal.sessionId;
    if (!contextMatches) {
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        evidence.id,
        'EVIDENCE_CONTEXT_MISMATCH',
      );
      return false;
    }

    if (
      evidence.purpose !== normalizedAction.purpose ||
      evidence.action_digest !== normalizedAction.actionDigest
    ) {
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        evidence.id,
        'EVIDENCE_ACTION_MISMATCH',
      );
      return false;
    }

    if (evidence.consumed_at !== null) {
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        evidence.id,
        'EVIDENCE_ALREADY_CONSUMED',
      );
      return false;
    }

    const clockRows = await transaction.$queryRaw<DatabaseClockRow[]>`
      SELECT clock_timestamp() AS "database_now"
    `;
    const databaseClock = clockRows[0];
    if (!databaseClock) {
      throw new Error('Database clock could not be read for CUSTOMER MFA step-up.');
    }
    const databaseNow = databaseClock.database_now;
    if (
      evidence.verified_at.getTime() > databaseNow.getTime() ||
      evidence.expires_at.getTime() <= databaseNow.getTime()
    ) {
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        evidence.id,
        'EVIDENCE_EXPIRED',
      );
      return false;
    }

    try {
      this.authorizationPolicy.authorizeCustomer(
        principal,
        normalizedAction.permission,
        {
          ...normalizedAction.context,
          stepUpVerified: true,
        },
      );
    } catch (error) {
      if (!(error instanceof ForbiddenException)) {
        throw error;
      }
      await this.recordDenied(
        transaction,
        principal,
        normalizedAction,
        evidence.id,
        'PERMISSION_DENIED',
      );
      return false;
    }

    await transaction.customerMfaStepUpEvidence.update({
      where: { id: evidence.id },
      data: { consumedAt: databaseNow },
    });

    await this.audit.record(transaction, {
      actorDomain: 'CUSTOMER',
      actorUserId: principal.userId,
      organizationId: principal.organizationId,
      sessionId: principal.sessionId,
      eventType: `CUSTOMER.MFA_STEP_UP_CONSUMED.${normalizedAction.purpose}`,
      targetType: 'CUSTOMER_MFA_STEP_UP_EVIDENCE',
      targetId: evidence.id,
      outcome: 'SUCCEEDED',
      reasonCode: 'MFA_STEP_UP_CONSUMED',
      metadata: { authMethod: 'WEBAUTHN' },
    });

    return true;
  }

  private async recordDenied(
    transaction: Prisma.TransactionClient,
    principal: CustomerAuthorizationPrincipal,
    action: NormalizedCustomerMfaStepUpAction,
    evidenceId: string | null,
    failureCategory: StepUpFailureCategory,
  ): Promise<void> {
    await this.audit.record(transaction, {
      actorDomain: 'CUSTOMER',
      actorUserId: principal.userId,
      organizationId: principal.organizationId,
      sessionId: principal.sessionId,
      eventType: `CUSTOMER.MFA_STEP_UP_DENIED.${action.purpose}`,
      targetType: evidenceId ? 'CUSTOMER_MFA_STEP_UP_EVIDENCE' : 'CUSTOMER_MEMBERSHIP',
      targetId: evidenceId ?? principal.membershipId,
      outcome: 'DENIED',
      reasonCode: 'MFA_STEP_UP_DENIED',
      metadata: {
        authMethod: 'WEBAUTHN',
        failureCategory,
      },
    });
  }
}
