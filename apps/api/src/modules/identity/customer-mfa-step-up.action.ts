import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { MembershipRole } from '@prisma/client';
import type {
  CustomerAuthorizationContext,
  CustomerAuthorizationPrincipal,
  CustomerPermission,
} from './authorization-policy.service';

export type CustomerMfaStepUpPurpose =
  | 'ORGANIZATION_OWNERSHIP_TRANSFER'
  | 'MEMBER_SUSPEND'
  | 'MEMBER_REMOVE'
  | 'ROLE_ASSIGN'
  | 'CREDENTIAL_CREATE'
  | 'CREDENTIAL_ROTATE'
  | 'CREDENTIAL_REVOKE';

export type CustomerMfaStepUpAction =
  | {
      purpose: 'ORGANIZATION_OWNERSHIP_TRANSFER';
      targetMembershipId: string;
      targetUserId: string;
    }
  | {
      purpose: 'MEMBER_SUSPEND' | 'MEMBER_REMOVE';
      membershipId: string;
      targetUserId: string;
      targetRole: MembershipRole;
    }
  | {
      purpose: 'ROLE_ASSIGN';
      membershipId: string;
      targetUserId: string;
      targetRole: MembershipRole;
    }
  | {
      purpose: 'CREDENTIAL_CREATE';
      credentialOwnerUserId: string;
    }
  | {
      purpose: 'CREDENTIAL_ROTATE' | 'CREDENTIAL_REVOKE';
      credentialId: string;
      credentialOwnerUserId: string;
    };

export interface NormalizedCustomerMfaStepUpAction {
  purpose: CustomerMfaStepUpPurpose;
  permission: CustomerPermission;
  actionDigest: string;
  context: CustomerAuthorizationContext;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STEP_UP_ACTION_DOMAIN = 'KIVORA:CUSTOMER:MFA:STEP_UP_ACTION:v1\0';
const STEP_UP_TOKEN_DOMAIN = 'KIVORA:CUSTOMER:MFA:STEP_UP_TOKEN:v1\0';

function normalizeUuid(value: string): string {
  if (!UUID_PATTERN.test(value)) {
    throw new BadRequestException('A valid resource identifier is required.');
  }
  return value.toLowerCase();
}

function digestAction(value: Record<string, string>): string {
  return createHash('sha256')
    .update(STEP_UP_ACTION_DOMAIN, 'utf8')
    .update(JSON.stringify(value), 'utf8')
    .digest('hex');
}

export function normalizeCustomerMfaStepUpAction(
  principal: CustomerAuthorizationPrincipal,
  action: CustomerMfaStepUpAction,
): NormalizedCustomerMfaStepUpAction {
  if (
    principal.domain !== 'CUSTOMER' ||
    principal.sessionPrincipalDomain !== 'CUSTOMER' ||
    !principal.sessionId ||
    !principal.userId ||
    !principal.organizationId ||
    !principal.membershipId ||
    principal.membershipStatus !== 'ACTIVE'
  ) {
    throw new UnauthorizedException('A current CUSTOMER session is required.');
  }

  const organizationId = normalizeUuid(principal.organizationId);
  const actorUserId = normalizeUuid(principal.userId);
  let permission: CustomerPermission;
  let target: Record<string, string> = {};
  let context: CustomerAuthorizationContext = { organizationId };

  switch (action.purpose) {
    case 'ORGANIZATION_OWNERSHIP_TRANSFER':
      permission = 'organization.ownership.transfer';
      target = {
        membershipId: normalizeUuid(action.targetMembershipId),
        userId: normalizeUuid(action.targetUserId),
      };
      context = { organizationId, workflow: 'OWNERSHIP_TRANSFER' };
      break;
    case 'MEMBER_SUSPEND':
    case 'MEMBER_REMOVE':
      permission = action.purpose === 'MEMBER_SUSPEND' ? 'member.suspend' : 'member.remove';
      target = {
        membershipId: normalizeUuid(action.membershipId),
        targetUserId: normalizeUuid(action.targetUserId),
        targetRole: action.targetRole,
      };
      context = {
        organizationId,
        resourceOrganizationId: organizationId,
        targetRole: action.targetRole,
      };
      break;
    case 'ROLE_ASSIGN':
      permission = 'role.assign';
      target = {
        membershipId: normalizeUuid(action.membershipId),
        targetUserId: normalizeUuid(action.targetUserId),
        targetRole: action.targetRole,
      };
      context = {
        organizationId,
        resourceOrganizationId: organizationId,
        targetRole: action.targetRole,
      };
      break;
    case 'CREDENTIAL_CREATE':
      permission = 'credential.create';
      if (normalizeUuid(action.credentialOwnerUserId) !== actorUserId) {
        throw new BadRequestException('Customer credentials can only be managed by their owner.');
      }
      target = { credentialOwnerUserId: actorUserId };
      context = { organizationId, resourceOrganizationId: organizationId };
      break;
    case 'CREDENTIAL_ROTATE':
    case 'CREDENTIAL_REVOKE':
      permission =
        action.purpose === 'CREDENTIAL_ROTATE' ? 'credential.rotate' : 'credential.revoke';
      if (normalizeUuid(action.credentialOwnerUserId) !== actorUserId) {
        throw new BadRequestException('Customer credentials can only be managed by their owner.');
      }
      target = {
        credentialId: normalizeUuid(action.credentialId),
        credentialOwnerUserId: actorUserId,
      };
      context = { organizationId, resourceOrganizationId: organizationId };
      break;
    default:
      throw new BadRequestException('Unsupported CUSTOMER MFA step-up purpose.');
  }

  return {
    purpose: action.purpose,
    permission,
    actionDigest: digestAction({
      version: '1',
      domain: 'CUSTOMER',
      purpose: action.purpose,
      organizationId,
      actorUserId,
      ...target,
    }),
    context,
  };
}

export function createCustomerMfaStepUpToken(): string {
  return randomBytes(32).toString('base64url');
}

export function digestCustomerMfaStepUpToken(rawToken: string): string | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(rawToken)) {
    return null;
  }

  const decoded = Buffer.from(rawToken, 'base64url');
  if (decoded.length !== 32 || decoded.toString('base64url') !== rawToken) {
    return null;
  }

  return createHash('sha256')
    .update(STEP_UP_TOKEN_DOMAIN, 'utf8')
    .update(rawToken, 'utf8')
    .digest('hex');
}
