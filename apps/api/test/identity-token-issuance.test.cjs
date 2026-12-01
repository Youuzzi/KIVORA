const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { AuthRateLimitService } = require('../dist/modules/identity/auth-rate-limit.service.js');
const {
  EnvironmentAuthRateLimitKeyProvider,
} = require('../dist/modules/identity/auth-rate-limit-key-provider.js');

const databaseUrl = process.env.DATABASE_URL;
const networkIdentifier = '203.0.113.0/24';

describe('Authentication rate limit key configuration', () => {
  it('requires a versioned 32-byte HMAC key ring', () => {
    const secret = Buffer.alloc(32, 17).toString('base64');
    const provider = EnvironmentAuthRateLimitKeyProvider.fromEnvironment({
      KIVORA_AUTH_RATE_LIMIT_ACTIVE_KEY_VERSION: 'v1',
      KIVORA_AUTH_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ v1: secret }),
    });

    assert.equal(provider.getKeys().length, 1);
    assert.equal(provider.getKeys()[0].version, 'v1');
    assert.equal(provider.getKeys()[0].secret.length, 32);
    assert.throws(
      () => EnvironmentAuthRateLimitKeyProvider.fromEnvironment({}),
      /key ring is not configured/,
    );
    assert.throws(
      () =>
        EnvironmentAuthRateLimitKeyProvider.fromEnvironment({
          KIVORA_AUTH_RATE_LIMIT_ACTIVE_KEY_VERSION: 'v1',
          KIVORA_AUTH_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ v1: 'too-short' }),
        }),
      /canonical base64/,
    );
    assert.throws(
      () =>
        EnvironmentAuthRateLimitKeyProvider.fromEnvironment({
          KIVORA_AUTH_RATE_LIMIT_ACTIVE_KEY_VERSION: 'v3',
          KIVORA_AUTH_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ v1: secret }),
        }),
      /must contain the active key/,
    );
  });
});

describe('Stage 2 authentication rate limiting', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();
  const firstSecret = Buffer.alloc(32, 29).toString('base64');
  const secondSecret = Buffer.alloc(32, 31).toString('base64');
  const firstProvider = EnvironmentAuthRateLimitKeyProvider.fromEnvironment({
    KIVORA_AUTH_RATE_LIMIT_ACTIVE_KEY_VERSION: 'rate-v1',
    KIVORA_AUTH_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ 'rate-v1': firstSecret }),
  });
  const service = new AuthRateLimitService(prisma, firstProvider);

  before(async () => prisma.$connect());
  after(async () => {
    await prisma.authRateLimitBucket.deleteMany({
      where: { keyVersion: { in: ['rate-v1', 'rate-v2'] } },
    });
    await prisma.$disconnect();
  });

  it('enforces the per-account reset limit without persisting raw identifiers', async () => {
    const account = `rate-${randomUUID()}@example.test`;
    const decisions = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      decisions.push(await service.consume('PASSWORD_RESET_ISSUE', account, networkIdentifier));
    }

    assert.deepEqual(
      decisions.map(({ allowed }) => allowed),
      [true, true, true, false],
    );
    assert.ok(decisions[3].retryAfterMs > 0);

    const buckets = await prisma.authRateLimitBucket.findMany({
      where: { keyVersion: 'rate-v1' },
    });
    assert.ok(buckets.length >= 2);
    assert.equal(
      buckets.every(
        ({ bucketKeyDigest }) =>
          !bucketKeyDigest.includes(account) && !bucketKeyDigest.includes(networkIdentifier),
      ),
      true,
    );
  });

  it('serializes concurrent hits and admits no more than the configured account limit', async () => {
    const account = `parallel-${randomUUID()}@example.test`;
    const decisions = await Promise.all(
      Array.from({ length: 12 }, () =>
        service.consume('PASSWORD_RESET_ISSUE', account, networkIdentifier),
      ),
    );

    assert.equal(decisions.filter(({ allowed }) => allowed).length, 3);
    assert.equal(decisions.filter(({ allowed }) => !allowed).length, 9);
  });

  it('enforces a shared network limit across distinct account identifiers', async () => {
    const decisions = [];
    for (let attempt = 0; attempt < 21; attempt += 1) {
      decisions.push(
        await service.consume(
          'EMAIL_VERIFICATION_ISSUE',
          `network-${attempt}-${randomUUID()}@example.test`,
          networkIdentifier,
        ),
      );
    }

    assert.equal(decisions.filter(({ allowed }) => allowed).length, 20);
    assert.equal(decisions[20].allowed, false);
  });

  it('continues enforcing old buckets while a new HMAC key is active', async () => {
    const account = `rotation-${randomUUID()}@example.test`;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      assert.equal(
        (await service.consume('PASSWORD_RESET_ISSUE', account, '198.51.100.0/24')).allowed,
        true,
      );
    }

    const rotatedProvider = EnvironmentAuthRateLimitKeyProvider.fromEnvironment({
      KIVORA_AUTH_RATE_LIMIT_ACTIVE_KEY_VERSION: 'rate-v2',
      KIVORA_AUTH_RATE_LIMIT_HMAC_KEYS: JSON.stringify({
        'rate-v1': firstSecret,
        'rate-v2': secondSecret,
      }),
    });
    const rotatedService = new AuthRateLimitService(prisma, rotatedProvider);
    const decision = await rotatedService.consume(
      'PASSWORD_RESET_ISSUE',
      account,
      '198.51.100.0/24',
    );

    assert.equal(decision.allowed, false);
    assert.ok((await prisma.authRateLimitBucket.count({ where: { keyVersion: 'rate-v2' } })) > 0);
  });

  it('applies network limits even when a token cannot be mapped to an account', async () => {
    const decisions = [];
    for (let attempt = 0; attempt < 31; attempt += 1) {
      decisions.push(await service.consume('PASSWORD_RESET_CONSUME', null, '198.51.100.0/24'));
    }

    assert.equal(decisions.filter(({ allowed }) => allowed).length, 30);
    assert.equal(decisions[30].allowed, false);
  });
});
const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { Argon2idPasswordHasher } = require('../dist/modules/identity/argon2id-password-hasher.js');
const { AuthRateLimitService } = require('../dist/modules/identity/auth-rate-limit.service.js');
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
  const service = new IdentityTokenConsumptionService(prisma, passwordHasher, rateLimit);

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
    assert.equal(
      await prisma.emailVerificationToken.count({
        where: { userId: user.id, consumedAt: null },
      }),
      0,
    );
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
    const invalidService = new IdentityTokenConsumptionService(prisma, invalidHasher, rateLimit);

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
  const service = new IdentityTokenIssuanceService(prisma, outbox, rateLimit, webBaseUrl);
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
      webBaseUrl,
    );

    await assert.rejects(
      failingService.issueEmailVerification(user.id, networkIdentifier),
      /forced outbox failure/,
    );
    assert.equal(await prisma.emailVerificationToken.count({ where: { userId: user.id } }), 0);
  });

  it('rejects insecure public URL configuration', () => {
    assert.throws(
      () =>
        new IdentityTokenIssuanceService(prisma, outbox, rateLimit, 'http://public.example.test'),
      /must be HTTPS/,
    );
    const credentialUrl = 'https://credential-user@example.test';
    assert.throws(
      () => new IdentityTokenIssuanceService(prisma, outbox, rateLimit, credentialUrl),
      /must be HTTPS/,
    );
  });
});
# Authentication Token Persistence

