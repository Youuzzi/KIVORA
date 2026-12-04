import { ForbiddenException, Injectable } from '@nestjs/common';
import type {
  MembershipRole,
  MembershipStatus,
  PlatformRole,
  PlatformStaffStatus,
  SessionPrincipalDomain,
} from '@prisma/client';

export type CustomerPermission =
  | 'organization.read'
  | 'organization.context.read'
  | 'organization.update'
  | 'organization.ownership.transfer'
  | 'member.read'
  | 'member.invite'
  | 'member.update'
  | 'member.suspend'
  | 'member.remove'
  | 'role.read'
  | 'role.assign'
  | 'project.read'
  | 'project.create'
  | 'project.update'
  | 'project.archive'
  | 'domain.read'
  | 'domain.manage'
  | 'domain.verify'
  | 'content_model.read'
  | 'content_model.create'
  | 'content_model.update'
  | 'content_model.archive'
  | 'content.read'
  | 'content.create'
  | 'content.update'
  | 'content.delete'
  | 'content.review'
  | 'content.archive'
  | 'content.publish'
  | 'content.unpublish'
  | 'content.schedule'
  | 'revision.read'
  | 'revision.restore'
  | 'media.read'
  | 'media.upload'
  | 'media.update'
  | 'media.delete'
  | 'credential.read'
  | 'credential.create'
  | 'credential.rotate'
  | 'credential.revoke'
  | 'audit.read'
  | 'usage.read';

export type PlatformPermission =
  | 'platform.configuration.manage'
  | 'platform.tenant.lifecycle'
  | 'platform.tenant.metadata.read'
  | 'platform.staff.roles.assign'
  | 'platform.staff.roles.revoke'
  | 'platform.support.case.manage'
  | 'platform.support.grant.request'
  | 'platform.support.grant.approve'
  | 'platform.support.grant.use'
  | 'platform.support.grant.revoke'
  | 'platform.billing.manage'
  | 'platform.security.manage'
  | 'platform.security.incident'
  | 'platform.audit.read'
  | 'platform.mfa.credential.manage';

export interface CustomerAuthorizationPrincipal {
  domain: 'CUSTOMER';
  sessionPrincipalDomain: SessionPrincipalDomain;
  userId: string;
  organizationId: string;
  membershipId: string;
  sessionId: string;
  role: MembershipRole;
  membershipStatus: MembershipStatus;
}

export interface PlatformAuthorizationPrincipal {
  domain: 'PLATFORM';
  sessionPrincipalDomain: SessionPrincipalDomain;
  userId: string;
  staffIdentityId: string;
  sessionId?: string;
  role: PlatformRole;
  staffStatus: PlatformStaffStatus;
  mfaVerified: boolean;
}

export interface CustomerAuthorizationContext {
  organizationId: string;
  resourceOrganizationId?: string;
  resourceOwnerUserId?: string;
  targetRole?: MembershipRole;
  resourceState?:
    'DRAFT' | 'UNPUBLISHED' | 'PUBLISHED' | 'IN_REVIEW' | 'CHANGES_REQUESTED' | 'ARCHIVED';
  entitlementAllowed?: boolean;
  stepUpVerified?: boolean;
  workflow?: 'OWNERSHIP_TRANSFER';
}

const CUSTOMER_PERMISSIONS: readonly CustomerPermission[] = [
  'organization.read',
  'organization.context.read',
  'organization.update',
  'organization.ownership.transfer',
  'member.read',
  'member.invite',
  'member.update',
  'member.suspend',
  'member.remove',
  'role.read',
  'role.assign',
  'project.read',
  'project.create',
  'project.update',
  'project.archive',
  'domain.read',
  'domain.manage',
  'domain.verify',
  'content_model.read',
  'content_model.create',
  'content_model.update',
  'content_model.archive',
  'content.read',
  'content.create',
  'content.update',
  'content.delete',
  'content.review',
  'content.archive',
  'content.publish',
  'content.unpublish',
  'content.schedule',
  'revision.read',
  'revision.restore',
  'media.read',
  'media.upload',
  'media.update',
  'media.delete',
  'credential.read',
  'credential.create',
  'credential.rotate',
  'credential.revoke',
  'audit.read',
  'usage.read',
];

const permissions = (...values: CustomerPermission[]): ReadonlySet<CustomerPermission> =>
  new Set(values);

const OWNER_PERMISSIONS = permissions(...CUSTOMER_PERMISSIONS);
const ADMIN_PERMISSIONS = permissions(
  ...CUSTOMER_PERMISSIONS.filter((permission) => permission !== 'organization.ownership.transfer'),
);
const EDITOR_PERMISSIONS = permissions(
  'organization.context.read',
  'content_model.read',
  'content_model.create',
  'content_model.update',
  'content_model.archive',
  'content.read',
  'content.create',
  'content.update',
  'content.delete',
  'content.review',
  'content.archive',
  'content.publish',
  'content.unpublish',
  'content.schedule',
  'revision.read',
  'revision.restore',
  'media.read',
  'media.upload',
  'media.update',
  'media.delete',
);
const AUTHOR_PERMISSIONS = permissions(
  'organization.context.read',
  'content_model.read',
  'content.read',
  'content.create',
  'content.update',
  'content.delete',
  'media.read',
  'media.upload',
  'media.update',
  'media.delete',
);

const CUSTOMER_PERMISSION_MATRIX: Record<MembershipRole, ReadonlySet<CustomerPermission>> = {
  OWNER: OWNER_PERMISSIONS,
  ADMIN: ADMIN_PERMISSIONS,
  EDITOR: EDITOR_PERMISSIONS,
  AUTHOR: AUTHOR_PERMISSIONS,
};

