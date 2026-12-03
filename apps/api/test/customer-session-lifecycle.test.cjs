const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  CustomerSessionLifecycleService,
} = require('../dist/modules/identity/customer-session-lifecycle.service.js');
const {
  SessionPrincipalResolver,
} = require('../dist/modules/identity/session-principal.resolver.js');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 30000 }, fn);

describe('Customer session lifecycle', { skip: !databaseUrl, timeout: 180000 }, () => {
  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const organizationLifecycle = new OrganizationLifecycleService(prisma, audit);
  const resolver = new SessionPrincipalResolver(prisma);
  const lifecycle = new CustomerSessionLifecycleService(prisma, audit);

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createCustomer() {
    const user = await prisma.user.create({
      data: {
        normalizedEmail: 'session-lifecycle-' + randomUUID() + '@example.test',
        emailVerifiedAt: new Date(),
      },
    });
    const organizationSlug = 'session-lifecycle-' + randomUUID();
    const organization = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: user.id,
      slug: organizationSlug,
      displayName: 'Customer Session Lifecycle Test',
    });
    const sessionToken = randomBytes(32).toString('base64url');
    const now = new Date();
    const absoluteExpiresAt = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    const session = await prisma.browserSession.create({
      data: {
        userId: user.id,
        principalDomain: 'CUSTOMER',
        organizationId: organization.organizationId,
        tokenDigest: createHash('sha256').update(sessionToken).digest('hex'),
        idleExpiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        absoluteExpiresAt,
        lastSeenAt: now,
        createdAt: now,
        assuranceLevel: 'PASSWORD',
        assuranceAt: null,
      },
    });
    return { user, organization, session, sessionToken, absoluteExpiresAt };
  }

  async function cleanup(fixture) {
    const sessions = await prisma.browserSession.findMany({
      where: { userId: fixture.user.id },
    });
    for (const session of sessions.filter(({ rotatedFromSessionId }) => rotatedFromSessionId)) {
      await prisma.browserSession.delete({ where: { id: session.id } });
    }
    for (const session of sessions.filter(({ rotatedFromSessionId }) => !rotatedFromSessionId)) {
      await prisma.browserSession.delete({ where: { id: session.id } });
    }
    await prisma.organization.delete({ where: { id: fixture.organization.organizationId } });
    await prisma.user.delete({ where: { id: fixture.user.id } });
  }

  testCase('rotates a CUSTOMER session atomically and preserves its absolute expiry', async () => {
    const fixture = await createCustomer();
    const requestId = 'session-rotate-' + randomUUID();

    const successor = await lifecycle.rotate(fixture.sessionToken, requestId);
    const predecessorRecord = await prisma.browserSession.findUniqueOrThrow({
      where: { id: fixture.session.id },
    });
    const successorRecord = await prisma.browserSession.findUniqueOrThrow({
      where: { id: successor.sessionId },
    });

    assert.equal(predecessorRecord.revocationReason, 'ROTATED');
    assert.ok(predecessorRecord.revokedAt);
    assert.equal(successorRecord.rotatedFromSessionId, fixture.session.id);
    assert.equal(successorRecord.userId, fixture.user.id);
    assert.equal(successorRecord.organizationId, fixture.organization.organizationId);
    assert.equal(successorRecord.principalDomain, 'CUSTOMER');
    assert.equal(successorRecord.assuranceLevel, 'PASSWORD');
    assert.equal(successorRecord.absoluteExpiresAt.getTime(), fixture.absoluteExpiresAt.getTime());
    assert.equal(
      successorRecord.tokenDigest,
      createHash('sha256').update(successor.rawToken).digest('hex'),
    );
    assert.notEqual(successorRecord.tokenDigest, successor.rawToken);

    const principal = await resolver.resolveCustomer(successor.rawToken);
    assert.equal(principal.userId, fixture.user.id);
    assert.equal(principal.organizationId, fixture.organization.organizationId);
    await assert.rejects(
      resolver.resolveCustomer(fixture.sessionToken),
      /session is invalid or no longer available/i,
    );

    const event = await prisma.securityAuditEvent.findFirst({
      where: {
        eventType: 'AUTHENTICATION.CUSTOMER_SESSION_ROTATED',
        targetId: successor.sessionId,
        requestId,
      },
    });
    assert.ok(event);
    assert.equal(event.actorUserId, fixture.user.id);
    assert.equal(event.organizationId, fixture.organization.organizationId);
    await cleanup(fixture);
  });

  testCase('serializes concurrent rotations so only one successor is issued', async () => {
    const fixture = await createCustomer();
    const rotate = () => lifecycle.rotate(fixture.sessionToken);
    const outcomes = await Promise.allSettled([rotate(), rotate()]);

    assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
    assert.equal(
      await prisma.browserSession.count({
        where: { rotatedFromSessionId: fixture.session.id },
      }),
      1,
    );
    await cleanup(fixture);
  });

  testCase(
    'revokes a CUSTOMER session on logout and makes repeated logout idempotent',
    async () => {
      const fixture = await createCustomer();
      const requestId = 'session-logout-' + randomUUID();

      assert.deepEqual(await lifecycle.logout(fixture.sessionToken, requestId), { revoked: true });
      assert.deepEqual(await lifecycle.logout(fixture.sessionToken, requestId), { revoked: false });

      const revoked = await prisma.browserSession.findUniqueOrThrow({
        where: { id: fixture.session.id },
      });
      assert.equal(revoked.revocationReason, 'LOGOUT');
      assert.ok(revoked.revokedAt);
      await assert.rejects(
        resolver.resolveCustomer(fixture.sessionToken),
        /session is invalid or no longer available/i,
      );

      const events = await prisma.securityAuditEvent.count({
        where: {
          eventType: 'AUTHENTICATION.CUSTOMER_SESSION_REVOKED',
          targetId: fixture.session.id,
        },
      });
      assert.equal(events, 1);
      await cleanup(fixture);
    },
  );

  testCase('rejects malformed tokens without touching session state', async () => {
    await assert.rejects(
      lifecycle.rotate('not-a-session-token'),
      /session is invalid or no longer available/i,
    );
    await assert.rejects(
      lifecycle.logout('not-a-session-token'),
      /session is invalid or no longer available/i,
    );
  });
});