**Status:** Token persistence, issuance, atomic consumption, and the bounded production Argon2id adapter are merged in PRs #15 and #20–#22. Database-backed HMAC rate limiting is under review in PR #23. Trusted network resolution, rate-limit cleanup operations, and public HTTP routes remain pending.

## Scope

This increment adds persistence primitives for two independent, single-use workflows:

- Email verification, bound to the user's normalized email address at issuance.
- Password reset, also bound to the normalized email address at issuance.

PR #20 adds internal email-verification and password-reset issuance services. They generate 256-bit opaque bearer tokens, persist only SHA-256 digests, bind token rows to the current normalized email, and enqueue encrypted email payloads in the same Prisma transaction. No HTTP route is exposed by this change.

## Stored data and invariants

Each workflow stores a random UUID identifier, owning user, normalized email snapshot, SHA-256 token digest, expiry, optional consumption timestamp, and creation timestamp.

- Raw bearer tokens must be generated by a future application service using a cryptographically secure random source and must never be persisted or logged.
- The token digest is unique per workflow and constrained to 64 lowercase hexadecimal characters.
- Expiry must be later than creation.
- Consumption cannot predate creation.
- User/email snapshot/digest/expiry/creation claims are immutable after insert.
- A consumed token is terminal and cannot be un-consumed or have its consumption timestamp rewritten.
- Deleting the owning identity cascades deletion of its outstanding authentication tokens.
- The email snapshot allows a future service to reject a token if the account email has changed since issuance.

The database does not attempt to enforce wall-clock expiry during a row write; application validation must compare expiry against a trusted server clock in the same transaction that consumes the token. A future service must lock the token row, verify it is unconsumed and unexpired, verify the current user email still equals the snapshot, apply the requested identity mutation, and mark the token consumed atomically.

## Issuance service behavior

- Email verification issuance is limited to active, not-yet-verified users and uses a 24-hour expiry.
- Password-reset issuance is limited to active users with a local password credential and uses a 1-hour expiry.
- Unknown, inactive, passwordless, or malformed password-reset requests return without disclosing account existence; a future controller must always return the same generic public response.
- Raw tokens are 32 random bytes encoded as base64url, and only SHA-256 digests are persisted.
- The verification/reset URL and expiry are encrypted into the transactional email outbox within the same transaction as token persistence. If outbox enqueue fails, the token insert rolls back.
- The internal identity module validates the configured public application URL as HTTPS (HTTP is allowed only for loopback development). The module is not imported into the root application until the encryption key ring and public URL are configured.

## Atomic consumption service behavior (PR #21)

