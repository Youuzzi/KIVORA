const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  EmailPayloadEncryptionService,
  EnvironmentEmailEncryptionKeyProvider,
} = require('../dist/modules/email/encryption/email-encryption.js');
const { EmailOutboxService } = require('../dist/modules/email/email-outbox.service.js');
const { AuthRateLimitService } = require('../dist/modules/identity/auth-rate-limit.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');
const {
  IdentityTokenIssuanceService,
} = require('../dist/modules/identity/identity-token-issuance.service.js');

const databaseUrl = process.env.DATABASE_URL;
const encryptionKey = Buffer.alloc(32, 23).toString('base64');
const webBaseUrl = 'https://app.example.test';

describe('Stage 2 identity token issuance', { skip: !databaseUrl }, () => {
  const prisma = new PrismaClient();
  const encryption = new EmailPayloadEncryptionService(
    EnvironmentEmailEncryptionKeyProvider.fromEnvironment({
      EMAIL_OUTBOX_ACTIVE_KEY_VERSION: 'test-v1',
      EMAIL_OUTBOX_ENCRYPTION_KEYS: JSON.stringify({ 'test-v1': encryptionKey }),
    }),
  );
  const outbox = new EmailOutboxService(encryption);
  const rateLimit = new AuthRateLimitService(prisma, {
    getKeys: () => [{ version: 'issuance-test-v1', secret: Buffer.alloc(32, 41) }],
  });
  const networkIdentifier = '203.0.113.0/24';
  const audit = new SecurityAuditService();
  const service = new IdentityTokenIssuanceService(prisma, outbox, rateLimit, audit, webBaseUrl);
  const createdUserIds = [];
  const createdEmails = [];

  before(async () => prisma.$connect());
  after(async () => {
    await prisma.authRateLimitBucket.deleteMany({ where: { keyVersion: 'issuance-test-v1' } });
    await prisma.emailOutboxMessage.deleteMany({
      where: { recipientEmail: { in: createdEmails } },
    });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
  });

  async function createUser(overrides = {}) {
    const normalizedEmail = `identity-${createdUserIds.length}-${Date.now()}@example.test`;
    const user = await prisma.user.create({
      data: {
        normalizedEmail,
        passwordHash: 'argon2id-test-fixture',
        ...overrides,
      },
    });
    createdUserIds.push(user.id);
    createdEmails.push(normalizedEmail);
    return user;
  }

  async function decryptMessage(message) {
    return encryption.decrypt(
      {
        ciphertext: message.payloadCiphertext,
        encryptionKeyVersion: message.encryptionKeyVersion,
      },
      {
        messageId: message.id,
        recipientEmail: message.recipientEmail,
        templateKey: message.templateKey,
      },
    );
  }

  it('issues a 256-bit email verification token and encrypted outbox row atomically', async () => {
    const user = await createUser();
    await service.issueEmailVerification(user.id, networkIdentifier);

    const token = await prisma.emailVerificationToken.findFirstOrThrow({
      where: { userId: user.id },
    });
    const message = await prisma.emailOutboxMessage.findFirstOrThrow({
      where: {
        recipientEmail: user.normalizedEmail,
        templateKey: 'identity.email-verification',
      },
    });
    const payload = await decryptMessage(message);
    const actionUrl = new URL(payload.verificationUrl);
    const rawToken = actionUrl.searchParams.get('token');

    assert.equal(token.normalizedEmail, user.normalizedEmail);
    const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
      where: { eventType: 'IDENTITY.EMAIL_VERIFICATION_TOKEN_ISSUED', targetId: token.id },
    });
    assert.equal(auditEvent.actorDomain, 'CUSTOMER');
    assert.equal(auditEvent.actorUserId, user.id);
    assert.equal(auditEvent.outcome, 'SUCCEEDED');
    assert.equal(token.tokenDigest, createHash('sha256').update(rawToken).digest('hex'));
    assert.equal(Buffer.from(rawToken, 'base64url').length, 32);
    assert.equal(actionUrl.origin, 'https://app.example.test');
    assert.equal(actionUrl.pathname, '/verify-email');
    assert.equal(message.status, 'PENDING');
    assert.ok(token.expiresAt > token.createdAt);
    assert.equal(Buffer.from(message.payloadCiphertext).includes(Buffer.from(rawToken)), false);
  });

  it('does not issue verification tokens for verified or inactive accounts', async () => {
    const verified = await createUser({ emailVerifiedAt: new Date() });
    const suspended = await createUser({ status: 'SUSPENDED' });

    await service.issueEmailVerification(verified.id, networkIdentifier);
    await service.issueEmailVerification(suspended.id, networkIdentifier);

    assert.equal(
      await prisma.emailVerificationToken.count({
        where: { userId: { in: [verified.id, suspended.id] } },
      }),
      0,
    );
  });

  it('returns generically for unknown reset accounts without creating records', async () => {
    await assert.doesNotReject(
      service.requestPasswordReset('unknown-account@example.test', networkIdentifier),
    );
    assert.equal(
      await prisma.passwordResetToken.count({
        where: { normalizedEmail: 'unknown-account@example.test' },
      }),
      0,
    );
  });

  it('issues reset tokens only for active accounts with a password credential', async () => {
    const user = await createUser();
    const passwordless = await createUser({ passwordHash: null });

    await service.requestPasswordReset(user.normalizedEmail, networkIdentifier);
    await service.requestPasswordReset(passwordless.normalizedEmail, networkIdentifier);

    const token = await prisma.passwordResetToken.findFirstOrThrow({
      where: { userId: user.id },
    });
    const message = await prisma.emailOutboxMessage.findFirstOrThrow({
      where: {
        recipientEmail: user.normalizedEmail,
        templateKey: 'identity.password-reset',
      },
    });
    const payload = await decryptMessage(message);
    const actionUrl = new URL(payload.resetUrl);
    const rawToken = actionUrl.searchParams.get('token');

    assert.equal(token.tokenDigest, createHash('sha256').update(rawToken).digest('hex'));
    const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
      where: { eventType: 'IDENTITY.PASSWORD_RESET_TOKEN_ISSUED', targetId: token.id },
    });
    assert.equal(auditEvent.actorUserId, user.id);
    assert.equal(auditEvent.outcome, 'SUCCEEDED');
    assert.equal(Buffer.from(rawToken, 'base64url').length, 32);
    assert.equal(actionUrl.pathname, '/reset-password');
    assert.ok(token.expiresAt > token.createdAt);
    assert.equal(await prisma.passwordResetToken.count({ where: { userId: passwordless.id } }), 0);
  });

  it('silently stops repeated reset issuance at the account limit', async () => {
    const user = await createUser();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await assert.doesNotReject(
        service.requestPasswordReset(user.normalizedEmail, networkIdentifier),
      );
    }

    assert.equal(await prisma.passwordResetToken.count({ where: { userId: user.id } }), 3);
    assert.equal(
      await prisma.emailOutboxMessage.count({
        where: {
          recipientEmail: user.normalizedEmail,
          templateKey: 'identity.password-reset',
        },
      }),
      3,
    );
  });

  it('rolls back the token insert if encrypted outbox enqueue fails', async () => {
    const user = await createUser();
    const failingOutbox = {
      enqueueInTransaction: async () => {
        throw new Error('forced outbox failure');
      },
    };
    const failingService = new IdentityTokenIssuanceService(
      prisma,
      failingOutbox,
      rateLimit,
      audit,
      webBaseUrl,
    );

    await assert.rejects(
      failingService.issueEmailVerification(user.id, networkIdentifier),
      /forced outbox failure/,
    );
    assert.equal(await prisma.emailVerificationToken.count({ where: { userId: user.id } }), 0);
  });

  it('rolls back token and outbox insertion when the security audit write fails', async () => {
    const user = await createUser();
    const failingAudit = {
      record: async () => {
        throw new Error('forced audit failure');
      },
    };
    const failingService = new IdentityTokenIssuanceService(
      prisma,
      outbox,
      rateLimit,
      failingAudit,
      webBaseUrl,
    );

    await assert.rejects(
      failingService.issueEmailVerification(user.id, networkIdentifier),
      /forced audit failure/,
    );
    assert.equal(await prisma.emailVerificationToken.count({ where: { userId: user.id } }), 0);
    assert.equal(
      await prisma.emailOutboxMessage.count({
        where: {
          recipientEmail: user.normalizedEmail,
          templateKey: 'identity.email-verification',
        },
      }),
      0,
    );
  });

  it('rejects insecure public URL configuration', () => {
    assert.throws(
      () =>
        new IdentityTokenIssuanceService(
          prisma,
          outbox,
          rateLimit,
          audit,
          'http://public.example.test',
        ),
      /must be HTTPS/,
    );
    const credentialUrl = 'https://credential-user@example.test';
    assert.throws(
      () => new IdentityTokenIssuanceService(prisma, outbox, rateLimit, audit, credentialUrl),
      /must be HTTPS/,
    );
  });
});
