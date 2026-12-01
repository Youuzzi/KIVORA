const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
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

  it('deletes expired buckets in a bounded cleanup batch', async () => {
    const now = Date.now();
    const bucketKeyDigest = createHash('sha256').update(randomUUID()).digest('hex');
    await prisma.authRateLimitBucket.create({
      data: {
        bucketKeyDigest,
        keyVersion: 'rate-v1',
        windowStartedAt: new Date(now - 48 * 60 * 60 * 1000),
        hitCount: 1,
        expiresAt: new Date(now - 24 * 60 * 60 * 1000),
      },
    });

    assert.equal(await service.cleanupExpiredBuckets(10), 1);
    assert.equal(
      await prisma.authRateLimitBucket.findUnique({ where: { bucketKeyDigest } }),
      null,
    );
    await assert.rejects(service.cleanupExpiredBuckets(0), /between 1 and 1000/);
    await assert.rejects(service.cleanupExpiredBuckets(1001), /between 1 and 1000/);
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
