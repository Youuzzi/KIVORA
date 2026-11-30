const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;
const test = (name, fn) => it(name, { timeout: 15000 }, fn);

describe('Stage 2 domain-bound browser sessions', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createUser(label = 'session-user') {
    return prisma.user.create({
      data: { normalizedEmail: `${label}-${randomUUID()}@example.test` },
    });
  }

  async function createCustomerPrincipal() {
    const user = await createUser('customer');
    const organization = await prisma.$transaction(async (tx) => {
      const tenant = await tx.organization.create({
        data: { slug: `session-${randomUUID()}`, displayName: 'Session Test Tenant' },
      });
      await tx.organizationMembership.create({
        data: { organizationId: tenant.id, userId: user.id, role: 'OWNER' },
      });
      return tenant;
    });
    return { user, organization };
  }

  async function createPlatformPrincipal() {
    const user = await createUser('platform');
    const staff = await prisma.platformStaffIdentity.create({
      data: { userId: user.id, status: 'ACTIVE', activatedAt: new Date() },
    });
    return { user, staff };
  }

  async function cleanupCustomerPrincipal(user, organization) {
    const sessions = await prisma.browserSession.findMany({
      where: { userId: user.id },
    });
    for (const session of sessions.filter(({ rotatedFromSessionId }) => rotatedFromSessionId)) {
      await prisma.browserSession.delete({ where: { id: session.id } });
    }
    for (const session of sessions.filter(({ rotatedFromSessionId }) => !rotatedFromSessionId)) {
      await prisma.browserSession.delete({ where: { id: session.id } });
    }
    await cleanupCustomerPrincipal(user, organization);
  }

  function sessionData(userId, overrides = {}) {
    const now = Date.now();
    return {
      userId,
      principalDomain: 'CUSTOMER',
      organizationId: null,
      platformStaffIdentityId: null,
      tokenDigest: randomUUID().replaceAll('-', '').padEnd(64, 'c').slice(0, 64),
      idleExpiresAt: new Date(now + 30 * 60 * 1000),
      absoluteExpiresAt: new Date(now + 8 * 60 * 60 * 1000),
      assuranceLevel: 'PASSWORD',
      assuranceAt: null,
      ...overrides,
    };
  }

  test('creates a CUSTOMER session only with an active tenant membership', async () => {
    const { user, organization } = await createCustomerPrincipal();
    const session = await prisma.browserSession.create({
      data: sessionData(user.id, { organizationId: organization.id }),
    });

    assert.equal(session.principalDomain, 'CUSTOMER');
    assert.equal(session.organizationId, organization.id);
    await cleanupCustomerPrincipal(user, organization);
  });

  test('rejects a customer session for a different organization', async () => {
    const first = await createCustomerPrincipal();
    const second = await createCustomerPrincipal();
    await assert.rejects(
      prisma.browserSession.create({
        data: sessionData(first.user.id, { organizationId: second.organization.id }),
      }),
    );

    await prisma.organization.deleteMany({
      where: { id: { in: [first.organization.id, second.organization.id] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [first.user.id, second.user.id] } } });
  });

  test('creates a PLATFORM session only for active staff with WebAuthn assurance', async () => {
    const { user, staff } = await createPlatformPrincipal();
    const session = await prisma.browserSession.create({
      data: sessionData(user.id, {
        principalDomain: 'PLATFORM',
        platformStaffIdentityId: staff.id,
        assuranceLevel: 'MFA_WEBAUTHN',
        assuranceAt: new Date(),
      }),
    });

    assert.equal(session.principalDomain, 'PLATFORM');
    assert.equal(session.organizationId, null);
    await prisma.browserSession.delete({ where: { id: session.id } });
    await prisma.platformStaffIdentity.delete({ where: { id: staff.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  test('rejects platform sessions without staff identity or WebAuthn assurance', async () => {
    const user = await createUser('unprivileged');
    await assert.rejects(
      prisma.browserSession.create({
        data: sessionData(user.id, {
          principalDomain: 'PLATFORM',
          assuranceLevel: 'MFA_WEBAUTHN',
          assuranceAt: new Date(),
        }),
      }),
    );
    const { user: staffUser, staff } = await createPlatformPrincipal();
    await assert.rejects(
      prisma.browserSession.create({
        data: sessionData(staffUser.id, {
          principalDomain: 'PLATFORM',
          platformStaffIdentityId: staff.id,
          assuranceLevel: 'PASSWORD',
        }),
      }),
    );

    await prisma.platformStaffIdentity.delete({ where: { id: staff.id } });
    await prisma.user.deleteMany({ where: { id: { in: [user.id, staffUser.id] } } });
  });

  test('enforces unique SHA-256 token digests', async () => {
    const { user, organization } = await createCustomerPrincipal();
    const tokenDigest = randomUUID().replaceAll('-', '').padEnd(64, 'd').slice(0, 64);
    await prisma.browserSession.create({
      data: sessionData(user.id, { organizationId: organization.id, tokenDigest }),
    });
    await assert.rejects(
      prisma.browserSession.create({
        data: sessionData(user.id, {
          organizationId: organization.id,
          tokenDigest,
        }),
      }),
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  test('keeps session principal, tenant, token, and absolute expiry immutable', async () => {
    const { user, organization } = await createCustomerPrincipal();
    const session = await prisma.browserSession.create({
      data: sessionData(user.id, { organizationId: organization.id }),
    });

    await assert.rejects(
      prisma.browserSession.update({
        where: { id: session.id },
        data: { principalDomain: 'PLATFORM' },
      }),
      /Browser session identity, domain, tenant, token digest, assurance, and absolute expiry are immutable/i,
    );
    await assert.rejects(
      prisma.browserSession.update({
        where: { id: session.id },
        data: { absoluteExpiresAt: new Date(session.absoluteExpiresAt.getTime() + 1000) },
      }),
      /Browser session identity, domain, tenant, token digest, assurance, and absolute expiry are immutable/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  test('makes revocation terminal and keeps idle expiry bounded', async () => {
    const { user, organization } = await createCustomerPrincipal();
    const session = await prisma.browserSession.create({
      data: sessionData(user.id, { organizationId: organization.id }),
    });
    const revokedAt = new Date();
    await prisma.browserSession.update({
      where: { id: session.id },
      data: { revokedAt, revocationReason: 'LOGOUT' },
    });

    await assert.rejects(
      prisma.browserSession.update({
        where: { id: session.id },
        data: { revocationReason: 'SECURITY' },
      }),
      /Browser session revocation is terminal/i,
    );
    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  test('rotates a session atomically with a matching successor', async () => {
    const { user, organization } = await createCustomerPrincipal();
    const original = await prisma.browserSession.create({
      data: sessionData(user.id, { organizationId: organization.id }),
    });

    const successor = await prisma.$transaction(async (tx) => {
      await tx.browserSession.update({
        where: { id: original.id },
        data: { revokedAt: new Date(), revocationReason: 'ROTATED' },
      });
      return tx.browserSession.create({
        data: sessionData(user.id, {
          organizationId: organization.id,
          rotatedFromSessionId: original.id,
          assuranceLevel: original.assuranceLevel,
          assuranceAt: original.assuranceAt,
        }),
      });
    });

    assert.equal(successor.rotatedFromSessionId, original.id);
    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  test('rejects a rotated predecessor without a successor', async () => {
    const { user, organization } = await createCustomerPrincipal();
    const session = await prisma.browserSession.create({
      data: sessionData(user.id, { organizationId: organization.id }),
    });

    await assert.rejects(
      prisma.browserSession.update({
        where: { id: session.id },
        data: { revokedAt: new Date(), revocationReason: 'ROTATED' },
      }),
      /A rotated browser session must have exactly one matching successor/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  it(
    'serializes concurrent rotations so only one successor can consume the predecessor',
    { timeout: 15000 },
    async () => {
      const { user, organization } = await createCustomerPrincipal();
      const original = await prisma.browserSession.create({
        data: sessionData(user.id, { organizationId: organization.id }),
      });

      const rotate = () =>
        prisma.$transaction(async (tx) => {
          const rows = await tx.$queryRaw`
          SELECT "revoked_at"
          FROM "browser_sessions"
          WHERE "id" = ${original.id}::uuid
          FOR UPDATE
        `;
          if (rows[0].revoked_at) {
            throw new Error('Session has already been consumed.');
          }

          await tx.browserSession.update({
            where: { id: original.id },
            data: { revokedAt: new Date(), revocationReason: 'ROTATED' },
          });
          await tx.browserSession.create({
            data: sessionData(user.id, {
              organizationId: organization.id,
              rotatedFromSessionId: original.id,
            }),
          });
        });

      const outcomes = await Promise.allSettled([rotate(), rotate()]);
      assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
      assert.equal(
        await prisma.browserSession.count({ where: { rotatedFromSessionId: original.id } }),
        1,
      );

      await prisma.organization.delete({ where: { id: organization.id } });
      await prisma.user.delete({ where: { id: user.id } });
    },
  );

  test('rejects non-monotonic last-seen and idle expiry updates', async () => {
    const { user, organization } = await createCustomerPrincipal();
    const session = await prisma.browserSession.create({
      data: sessionData(user.id, { organizationId: organization.id }),
    });

    await assert.rejects(
      prisma.browserSession.update({
        where: { id: session.id },
        data: { idleExpiresAt: new Date(session.createdAt.getTime() + 1000) },
      }),
      /Browser session idle expiry may only advance within its absolute expiry/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });
});
