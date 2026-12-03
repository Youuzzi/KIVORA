const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  SessionPrincipalResolver,
} = require('../dist/modules/identity/session-principal.resolver.js');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 15000 }, fn);

describe('Session principal resolution', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();
  const resolver = new SessionPrincipalResolver(prisma);
  const organizationLifecycle = new OrganizationLifecycleService(
    prisma,
    new SecurityAuditService(),
  );

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createUser(label) {
    return prisma.user.create({
      data: {
        normalizedEmail: label + '-' + randomUUID() + '@example.test',
        emailVerifiedAt: new Date(),
      },
    });
  }

  async function createCustomerPrincipal() {
    const user = await createUser('resolver-customer');
    const created = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: user.id,
      slug: 'resolver-' + randomUUID(),
      displayName: 'Session Resolver Tenant',
    });
    const organization = await prisma.organization.findUniqueOrThrow({
      where: { id: created.organizationId },
    });
    const membership = await prisma.organizationMembership.findUniqueOrThrow({
      where: {
        organizationId_userId: {
          organizationId: organization.id,
          userId: user.id,
        },
      },
    });
    return { user, organization, membership };
  }

  async function createPlatformPrincipal() {
    const user = await createUser('resolver-platform');
    const staff = await prisma.platformStaffIdentity.create({
      data: { userId: user.id, status: 'ACTIVE', activatedAt: new Date() },
    });
    const actorUser = await createUser('resolver-governor');
    const actorStaff = await prisma.platformStaffIdentity.create({
      data: { userId: actorUser.id, status: 'ACTIVE', activatedAt: new Date() },
    });
    const actorAssignment = await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: actorStaff.id,
        role: 'PLATFORM_OWNER',
        assignedByStaffIdentityId: staff.id,
        assignmentReason: 'Session resolver test governance fixture',
      },
    });
    const assignment = await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: staff.id,
        role: 'PLATFORM_SECURITY_ADMIN',
        assignedByStaffIdentityId: actorStaff.id,
        assignmentReason: 'Session resolver test principal fixture',
      },
    });
    return { user, staff, actorUser, actorStaff, actorAssignment, assignment };
  }

  function createToken() {
    const rawToken = randomBytes(32).toString('base64url');
    return {
      rawToken,
      tokenDigest: createHash('sha256').update(rawToken, 'utf8').digest('hex'),
    };
  }

  async function createCustomerSession(userId, organizationId, overrides = {}) {
    const now = Date.now();
    const token = createToken();
    const session = await prisma.browserSession.create({
      data: {
        userId,
        principalDomain: 'CUSTOMER',
        organizationId,
        tokenDigest: token.tokenDigest,
        idleExpiresAt: new Date(now + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(now + 8 * 60 * 60 * 1000),
        assuranceLevel: 'PASSWORD',
        assuranceAt: null,
        ...overrides,
      },
    });
    return { ...token, session };
  }

  async function createPlatformSession(userId, staffIdentityId, overrides = {}) {
    const now = Date.now();
    const token = createToken();
    const session = await prisma.browserSession.create({
      data: {
        userId,
        principalDomain: 'PLATFORM',
        platformStaffIdentityId: staffIdentityId,
        tokenDigest: token.tokenDigest,
        idleExpiresAt: new Date(now + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(now + 8 * 60 * 60 * 1000),
        assuranceLevel: 'MFA_WEBAUTHN',
        assuranceAt: new Date(now - 1000),
        ...overrides,
      },
    });
    return { ...token, session };
  }

  async function cleanupCustomer(principal, additionalUserIds = []) {
    await prisma.browserSession.deleteMany({ where: { userId: principal.user.id } });
    await prisma.organization.delete({ where: { id: principal.organization.id } });
    await prisma.user.deleteMany({
      where: { id: { in: [principal.user.id, ...additionalUserIds] } },
    });
  }

  async function cleanupPlatform(principal) {
    await prisma.browserSession.deleteMany({
      where: { platformStaffIdentityId: principal.staff.id },
    });
    const staffIds = [principal.staff.id, principal.actorStaff.id];
    await prisma.platformRoleAssignment.deleteMany({
      where: {
        OR: [
          { staffIdentityId: { in: staffIds } },
          { assignedByStaffIdentityId: { in: staffIds } },
          { revokedByStaffIdentityId: { in: staffIds } },
        ],
      },
    });
    await prisma.platformStaffIdentity.deleteMany({ where: { id: { in: staffIds } } });
    await prisma.user.deleteMany({
      where: { id: { in: [principal.user.id, principal.actorUser.id] } },
    });
  }

  testCase('resolves an active customer session into its exact tenant membership', async () => {
    const principal = await createCustomerPrincipal();
    const token = await createCustomerSession(principal.user.id, principal.organization.id);

    const resolved = await resolver.resolveCustomer(token.rawToken);

    assert.deepEqual(resolved, {
      domain: 'CUSTOMER',
      sessionPrincipalDomain: 'CUSTOMER',
      userId: principal.user.id,
      organizationId: principal.organization.id,
      membershipId: principal.membership.id,
      sessionId: token.session.id,
      role: 'OWNER',
      membershipStatus: 'ACTIVE',
    });
    await cleanupCustomer(principal);
  });

  testCase('rejects malformed, non-canonical, and unknown session tokens', async () => {
    await assert.rejects(
      resolver.resolveCustomer('not-a-session-token'),
      /session is invalid or no longer available/i,
    );
    await assert.rejects(
      resolver.resolveCustomer('A'.repeat(43)),
      /session is invalid or no longer available/i,
    );
    await assert.rejects(
      resolver.resolveCustomer('A'.repeat(42) + 'B'),
      /session is invalid or no longer available/i,
    );
    const token = createToken();
    await assert.rejects(
      resolver.resolveCustomer(token.rawToken),
      /session is invalid or no longer available/i,
    );
  });

  testCase(
    'fails closed when the customer account, membership, or organization is inactive',
    async () => {
      const principal = await createCustomerPrincipal();
      const backupOwner = await createUser('resolver-backup-owner');
      await prisma.organizationMembership.create({
        data: {
          organizationId: principal.organization.id,
          userId: backupOwner.id,
          role: 'OWNER',
          status: 'ACTIVE',
        },
      });
      const token = await createCustomerSession(principal.user.id, principal.organization.id);

      await prisma.organizationMembership.update({
        where: { id: principal.membership.id },
        data: { status: 'SUSPENDED' },
      });
      await assert.rejects(
        resolver.resolveCustomer(token.rawToken),
        /session is invalid or no longer available/i,
      );

      await prisma.organizationMembership.update({
        where: { id: principal.membership.id },
        data: { status: 'ACTIVE' },
      });
      await prisma.organization.update({
        where: { id: principal.organization.id },
        data: { status: 'SUSPENDED' },
      });
      await assert.rejects(
        resolver.resolveCustomer(token.rawToken),
        /session is invalid or no longer available/i,
      );

      await prisma.organization.update({
        where: { id: principal.organization.id },
        data: { status: 'ACTIVE' },
      });
      await prisma.user.update({
        where: { id: principal.user.id },
        data: { status: 'SUSPENDED' },
      });
      await assert.rejects(
        resolver.resolveCustomer(token.rawToken),
        /session is invalid or no longer available/i,
      );
      await cleanupCustomer(principal, [backupOwner.id]);
    },
  );

  testCase('rejects revoked and expired customer sessions', async () => {
    const principal = await createCustomerPrincipal();
    const revoked = await createCustomerSession(principal.user.id, principal.organization.id);
    await prisma.browserSession.update({
      where: { id: revoked.session.id },
      data: { revokedAt: new Date(), revocationReason: 'LOGOUT' },
    });
    await assert.rejects(
      resolver.resolveCustomer(revoked.rawToken),
      /session is invalid or no longer available/i,
    );

    const now = Date.now();
    const expired = await createCustomerSession(principal.user.id, principal.organization.id, {
      createdAt: new Date(now - 3 * 60 * 60 * 1000),
      lastSeenAt: new Date(now - 2 * 60 * 60 * 1000),
      idleExpiresAt: new Date(now - 60 * 60 * 1000),
      absoluteExpiresAt: new Date(now - 30 * 60 * 1000),
    });
    await assert.rejects(
      resolver.resolveCustomer(expired.rawToken),
      /session is invalid or no longer available/i,
    );
    await cleanupCustomer(principal);
  });

  testCase(
    'resolves platform sessions only with active staff, active role, and WebAuthn assurance',
    async () => {
      const principal = await createPlatformPrincipal();
      const token = await createPlatformSession(principal.user.id, principal.staff.id);

      const resolved = await resolver.resolvePlatform(token.rawToken);

      assert.deepEqual(resolved, {
        domain: 'PLATFORM',
        sessionPrincipalDomain: 'PLATFORM',
        userId: principal.user.id,
        staffIdentityId: principal.staff.id,
        sessionId: token.session.id,
        role: 'PLATFORM_SECURITY_ADMIN',
        staffStatus: 'ACTIVE',
        mfaVerified: true,
      });
      await cleanupPlatform(principal);
    },
  );

  testCase('rejects a customer session from the platform resolver and vice versa', async () => {
    const customer = await createCustomerPrincipal();
    const customerToken = await createCustomerSession(customer.user.id, customer.organization.id);
    await assert.rejects(
      resolver.resolvePlatform(customerToken.rawToken),
      /session is invalid or no longer available/i,
    );
    await cleanupCustomer(customer);

    const platform = await createPlatformPrincipal();
    const platformToken = await createPlatformSession(platform.user.id, platform.staff.id);
    await assert.rejects(
      resolver.resolveCustomer(platformToken.rawToken),
      /session is invalid or no longer available/i,
    );
    await cleanupPlatform(platform);
  });

  testCase('rejects platform sessions after staff suspension or role revocation', async () => {
    const principal = await createPlatformPrincipal();
    const token = await createPlatformSession(principal.user.id, principal.staff.id);

    await prisma.platformStaffIdentity.update({
      where: { id: principal.staff.id },
      data: { status: 'SUSPENDED' },
    });
    await assert.rejects(
      resolver.resolvePlatform(token.rawToken),
      /session is invalid or no longer available/i,
    );

    await prisma.platformStaffIdentity.update({
      where: { id: principal.staff.id },
      data: { status: 'ACTIVE' },
    });
    await prisma.platformRoleAssignment.update({
      where: { id: principal.assignment.id },
      data: {
        revokedByStaffIdentityId: principal.actorStaff.id,
        revokedAt: new Date(),
        revocationReason: 'Test role revocation',
      },
    });
    await assert.rejects(
      resolver.resolvePlatform(token.rawToken),
      /session is invalid or no longer available/i,
    );
    await cleanupPlatform(principal);
  });

  testCase('rejects a platform session after its own revocation', async () => {
    const principal = await createPlatformPrincipal();
    const token = await createPlatformSession(principal.user.id, principal.staff.id);
    await prisma.browserSession.update({
      where: { id: token.session.id },
      data: { revokedAt: new Date(), revocationReason: 'SECURITY' },
    });

    await assert.rejects(
      resolver.resolvePlatform(token.rawToken),
      /session is invalid or no longer available/i,
    );
    await cleanupPlatform(principal);
  });
});
