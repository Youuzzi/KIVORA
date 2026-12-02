import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PlatformPermission } from './authorization-policy.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CASE_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const STEP_UP_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type PlatformMfaStepUpAction =
  | {
      purpose: 'SUPPORT_GRANT_REQUEST';
      organizationId: string;
      caseReference: string;
      reason: string;
      durationMinutes: number;
    }
  | {
      purpose: 'SUPPORT_GRANT_APPROVE' | 'SUPPORT_GRANT_REJECT';
      requestId: string;
      decisionReason: string;
    }
  | {
      purpose: 'SUPPORT_GRANT_CANCEL';
      requestId: string;
      cancellationReason: string;
    }
  | {
      purpose: 'SUPPORT_GRANT_REVOKE';
      grantId: string;
      revocationReason: string;
    }
  | {
      purpose: 'SUPPORT_GRANT_METADATA_READ';
      grantId: string;
    };

const PURPOSE_PERMISSION: Record<PlatformMfaStepUpAction['purpose'], PlatformPermission> = {
  SUPPORT_GRANT_REQUEST: 'platform.support.grant.request',
  SUPPORT_GRANT_APPROVE: 'platform.support.grant.approve',
  SUPPORT_GRANT_REJECT: 'platform.support.grant.approve',
  SUPPORT_GRANT_CANCEL: 'platform.support.grant.request',
  SUPPORT_GRANT_REVOKE: 'platform.support.grant.revoke',
  SUPPORT_GRANT_METADATA_READ: 'platform.support.grant.use',
};

function normalizeUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new BadRequestException(`${field} must be a valid UUID.`);
  }
  return value.toLowerCase();
}

function normalizeText(value: unknown, field: string): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (normalized.length === 0 || normalized.length > 500) {
    throw new BadRequestException(`${field} of 1 to 500 characters is required.`);
  }
  return normalized;
}

export function normalizePlatformMfaStepUpAction(
  action: PlatformMfaStepUpAction,
): PlatformMfaStepUpAction {
  if (!action || typeof action !== 'object') {
    throw new BadRequestException('A supported MFA step-up action is required.');
  }

  switch (action.purpose) {
    case 'SUPPORT_GRANT_REQUEST': {
      const caseReference =
        typeof action.caseReference === 'string' ? action.caseReference.trim() : '';
      if (!CASE_REFERENCE_PATTERN.test(caseReference)) {
        throw new BadRequestException('A valid support case reference is required.');
      }
      const durationMinutes = action.durationMinutes;
      if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 60) {
        throw new BadRequestException('Support grant duration must be between 1 and 60 minutes.');
      }
      return {
        purpose: action.purpose,
        organizationId: normalizeUuid(action.organizationId, 'Organization ID'),
        caseReference,
        reason: normalizeText(action.reason, 'Support grant reason'),
        durationMinutes,
      };
    }
    case 'SUPPORT_GRANT_APPROVE':
    case 'SUPPORT_GRANT_REJECT':
      return {
        purpose: action.purpose,
        requestId: normalizeUuid(action.requestId, 'Support grant request ID'),
        decisionReason: normalizeText(action.decisionReason, 'Support grant decision reason'),
      };
    case 'SUPPORT_GRANT_CANCEL':
      return {
        purpose: action.purpose,
        requestId: normalizeUuid(action.requestId, 'Support grant request ID'),
        cancellationReason: normalizeText(
          action.cancellationReason,
          'Support grant cancellation reason',
        ),
      };
    case 'SUPPORT_GRANT_REVOKE':
      return {
        purpose: action.purpose,
        grantId: normalizeUuid(action.grantId, 'Support grant ID'),
        revocationReason: normalizeText(action.revocationReason, 'Support grant revocation reason'),
      };
    case 'SUPPORT_GRANT_METADATA_READ':
      return {
        purpose: action.purpose,
        grantId: normalizeUuid(action.grantId, 'Support grant ID'),
      };
    default:
      throw new BadRequestException('The requested MFA step-up purpose is not supported.');
  }
}

export function digestPlatformMfaStepUpAction(action: PlatformMfaStepUpAction): string {
  const normalized = normalizePlatformMfaStepUpAction(action);
  const canonicalValues = (() => {
    switch (normalized.purpose) {
      case 'SUPPORT_GRANT_REQUEST':
        return [
          normalized.purpose,
          normalized.organizationId,
          normalized.caseReference,
          normalized.reason,
          normalized.durationMinutes,
        ];
      case 'SUPPORT_GRANT_APPROVE':
      case 'SUPPORT_GRANT_REJECT':
        return [
          normalized.purpose,
          normalized.requestId,
          normalized.decisionReason,
        ];
      case 'SUPPORT_GRANT_CANCEL':
        return [
          normalized.purpose,
          normalized.requestId,
          normalized.cancellationReason,
        ];
      case 'SUPPORT_GRANT_REVOKE':
        return [
          normalized.purpose,
          normalized.grantId,
          normalized.revocationReason,
        ];
      case 'SUPPORT_GRANT_METADATA_READ':
        return [normalized.purpose, normalized.grantId];
      default:
        throw new BadRequestException('The requested MFA step-up purpose is not supported.');
    }
  })();

  return createHash('sha256')
    .update('KIVORA:PLATFORM:MFA:STEP_UP_ACTION:v1\0')
    .update(JSON.stringify(canonicalValues))
    .digest('hex');
}

export function digestPlatformMfaStepUpToken(token: unknown): string | null {
  if (
    typeof token !== 'string' ||
    !STEP_UP_TOKEN_PATTERN.test(token) ||
    Buffer.from(token, 'base64url').toString('base64url') !== token
  ) {
    return null;
  }

  return createHash('sha256')
    .update('KIVORA:PLATFORM:MFA:STEP_UP_TOKEN:v1\0')
    .update(token)
    .digest('hex');
}

export function permissionForPlatformMfaStepUpPurpose(
  purpose: PlatformMfaStepUpAction['purpose'],
): PlatformPermission {
  return PURPOSE_PERMISSION[purpose];
}