const PLATFORM_PERMISSION_MATRIX: Record<PlatformRole, ReadonlySet<PlatformPermission>> = {
  PLATFORM_OWNER: new Set([
    'platform.mfa.credential.manage',
    'platform.configuration.manage',
    'platform.tenant.lifecycle',
    'platform.tenant.metadata.read',
    'platform.staff.roles.assign',
    'platform.staff.roles.revoke',
    'platform.support.grant.revoke',
    'platform.billing.manage',
    'platform.security.manage',
    'platform.security.incident',
    'platform.audit.read',
  ]),
  PLATFORM_ADMIN: new Set([
    'platform.mfa.credential.manage',
    'platform.configuration.manage',
    'platform.tenant.lifecycle',
    'platform.tenant.metadata.read',
    'platform.support.grant.approve',
    'platform.support.grant.revoke',
  ]),
  PLATFORM_SUPPORT: new Set([
    'platform.mfa.credential.manage',
    'platform.support.case.manage',
    'platform.support.grant.request',
    'platform.support.grant.use',
    'platform.support.grant.revoke',
  ]),
  PLATFORM_BILLING_ADMIN: new Set(['platform.mfa.credential.manage', 'platform.billing.manage']),
  PLATFORM_SECURITY_ADMIN: new Set([
    'platform.mfa.credential.manage',
    'platform.tenant.metadata.read',
    'platform.support.grant.approve',
    'platform.support.grant.revoke',
    'platform.security.manage',
    'platform.security.incident',
    'platform.audit.read',
  ]),
  PLATFORM_AUDITOR: new Set([
    'platform.mfa.credential.manage',
    'platform.tenant.metadata.read',
    'platform.audit.read',
  ]),
};

const RESOURCE_SCOPED_PREFIXES = [
  'member.',
  'role.',
  'project.',
  'domain.',
  'content_model.',
  'content.',
  'revision.',
  'media.',
  'credential.',
] as const;

const CUSTOMER_ROLES = new Set<MembershipRole>(['OWNER', 'ADMIN', 'EDITOR', 'AUTHOR']);

const HIGH_RISK_PERMISSIONS = new Set<CustomerPermission>([
  'organization.ownership.transfer',
  'member.suspend',
  'member.remove',
  'role.assign',
  'credential.create',
  'credential.rotate',
  'credential.revoke',
]);

function deny(): never {
  throw new ForbiddenException('The requested action is not authorized.');
}

@Injectable()
export class AuthorizationPolicyService {
  authorizeCustomer(
    principal: CustomerAuthorizationPrincipal | null | undefined,
    permission: CustomerPermission,
    context: CustomerAuthorizationContext,
  ): void {
    if (
      !principal ||
      principal.domain !== 'CUSTOMER' ||
      principal.sessionPrincipalDomain !== 'CUSTOMER' ||
      principal.membershipStatus !== 'ACTIVE' ||
      !principal.userId ||
      !principal.organizationId ||
      !principal.membershipId ||
      !context ||
      context.organizationId !== principal.organizationId
    ) {
      deny();
    }

    if (
      RESOURCE_SCOPED_PREFIXES.some((prefix) => permission.startsWith(prefix)) &&
      context.resourceOrganizationId !== principal.organizationId
    ) {
      deny();
    }

    if (!CUSTOMER_PERMISSION_MATRIX[principal.role]?.has(permission)) {
      deny();
    }

    if (context.entitlementAllowed === false) {
      deny();
    }

    if (
      (permission === 'organization.ownership.transfer' &&
        (context.workflow !== 'OWNERSHIP_TRANSFER' || context.stepUpVerified !== true)) ||
      (HIGH_RISK_PERMISSIONS.has(permission) && context.stepUpVerified !== true)
    ) {
      deny();
    }

    if (permission === 'role.assign' || permission === 'member.invite') {
      if (
        !context.targetRole ||
        !CUSTOMER_ROLES.has(context.targetRole) ||
        context.targetRole === 'OWNER'
      ) {
        deny();
      }
      if (
        principal.role === 'ADMIN' &&
        context.targetRole !== 'EDITOR' &&
        context.targetRole !== 'AUTHOR'
      ) {
        deny();
      }
    }

    if (
      ['member.update', 'member.suspend', 'member.remove'].includes(permission) &&
      (!context.targetRole ||
        !CUSTOMER_ROLES.has(context.targetRole) ||
        context.targetRole === 'OWNER')
    ) {
      deny();
    }

    if (
      principal.role === 'AUTHOR' &&
      ['content.read', 'content.update', 'content.delete'].includes(permission) &&
      context.resourceOwnerUserId !== principal.userId
    ) {
      deny();
    }

    if (
      permission === 'content.delete' &&
      context.resourceState !== 'DRAFT' &&
      context.resourceState !== 'UNPUBLISHED'
    ) {
      deny();
    }
  }

  authorizePlatform(
    principal: PlatformAuthorizationPrincipal | null | undefined,
    permission: PlatformPermission,
  ): void {
    if (
      !principal ||
      principal.domain !== 'PLATFORM' ||
      principal.sessionPrincipalDomain !== 'PLATFORM' ||
      principal.staffStatus !== 'ACTIVE' ||
      principal.mfaVerified !== true ||
      !principal.userId ||
      !principal.staffIdentityId
    ) {
      deny();
    }

    if (!PLATFORM_PERMISSION_MATRIX[principal.role]?.has(permission)) {
      deny();
    }
  }
}
