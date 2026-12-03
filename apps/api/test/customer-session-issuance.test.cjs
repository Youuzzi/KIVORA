const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { AuthRateLimitService } = require('../dist/modules/identity/auth-rate-limit.service.js');
const {
  CustomerSessionIssuanceService,
} = require('../dist/modules/identity/customer-session-issuance.service.js');
const {
  SessionPrincipalResolver,
} = require('../dist/modules/identity/session-principal.resolver.js');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 30000 }, fn);

describe('Customer session issuance', { skip: !databaseUrl, timeout: 180000 }, () => {
  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const organizationLifecycle = new OrganizationLifecycleService(prisma, audit);
  const resolver = new SessionPrincipalResolver(prisma);

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  function createService(overrides = {}) {
    const passwordHasher = overrides.passwordHasher ?? {
      hash: async () => 'dummy-password-hash',
      verify: async (password, encodedHash) =>
        password === 'correct-password' && encodedHash === 'stored-password-hash',
    };
    const keyProvider = {
      getKeys: () => [{ version: 'test', secret: Buffer.alloc(32, 0x42) }],
    };
    const rateLimit = new AuthRateLimitService(prisma, keyProvider);
    return new CustomerSessionIssuanceService(prisma, passwordHasher, rateLimit, audit);
  }

  async function createCustomer(label) {
    const user = await prisma.user.create({
      data: {
        normalizedEmail: label + '-' + randomUUID() + '@example.test',
        passwordHash: 'stored-password-hash',
        emailVerifiedAt: new Date(),
      },
    });
    const organizationSlug = 'login-' + randomUUID();
    const organization = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: user.id,
      slug: organizationSlug,
      displayName: 'Login Session Test Workspace',
    });
    return { user, organization, organizationSlug };
  }

  async function captureError(promise) {
    try {
      await promise;
      assert.fail('Expected the login operation to fail.');
    } catch (error) {
      assert.equal(
        typeof error?.getStatus,
        'function',
        error instanceof Error ? error.stack : String(error),
      );
      return error;
    }
  }

  testCase('issues a digest-only CUSTOMER session and renews idle expiry', async () => {
    const service = createService();
    await service.onModuleInit();
    const fixture = await createCustomer('login-success');
    const issued = await service.login({
      email: fixture.user.normalizedEmail,
      password: 'correct-password',
      organizationSlug: fixture.organizationSlug,
      networkIdentifier: 'login-success-' + randomUUID(),
      requestId: 'login-success-' + randomUUID(),
    });

    const session = await prisma.browserSession.findUniqueOrThrow({
      where: { id: issued.sessionId },
    });
    assert.equal(session.principalDomain, 'CUSTOMER');
    assert.equal(session.organizationId, fixture.organization.organizationId);
    assert.equal(session.platformStaffIdentityId, null);
    assert.equal(session.assuranceLevel, 'PASSWORD');
    assert.equal(session.tokenDigest, createHash('sha256').update(issued.rawToken).digest('hex'));
    assert.notEqual(session.tokenDigest, issued.rawToken);
    assert.equal(session.absoluteExpiresAt.getTime(), issued.expiresAt.getTime());

    const resolved = await resolver.resolveCustomer(issued.rawToken);
    assert.equal(resolved.userId, fixture.user.id);
    assert.equal(resolved.organizationId, fixture.organization.organizationId);
    assert.equal(resolved.role, 'OWNER');

    const renewalRawToken = randomBytes(32).toString('base64url');
    const renewalNow = new Date();
    const renewalCreatedAt = new Date(renewalNow.getTime() - 10 * 60 * 1000);
    const priorIdleExpiry = new Date(renewalNow.getTime() + 5 * 60 * 1000);
    const renewalAbsoluteExpiry = new Date(renewalNow.getTime() + 8 * 60 * 60 * 1000);
    const renewalSession = await prisma.browserSession.create({
      data: {
        userId: fixture.user.id,
        principalDomain: 'CUSTOMER',
        organizationId: fixture.organization.organizationId,
        tokenDigest: createHash('sha256').update(renewalRawToken).digest('hex'),
        idleExpiresAt: priorIdleExpiry,
        absoluteExpiresAt: renewalAbsoluteExpiry,
        lastSeenAt: renewalCreatedAt,
        assuranceLevel: 'PASSWORD',
        createdAt: renewalCreatedAt,
      },
    });
    await resolver.resolveCustomer(renewalRawToken);
    const refreshed = await prisma.browserSession.findUniqueOrThrow({
      where: { id: renewalSession.id },
    });
    assert.ok(refreshed.idleExpiresAt > priorIdleExpiry);
    assert.ok(refreshed.idleExpiresAt <= refreshed.absoluteExpiresAt);

    const auditEvent = await prisma.securityAuditEvent.findFirst({
      where: {
        eventType: 'AUTHENTICATION.CUSTOMER_SESSION_ISSUED',
        targetId: issued.sessionId,
      },
    });
    assert.ok(auditEvent);
    assert.equal(auditEvent.actorUserId, fixture.user.id);
    assert.equal(auditEvent.organizationId, fixture.organization.organizationId);
  });

  testCase('uses generic errors for wrong credentials and unknown accounts', async () => {
    const service = createService();
    await service.onModuleInit();
    const fixture = await createCustomer('login-denied');
    const wrongPassword = await captureError(
      service.login({
        email: fixture.user.normalizedEmail,
        password: 'wrong-password',
        organizationSlug: fixture.organizationSlug,
        networkIdentifier: 'login-wrong-' + randomUUID(),
      }),
    );
    const unknownAccount = await captureError(
      service.login({
        email: 'missing-' + randomUUID() + '@example.test',
        password: 'wrong-password',
        organizationSlug: fixture.organizationSlug,
        networkIdentifier: 'login-missing-' + randomUUID(),
      }),
    );

    assert.equal(wrongPassword.getStatus(), 401);
    assert.equal(unknownAccount.getStatus(), 401);
    assert.equal(wrongPassword.message, unknownAccount.message);
    assert.equal(wrongPassword.message, 'Email, password, or workspace is incorrect.');
  });

  testCase('revalidates membership inside the session transaction', async () => {
    const fixture = await createCustomer('login-membership-race');
    const secondOwner = await prisma.user.create({
      data: {
        normalizedEmail: 'login-membership-backup-' + randomUUID() + '@example.test',
        passwordHash: 'unused-password-hash',
        emailVerifiedAt: new Date(),
      },
    });
    await prisma.organizationMembership.create({
      data: {
        organizationId: fixture.organization.organizationId,
        userId: secondOwner.id,
        role: 'OWNER',
        status: 'ACTIVE',
      },
    });
    let changedMembership = false;
    const passwordHasher = {
      hash: async () => 'dummy-password-hash',
      verify: async (password, encodedHash) => {
        if (password === 'correct-password' && encodedHash === 'stored-password-hash') {
          if (!changedMembership) {
            changedMembership = true;
            await prisma.organizationMembership.update({
              where: {
                organizationId_userId: {
                  organizationId: fixture.organization.organizationId,
                  userId: fixture.user.id,
                },
              },
              data: { status: 'SUSPENDED' },
            });
          }
          return true;
        }
        return false;
      },
    };
    const service = createService({ passwordHasher });
    await service.onModuleInit();
    const error = await captureError(
      service.login({
        email: fixture.user.normalizedEmail,
        password: 'correct-password',
        organizationSlug: fixture.organizationSlug,
        networkIdentifier: 'login-suspended-' + randomUUID(),
      }),
    );

    assert.equal(error.getStatus(), 401);
    assert.equal(
      await prisma.browserSession.count({
        where: { userId: fixture.user.id, principalDomain: 'CUSTOMER' },
      }),
      0,
    );
  });

  testCase('blocks repeated password attempts by both account and network', async () => {
    const service = createService();
    await service.onModuleInit();
    const email = 'rate-limit-' + randomUUID() + '@example.test';
    const networkIdentifier = 'login-rate-limit-' + randomUUID();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const error = await captureError(
        service.login({
          email,
          password: 'wrong-password',
          organizationSlug: 'unknown-workspace',
          networkIdentifier,
        }),
      );
      assert.equal(error.getStatus(), 401);
    }

    const blocked = await captureError(
      service.login({
        email,
        password: 'wrong-password',
        organizationSlug: 'unknown-workspace',
        networkIdentifier,
      }),
    );
    assert.equal(blocked.getStatus(), 429);
  });

  testCase('blocks repeated password attempts across accounts from one network', async () => {
    const service = createService();
    await service.onModuleInit();
    const networkIdentifier = 'shared-login-network-' + randomUUID();

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const error = await captureError(
        service.login({
          email: 'network-limit-' + randomUUID() + '@example.test',
          password: 'wrong-password',
          organizationSlug: 'unknown-workspace',
          networkIdentifier,
        }),
      );
      assert.equal(error.getStatus(), 401);
    }

    const blocked = await captureError(
      service.login({
        email: 'network-limit-' + randomUUID() + '@example.test',
        password: 'wrong-password',
        organizationSlug: 'unknown-workspace',
        networkIdentifier,
      }),
    );
    assert.equal(blocked.getStatus(), 429);
  });
});
