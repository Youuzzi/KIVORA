const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');

const policy = new AuthorizationPolicyService();

function customer(role, overrides = {}) {
  return {
    domain: 'CUSTOMER',
    sessionPrincipalDomain: 'CUSTOMER',
    userId: 'user-1',
    organizationId: 'org-1',
    membershipId: 'membership-1',
    role,
    membershipStatus: 'ACTIVE',
    ...overrides,
  };
}

function platform(role, overrides = {}) {
  return {
    domain: 'PLATFORM',
    sessionPrincipalDomain: 'PLATFORM',
    userId: 'platform-user-1',
    staffIdentityId: 'staff-1',
    role,
    staffStatus: 'ACTIVE',
    mfaVerified: true,
    ...overrides,
  };
}

function customerContext(overrides = {}) {
  return {
    organizationId: 'org-1',
    ...overrides,
  };
}

function denied(operation) {
  assert.throws(operation, /not authorized/);
}

describe('Customer authorization policy', () => {
  it('allows OWNER tenant administration and requires step-up for ownership transfer', () => {
    const owner = customer('OWNER');

    assert.doesNotThrow(() =>
      policy.authorizeCustomer(owner, 'organization.update', customerContext()),
    );
    denied(() =>
      policy.authorizeCustomer(owner, 'organization.ownership.transfer', customerContext()),
    );
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        owner,
        'organization.ownership.transfer',
        customerContext({ workflow: 'OWNERSHIP_TRANSFER', stepUpVerified: true }),
      ),
    );
  });

  it('keeps ADMIN operational and prevents ownership or OWNER lifecycle control', () => {
    const admin = customer('ADMIN');

    denied(() =>
      policy.authorizeCustomer(
        admin,
        'organization.ownership.transfer',
        customerContext({ workflow: 'OWNERSHIP_TRANSFER', stepUpVerified: true }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        admin,
        'role.assign',
        customerContext({
          resourceOrganizationId: 'org-1',
          targetRole: 'OWNER',
          stepUpVerified: true,
        }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        admin,
        'member.remove',
        customerContext({
          resourceOrganizationId: 'org-1',
          targetRole: 'OWNER',
          stepUpVerified: true,
        }),
      ),
    );
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        admin,
        'role.assign',
        customerContext({
          resourceOrganizationId: 'org-1',
          targetRole: 'EDITOR',
          stepUpVerified: true,
        }),
      ),
    );
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        admin,
        'member.invite',
        customerContext({ resourceOrganizationId: 'org-1', targetRole: 'AUTHOR' }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        admin,
        'member.invite',
        customerContext({ resourceOrganizationId: 'org-1', targetRole: 'ADMIN' }),
      ),
    );
  });

  it('requires explicit target roles for invitations and member lifecycle operations', () => {
    const owner = customer('OWNER');

    denied(() =>
      policy.authorizeCustomer(
        owner,
        'member.invite',
        customerContext({ resourceOrganizationId: 'org-1' }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        owner,
        'member.update',
        customerContext({ resourceOrganizationId: 'org-1' }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        owner,
        'member.remove',
        customerContext({
          resourceOrganizationId: 'org-1',
          targetRole: 'EDITOR',
          stepUpVerified: false,
        }),
      ),
    );
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        owner,
        'member.remove',
        customerContext({
          resourceOrganizationId: 'org-1',
          targetRole: 'EDITOR',
          stepUpVerified: true,
        }),
      ),
    );
  });

  it('rejects unknown runtime role values instead of trusting caller-supplied casts', () => {
    const owner = customer('OWNER');

    denied(() =>
      policy.authorizeCustomer(
        owner,
        'role.assign',
        customerContext({
          resourceOrganizationId: 'org-1',
          targetRole: 'PLATFORM_OWNER',
          stepUpVerified: true,
        }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        owner,
        'member.update',
        customerContext({
          resourceOrganizationId: 'org-1',
          targetRole: 'PLATFORM_OWNER',
        }),
      ),
    );
  });

  it('allows EDITOR editorial work but denies tenant administration and credentials', () => {
    const editor = customer('EDITOR');
    const resource = customerContext({ resourceOrganizationId: 'org-1' });

    assert.doesNotThrow(() => policy.authorizeCustomer(editor, 'content_model.update', resource));
    assert.doesNotThrow(() => policy.authorizeCustomer(editor, 'content.publish', resource));
    assert.doesNotThrow(() => policy.authorizeCustomer(editor, 'content.review', resource));
    assert.doesNotThrow(() => policy.authorizeCustomer(editor, 'content.archive', resource));
    denied(() =>
      policy.authorizeCustomer(
        editor,
        'member.invite',
        customerContext({ resourceOrganizationId: 'org-1', targetRole: 'AUTHOR' }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(editor, 'credential.rotate', {
        ...resource,
        stepUpVerified: true,
      }),
    );
  });

  it('limits AUTHOR entry access to owned entries and denies publishing', () => {
    const author = customer('AUTHOR');

    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        author,
        'organization.context.read',
        customerContext(),
      ),
    );
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        author,
        'content_model.read',
        customerContext({ resourceOrganizationId: 'org-1' }),
      ),
    );
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        author,
        'content.create',
        customerContext({ resourceOrganizationId: 'org-1' }),
      ),
    );
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        author,
        'content.update',
        customerContext({
          resourceOrganizationId: 'org-1',
          resourceOwnerUserId: 'user-1',
        }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        author,
        'content.read',
        customerContext({
          resourceOrganizationId: 'org-1',
          resourceOwnerUserId: 'another-user',
        }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        author,
        'content.review',
        customerContext({ resourceOrganizationId: 'org-1' }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        author,
        'content.archive',
        customerContext({ resourceOrganizationId: 'org-1' }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        author,
        'content.publish',
        customerContext({ resourceOrganizationId: 'org-1' }),
      ),
    );
  });

  it('restricts destructive content deletion to owned draft or unpublished entries', () => {
    const author = customer('AUTHOR');

    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        author,
        'content.delete',
        customerContext({
          resourceOrganizationId: 'org-1',
          resourceOwnerUserId: 'user-1',
          resourceState: 'DRAFT',
        }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        author,
        'content.delete',
        customerContext({
          resourceOrganizationId: 'org-1',
          resourceOwnerUserId: 'user-1',
          resourceState: 'PUBLISHED',
        }),
      ),
    );
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(
        customer('EDITOR'),
        'content.delete',
        customerContext({
          resourceOrganizationId: 'org-1',
          resourceState: 'UNPUBLISHED',
        }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        customer('EDITOR'),
        'content.delete',
        customerContext({
          resourceOrganizationId: 'org-1',
          resourceState: 'PUBLISHED',
        }),
      ),
    );
  });

  it('fails closed on missing, inactive, mismatched, or cross-tenant customer context', () => {
    denied(() => policy.authorizeCustomer(null, 'organization.read', customerContext()));
    denied(() =>
      policy.authorizeCustomer(
        customer('OWNER', { membershipStatus: 'SUSPENDED' }),
        'organization.read',
        customerContext(),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        customer('OWNER', { sessionPrincipalDomain: 'PLATFORM' }),
        'organization.read',
        customerContext(),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        customer('OWNER'),
        'organization.read',
        customerContext({ organizationId: 'org-2' }),
      ),
    );
    denied(() =>
      policy.authorizeCustomer(
        customer('OWNER'),
        'content.read',
        customerContext({ resourceOrganizationId: 'org-2' }),
      ),
    );
    denied(() => policy.authorizeCustomer(customer('OWNER'), 'content.read', customerContext()));
  });

  it('requires explicit entitlement allowance when a permission is gated by plan', () => {
    const editor = customer('EDITOR');
    const context = customerContext({ resourceOrganizationId: 'org-1' });

    assert.doesNotThrow(() => policy.authorizeCustomer(editor, 'content.publish', context));
    denied(() =>
      policy.authorizeCustomer(editor, 'content.publish', {
        ...context,
        entitlementAllowed: false,
      }),
    );
  });

  it('requires step-up for role assignment and credential lifecycle operations', () => {
    const owner = customer('OWNER');
    const context = customerContext({ resourceOrganizationId: 'org-1' });

    denied(() =>
      policy.authorizeCustomer(owner, 'role.assign', {
        ...context,
        targetRole: 'ADMIN',
      }),
    );
    denied(() => policy.authorizeCustomer(owner, 'credential.rotate', context));
    assert.doesNotThrow(() =>
      policy.authorizeCustomer(owner, 'credential.rotate', {
        ...context,
        stepUpVerified: true,
      }),
    );
  });
});

