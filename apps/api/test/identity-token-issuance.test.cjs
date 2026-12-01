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
