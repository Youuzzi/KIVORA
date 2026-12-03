import { Injectable } from '@nestjs/common';
import type { Prisma, SecurityAuditActorDomain, SecurityAuditOutcome } from '@prisma/client';

export type SecurityAuditMetadataValue = string | number | boolean | null;
export type SecurityAuditMetadata = Record<string, SecurityAuditMetadataValue>;

export interface RecordSecurityAuditEventInput {
  actorDomain: SecurityAuditActorDomain;
  actorUserId?: string | null;
  actorStaffIdentityId?: string | null;
  organizationId?: string | null;
  sessionId?: string | null;
  eventType: string;
  targetType?: string | null;
  targetId?: string | null;
  outcome: SecurityAuditOutcome;
  reasonCode?: string | null;
  requestId?: string | null;
  metadata?: SecurityAuditMetadata;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENT_TYPE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}(\.[A-Z][A-Z0-9_]{1,63})+$/;
const TARGET_TYPE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const TARGET_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;
const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const ALLOWED_MFA_PURPOSES = new Set([
  'SUPPORT_GRANT_REQUEST',
  'SUPPORT_GRANT_APPROVE',
  'SUPPORT_GRANT_REJECT',
  'SUPPORT_GRANT_CANCEL',
  'SUPPORT_GRANT_REVOKE',
  'SUPPORT_GRANT_METADATA_READ',
]);
const ALLOWED_METADATA_KEYS = new Set([
  'previousRole',
  'newRole',
  'targetRole',
  'membershipStatus',
  'sessionRevokedCount',
  'supportGrantId',
  'supportGrantScope',
  'authMethod',
  'failureCategory',
  'mfaPurpose',
  'tenantStatus',
  'entitlementKey',
  'changedFieldNames',
  'assignmentSource',
  'bootstrapAttemptId',
  'externalAuditEventId',
  'identityProofingCaseRef',
  'operatorApprovalId',
  'assignmentSource',
  'bootstrapAttemptId',
  'externalAuditEventId',
  'identityProofingCaseRef',
  'operatorApprovalId',
]);

function invalidAuditEvent(): never {
  throw new Error('Security audit event contains invalid or sensitive data.');
}

function validateOptionalUuid(value: string | null | undefined): void {
  if (value !== undefined && value !== null && !UUID_PATTERN.test(value)) {
    invalidAuditEvent();
  }
}

@Injectable()
export class SecurityAuditService {
  async record(transaction: Prisma.TransactionClient, input: RecordSecurityAuditEventInput) {
    const actorUserId = input.actorUserId ?? null;
    const actorStaffIdentityId = input.actorStaffIdentityId ?? null;
    const organizationId = input.organizationId ?? null;
    const sessionId = input.sessionId ?? null;
    const targetType = input.targetType ?? null;
    const targetId = input.targetId ?? null;
    const reasonCode = input.reasonCode ?? null;
    const requestId = input.requestId ?? null;
    const metadata = input.metadata ?? {};

    validateOptionalUuid(actorUserId);
    validateOptionalUuid(actorStaffIdentityId);
    validateOptionalUuid(organizationId);
    validateOptionalUuid(sessionId);

    if (
      (input.actorDomain === 'CUSTOMER' && (!actorUserId || actorStaffIdentityId !== null)) ||
      (input.actorDomain === 'PLATFORM' && (!actorUserId || !actorStaffIdentityId)) ||
      (input.actorDomain === 'SYSTEM' && (actorUserId !== null || actorStaffIdentityId !== null)) ||
      !['CUSTOMER', 'PLATFORM', 'SYSTEM'].includes(input.actorDomain) ||
      !['SUCCEEDED', 'DENIED', 'FAILED'].includes(input.outcome) ||
      !EVENT_TYPE_PATTERN.test(input.eventType) ||
      (targetType !== null && !TARGET_TYPE_PATTERN.test(targetType)) ||
      (targetId !== null && !TARGET_ID_PATTERN.test(targetId)) ||
      (reasonCode !== null && !REASON_CODE_PATTERN.test(reasonCode)) ||
      (requestId !== null && !REQUEST_ID_PATTERN.test(requestId))
    ) {
      invalidAuditEvent();
    }

    if (
      metadata === null ||
      typeof metadata !== 'object' ||
      Array.isArray(metadata) ||
      (Object.getPrototypeOf(metadata) !== Object.prototype &&
        Object.getPrototypeOf(metadata) !== null)
    ) {
      invalidAuditEvent();
    }

    for (const [key, value] of Object.entries(metadata)) {
      if (
        (key === 'mfaPurpose' && (typeof value !== 'string' || !ALLOWED_MFA_PURPOSES.has(value))) ||
        !ALLOWED_METADATA_KEYS.has(key) ||
        !(
          value === null ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value)) ||
          (typeof value === 'string' && value.length <= 256 && !EMAIL_PATTERN.test(value))
        )
      ) {
        invalidAuditEvent();
      }
    }

    if (Buffer.byteLength(JSON.stringify(metadata), 'utf8') > 4096) {
      invalidAuditEvent();
    }

    return transaction.securityAuditEvent.create({
      data: {
        actorDomain: input.actorDomain,
        actorUserId,
        actorStaffIdentityId,
        organizationId,
        sessionId,
        eventType: input.eventType,
        targetType,
        targetId,
        outcome: input.outcome,
        reasonCode,
        requestId,
        metadata: metadata as Prisma.InputJsonObject,
      },
    });
  }
}