describe('Platform authorization policy', () => {
  it('requires an active platform principal with MFA and a PLATFORM session', () => {
    denied(() =>
      policy.authorizePlatform(
        platform('PLATFORM_ADMIN', { mfaVerified: false }),
        'platform.tenant.lifecycle',
      ),
    );
    denied(() =>
      policy.authorizePlatform(
        platform('PLATFORM_ADMIN', { staffStatus: 'SUSPENDED' }),
        'platform.tenant.lifecycle',
      ),
    );
    denied(() =>
      policy.authorizePlatform(
        platform('PLATFORM_ADMIN', { sessionPrincipalDomain: 'CUSTOMER' }),
        'platform.tenant.lifecycle',
      ),
    );
    assert.doesNotThrow(() =>
      policy.authorizePlatform(platform('PLATFORM_ADMIN'), 'platform.tenant.lifecycle'),
    );
  });

  it('keeps platform support separate from tenant content and grant approval', () => {
    const support = platform('PLATFORM_SUPPORT');

    assert.doesNotThrow(() => policy.authorizePlatform(support, 'platform.support.grant.request'));
    assert.doesNotThrow(() => policy.authorizePlatform(support, 'platform.support.case.manage'));
    assert.doesNotThrow(() => policy.authorizePlatform(support, 'platform.support.grant.use'));
    assert.doesNotThrow(() => policy.authorizePlatform(support, 'platform.support.grant.revoke'));
    denied(() => policy.authorizePlatform(support, 'platform.tenant.metadata.read'));
    denied(() => policy.authorizePlatform(support, 'platform.support.grant.approve'));
    denied(() => policy.authorizePlatform(support, 'platform.billing.manage'));
  });

  it('restricts support-grant approval to PLATFORM_ADMIN and PLATFORM_SECURITY_ADMIN', () => {
    assert.doesNotThrow(() =>
      policy.authorizePlatform(platform('PLATFORM_ADMIN'), 'platform.support.grant.approve'),
    );
    assert.doesNotThrow(() =>
      policy.authorizePlatform(
        platform('PLATFORM_SECURITY_ADMIN'),
        'platform.support.grant.approve',
      ),
    );
    denied(() =>
      policy.authorizePlatform(platform('PLATFORM_OWNER'), 'platform.support.grant.approve'),
    );
    assert.doesNotThrow(() =>
      policy.authorizePlatform(platform('PLATFORM_OWNER'), 'platform.support.grant.revoke'),
    );
    assert.doesNotThrow(() =>
      policy.authorizePlatform(platform('PLATFORM_ADMIN'), 'platform.support.grant.revoke'),
    );
    assert.doesNotThrow(() =>
      policy.authorizePlatform(
        platform('PLATFORM_SECURITY_ADMIN'),
        'platform.support.grant.revoke',
      ),
    );
  });

  it('restricts platform role assignment and revocation to PLATFORM_OWNER', () => {
    const owner = platform('PLATFORM_OWNER');
    const admin = platform('PLATFORM_ADMIN');
    const support = platform('PLATFORM_SUPPORT');

    assert.doesNotThrow(() => policy.authorizePlatform(owner, 'platform.staff.roles.assign'));
    assert.doesNotThrow(() => policy.authorizePlatform(owner, 'platform.staff.roles.revoke'));
    denied(() => policy.authorizePlatform(admin, 'platform.staff.roles.assign'));
    denied(() => policy.authorizePlatform(admin, 'platform.staff.roles.revoke'));
    denied(() => policy.authorizePlatform(support, 'platform.staff.roles.assign'));
    denied(() => policy.authorizePlatform(support, 'platform.staff.roles.revoke'));
  });

  it('keeps billing, security, and auditor permissions separate', () => {
    assert.doesNotThrow(() =>
      policy.authorizePlatform(platform('PLATFORM_BILLING_ADMIN'), 'platform.billing.manage'),
    );
    denied(() =>
      policy.authorizePlatform(platform('PLATFORM_BILLING_ADMIN'), 'platform.security.manage'),
    );
    assert.doesNotThrow(() =>
      policy.authorizePlatform(platform('PLATFORM_SECURITY_ADMIN'), 'platform.security.incident'),
    );
    assert.doesNotThrow(() =>
      policy.authorizePlatform(platform('PLATFORM_AUDITOR'), 'platform.audit.read'),
    );
    denied(() =>
      policy.authorizePlatform(platform('PLATFORM_AUDITOR'), 'platform.configuration.manage'),
    );
  });

  it('does not grant platform roles customer authorization or vice versa', () => {
    denied(() =>
      policy.authorizeCustomer(platform('PLATFORM_OWNER'), 'organization.read', customerContext()),
    );
    denied(() => policy.authorizePlatform(customer('OWNER'), 'platform.configuration.manage'));
  });
});
