const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { Argon2idPasswordHasher } = require('../dist/modules/identity/argon2id-password-hasher.js');
const { AuthRateLimitService } = require('../dist/modules/identity/auth-rate-limit.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');
const {
  IdentityTokenConsumptionService,
} = require('../dist/modules/identity/identity-token-consumption.service.js');

const databaseUrl = process.env.DATABASE_URL;

describe('Stage 2 identity token consumption', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();
  const passwordHasher = new Argon2idPasswordHasher();
  const rateLimit = new AuthRateLimitService(prisma, {
    getKeys: () => [{ version: 'consumption-test-v1', secret: Buffer.alloc(32, 43) }],
  });
  const networkIdentifier = '203.0.113.0/24';
  const audit = new SecurityAuditService();
  const service = new IdentityTokenConsumptionService(prisma, passwordHasher, rateLimit, audit);

  before(async () => prisma.$connect());
  after(async () => {
    await prisma.authRateLimitBucket.deleteMany({ where: { keyVersion: 'consumption-test-v1' } });
    await prisma.$disconnect();
  });

  async function createUser() {
    return prisma.user.create({
      data: {
        normalizedEmail: `consume-${randomUUID()}@example.test`,
        passwordHash: 'old-password-hash',
      },
    });
  }

  async function createCustomerPrincipal() {
    const user = await createUser();
    const organization = await prisma.$transaction(async (transaction) => {
      const tenant = await transaction.organization.create({
        data: {
          slug: `consume-${randomUUID()}`,
          displayName: 'Token Consumption Test',
        },
      });
      await transaction.organizationMembership.create({
        data: { organizationId: tenant.id, userId: user.id, role: 'OWNER' },
      });
      return tenant;
    });
    return { user, organization };
  }

  async function createSession(user, organization) {
    const now = Date.now();
    return prisma.browserSession.create({
      data: {
        userId: user.id,
        principalDomain: 'CUSTOMER',
        organizationId: organization.id,
        tokenDigest: randomBytes(32).toString('hex'),
        idleExpiresAt: new Date(now + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(now + 8 * 60 * 60 * 1000),
        assuranceLevel: 'PASSWORD',
      },
    });
  }

  async function createToken(model, user, overrides = {}) {
    const rawToken = randomBytes(32).toString('base64url');
    const token = await model.create({
      data: {
        userId: user.id,
        normalizedEmail: user.normalizedEmail,
        tokenDigest: createHash('sha256').update(rawToken).digest('hex'),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        ...overrides,
      },
    });
    return { rawToken, token };
  }

  async function cleanup(user, organization) {
    await prisma.browserSession.deleteMany({ where: { userId: user.id } });
    if (organization) {
      await prisma.organization.delete({ where: { id: organization.id } });
    }
    await prisma.user.delete({ where: { id: user.id } });
  }

  it('verifies the current email and consumes every outstanding verification token', async () => {
    const user = await createUser();
    const first = await createToken(prisma.emailVerificationToken, user);
    await createToken(prisma.emailVerificationToken, user);

    await service.consumeEmailVerification(first.rawToken, networkIdentifier);

    const updatedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.ok(updatedUser.emailVerifiedAt);
    const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
      where: { eventType: 'IDENTITY.EMAIL_VERIFICATION_COMPLETED', targetId: first.token.id },
    });
    assert.equal(auditEvent.actorUserId, user.id);
    assert.equal(auditEvent.outcome, 'SUCCEEDED');
    assert.equal(
      await prisma.emailVerificationToken.count({
        where: { userId: user.id, consumedAt: null },
      }),
      0,
    );
    await cleanup(user);
  });

  it('rolls back email verification when its security audit write fails', async () => {
    const user = await createUser();
    const { rawToken, token } = await createToken(prisma.emailVerificationToken, user);
    const failingAudit = {
      record: async () => {
        throw new Error('forced audit failure');
      },
    };
    const failingService = new IdentityTokenConsumptionService(
      prisma,
      passwordHasher,
      rateLimit,
      failingAudit,
    );

    await assert.rejects(
      failingService.consumeEmailVerification(rawToken, networkIdentifier),
      /forced audit failure/,
    );
    const unchangedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const unchangedToken = await prisma.emailVerificationToken.findUniqueOrThrow({
      where: { id: token.id },
    });
    assert.equal(unchangedUser.emailVerifiedAt, null);
    assert.equal(unchangedToken.consumedAt, null);
    await cleanup(user);
  });

  it('rejects verification tokens after the account email changes', async () => {
    const user = await createUser();
    const { rawToken } = await createToken(prisma.emailVerificationToken, user);
    await prisma.user.update({
      where: { id: user.id },
      data: { normalizedEmail: `changed-${randomUUID()}@example.test` },
    });

    await assert.rejects(
      service.consumeEmailVerification(rawToken, networkIdentifier),
      /Token is invalid or no longer available/,
    );
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerifiedAt,
      null,
    );
    await cleanup(user);
  });

  it('rejects malformed, expired, and already-consumed verification tokens', async () => {
    const user = await createUser();
    const expired = await createToken(prisma.emailVerificationToken, user, {
      expiresAt: new Date(Date.now() + 100),
    });
    const consumed = await createToken(prisma.emailVerificationToken, user, {
      consumedAt: new Date(Date.now() + 1000),
    });

    await new Promise((resolve) => setTimeout(resolve, 150));
    await assert.rejects(service.consumeEmailVerification('not-a-token', networkIdentifier));
    await assert.rejects(service.consumeEmailVerification(expired.rawToken, networkIdentifier));
    await assert.rejects(service.consumeEmailVerification(consumed.rawToken, networkIdentifier));
    await cleanup(user);
  });

  it('resets a password, revokes all active sessions, and consumes outstanding reset tokens', async () => {
    const { user, organization } = await createCustomerPrincipal();
    const sessionA = await createSession(user, organization);
    const sessionB = await createSession(user, organization);
    const reset = await createToken(prisma.passwordResetToken, user);
    await createToken(prisma.passwordResetToken, user);

    const result = await service.consumePasswordReset(
      reset.rawToken,
      'a-strong-password',
      networkIdentifier,
    );

    const updatedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const sessions = await prisma.browserSession.findMany({ where: { userId: user.id } });
    assert.match(updatedUser.passwordHash, /^\$argon2id\$/);
    const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
      where: { eventType: 'IDENTITY.PASSWORD_RESET_COMPLETED', targetId: reset.token.id },
    });
    assert.equal(auditEvent.actorUserId, user.id);
    assert.equal(auditEvent.outcome, 'SUCCEEDED');
    assert.equal(auditEvent.metadata.sessionRevokedCount, 2);
    assert.equal(result.revokedSessionCount, 2);
    assert.deepEqual(
      sessions
        .map(({ id, revocationReason }) => ({ id, revocationReason }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      [
        { id: sessionA.id, revocationReason: 'CREDENTIAL_RESET' },
        { id: sessionB.id, revocationReason: 'CREDENTIAL_RESET' },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    assert.equal(
      await prisma.passwordResetToken.count({
        where: { userId: user.id, consumedAt: null },
      }),
      0,
    );
    await cleanup(user, organization);
  });

  it('rejects a reset token after the account email changes', async () => {
    const user = await createUser();
    const { rawToken } = await createToken(prisma.passwordResetToken, user);
    await prisma.user.update({
      where: { id: user.id },
      data: { normalizedEmail: `changed-${randomUUID()}@example.test` },
    });

    await assert.rejects(
      service.consumePasswordReset(rawToken, 'a-strong-password', networkIdentifier),
      /Token is invalid or no longer available/,
    );
    await cleanup(user);
  });

  it('rejects expired reset tokens and passwords outside the byte policy', async () => {
    const user = await createUser();
    const expired = await createToken(prisma.passwordResetToken, user, {
      expiresAt: new Date(Date.now() + 100),
    });

    await new Promise((resolve) => setTimeout(resolve, 150));
    await assert.rejects(
      service.consumePasswordReset(expired.rawToken, 'a-strong-password', networkIdentifier),
      /Token is invalid or no longer available/,
    );
    await assert.rejects(
      service.consumePasswordReset(expired.rawToken, 'short', networkIdentifier),
      /Token is invalid or no longer available/,
    );
    await cleanup(user);
  });

  it('serializes concurrent reset attempts so only one token consumption succeeds', async () => {
    const user = await createUser();
    const { rawToken } = await createToken(prisma.passwordResetToken, user);

    const outcomes = await Promise.allSettled([
      service.consumePasswordReset(rawToken, 'first-strong-password', networkIdentifier),
      service.consumePasswordReset(rawToken, 'second-strong-password', networkIdentifier),
    ]);

    assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
    assert.equal(
      await prisma.passwordResetToken.count({
        where: { userId: user.id, consumedAt: null },
      }),
      0,
    );
    await cleanup(user);
  });

  it('throttles repeated password-reset consumption attempts before hashing', async () => {
    const user = await createUser();
    const { rawToken } = await createToken(prisma.passwordResetToken, user);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await assert.rejects(
        service.consumePasswordReset(rawToken, 'short', networkIdentifier),
        /Token is invalid or no longer available/,
      );
    }

    await assert.rejects(
      service.consumePasswordReset(rawToken, 'short', networkIdentifier),
      (error) => error.getStatus() === 429,
    );
    assert.equal(
      (
        await prisma.passwordResetToken.findFirstOrThrow({
          where: { userId: user.id },
        })
      ).consumedAt,
      null,
    );
    await cleanup(user);
  });

  it('fails closed when the password hasher does not return an Argon2id encoding', async () => {
    const user = await createUser();
    const { rawToken } = await createToken(prisma.passwordResetToken, user);
    const invalidHasher = { hash: async () => 'plaintext-or-weak-hash' };
    const invalidService = new IdentityTokenConsumptionService(
      prisma,
      invalidHasher,
      rateLimit,
      audit,
    );

    await assert.rejects(
      invalidService.consumePasswordReset(rawToken, 'a-strong-password', networkIdentifier),
      /must return a valid Argon2id encoded hash/,
    );
    assert.equal(
      (
        await prisma.passwordResetToken.findFirstOrThrow({
          where: { userId: user.id },
        })
      ).consumedAt,
      null,
    );
    await cleanup(user);
  });
});