- Both workflows accept only canonical 32-byte base64url bearer tokens and derive the stored SHA-256 digest server-side.
- Both issuance and consumption lock the User row before creating or locking token rows. Consumption first resolves the immutable token owner, then locks the User row before locking the token row. This shared lock order serializes issuance against password reset and email verification, ensuring newly issued outstanding tokens cannot escape the consume-all operation. This consistent lock order serializes concurrent consumption attempts for one identity and avoids token-first/user-second deadlocks across multiple outstanding reset tokens.
- Email verification rechecks account status, expiry, single-use state, and the immutable normalized-email snapshot under lock. It updates `email_verified_at` and consumes all outstanding verification tokens in one transaction.
- Password reset rechecks account status, expiry, single-use state, and the email snapshot under lock. It updates the password hash, revokes every active BrowserSession with `CREDENTIAL_RESET`, and consumes all outstanding reset tokens in one transaction.
- Password hashing is an explicit `PasswordHasher` port. PR #22 supplies a production Argon2id implementation using hash-wasm 4.13.0 WebAssembly, with a 16-byte random salt, 32-byte output, Argon2 version 19, m=19,456 KiB, t=2, and p=1. These parameters meet the OWASP Password Storage Cheat Sheet minimum recommendation. The verifier rejects non-Argon2id hashes and bounds stored parameters to m=19,456–65,536 KiB, t=2–5, and p=1 before running the verifier.
- Hashing and verification share a bounded execution gate: at most two active operations and sixteen queued operations. Further work is rejected with a service-unavailable error instead of allowing unbounded memory pressure. No public endpoint is wired in this increment.
- Password input is bounded to 12–128 UTF-8 bytes before hashing. Public password policy may be strengthened in a later security review without weakening this baseline.
- No HTTP endpoints or controllers are added; these are internal application services only.

## Authentication rate limiting (PR #23)

- Issuance and consumption operations now pass through a PostgreSQL-backed fixed-window limiter. Each request updates the account and network buckets in one transaction, with bucket digests sorted before upsert to keep lock ordering deterministic under concurrency.
- Account identifiers and canonical network identifiers are HMAC-SHA-256 digested. Raw emails, user IDs, IP addresses, and network identifiers are not persisted in the rate-limit table.
- Rate-limit keys use a versioned HMAC key ring. During rotation, the active and previous keys are both read and written; retain the previous key for at least 26 hours (maximum one-hour window + one-hour block + 24-hour retention) before removing it.
- Default policies: verification and reset issuance allow 3 attempts per account/hour and 20 per network/hour; token consumption allows 5 attempts per account/15 minutes and 30 per network/15 minutes.
- Password-reset requests remain generic for unknown accounts and silently stop issuing when a limit is reached. Malformed/unknown token attempts still consume the network bucket. Consumption returns a retry response when its account or network bucket is blocked.
- Configure `KIVORA_AUTH_RATE_LIMIT_ACTIVE_KEY_VERSION` and `KIVORA_AUTH_RATE_LIMIT_HMAC_KEYS`; each key must decode to exactly 32 bytes. Generate secrets with `openssl rand -base64 32`.
- The network identifier must be a canonical address/network value supplied by a trusted proxy-aware adapter. Never trust arbitrary `X-Forwarded-For` input.
- Expired rows carry an indexed `expires_at`, but a scheduled cleanup worker is not part of this increment. Do not expose public routes until trusted network resolution and bounded cleanup are implemented.

## Security requirements for the application layer

- Use high-entropy opaque bearer values (at least 256 bits from a CSPRNG); only their digest is stored.
- Return generic responses for account recovery and verification request flows to limit account enumeration.
- Rate-limit issuance and consumption by account and network. PR #23 implements the PostgreSQL/HMAC foundation and wires it into internal issuance/consumption services; trusted network resolution and scheduled bucket cleanup remain required before public exposure.
- Never log raw tokens, digests, password values, or reset URLs.
- Password changes must use Argon2id with reviewed parameters; PR #21 introduced the hasher port and PR #22 supplies the bounded Argon2id implementation. Password-reset consumption remains internal until rate limiting and abuse controls are implemented.
- Password reset must revoke all affected browser sessions in the same transaction or a tightly coupled security workflow, using the CREDENTIAL_RESET revocation reason.
- Email verification must set users.email_verified_at only after successful atomic token consumption.
- Email delivery must be asynchronous and retry-safe; do not couple a database transaction to a remote SMTP call.
- Do not expose routes until authentication, rate limiting, abuse controls, and fail-closed authorization are implemented.

## Verification

The PostgreSQL integration suite covers digest uniqueness and format, canonical email snapshots, expiry and consumption constraints, immutable claims, terminal consumption, separation of workflows, and cascade cleanup. Argon2id tests verify encoded version/cost parameters, random salt uniqueness, correct password verification, incorrect-password rejection, malformed-hash rejection, and bounded verification parameters. CI migration deployment and tests are the verification gate; a green schema validation alone is insufficient.

## References

- OWASP Password Storage Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- hash-wasm API and Argon2id implementation: https://www.npmjs.com/package/hash-wasm
