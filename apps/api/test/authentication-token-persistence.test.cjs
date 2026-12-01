const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;

describe('Stage 2 authentication token persistence', { skip: !databaseUrl }, () => {
  const prisma = new PrismaClient();

  before(async () => prisma.$connect());
  after(async () => prisma.$disconnect());

  async function createUser() {
    return prisma.user.create({
      data: { normalizedEmail: `auth-${randomUUID()}@example.test` },
    });
  }

  function tokenData(user, suffix) {
    return {
      userId: user.id,
      normalizedEmail: user.normalizedEmail,
      tokenDigest: randomUUID().replaceAll('-', '').padEnd(64, suffix).slice(0, 64),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    };
  }

  it('stores only token digests and binds verification token to the email snapshot', async () => {
    const user = await createUser();
    const token = await prisma.emailVerificationToken.create({
      data: tokenData(user, 'a'),
    });
    assert.equal(token.normalizedEmail, user.normalizedEmail);
    assert.match(token.tokenDigest, /^[0-9a-f]{64}$/);
    assert.equal('rawToken' in token, false);
    await prisma.emailVerificationToken.delete({ where: { id: token.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('stores password reset tokens independently from verification tokens', async () => {
    const user = await createUser();
    const [verification, reset] = await prisma.$transaction([
      prisma.emailVerificationToken.create({ data: tokenData(user, 'b') }),
      prisma.passwordResetToken.create({ data: tokenData(user, 'c') }),
    ]);
    assert.notEqual(verification.id, reset.id);
    assert.notEqual(verification.tokenDigest, reset.tokenDigest);
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('enforces unique token digests within each workflow', async () => {
    const user = await createUser();
    const data = tokenData(user, 'd');
    await prisma.emailVerificationToken.create({ data });
    await assert.rejects(
      prisma.emailVerificationToken.create({ data: { ...data, id: randomUUID() } }),
      /Unique constraint failed on the fields:.*token_digest/i,
    );
    await prisma.passwordResetToken.create({ data });
    await assert.rejects(
      prisma.passwordResetToken.create({ data: { ...data, id: randomUUID() } }),
      /Unique constraint failed on the fields: \\(token_digest\\)/i,
    );
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('rejects malformed digests and non-canonical email snapshots', async () => {
    const user = await createUser();
    await assert.rejects(
      prisma.emailVerificationToken.create({
        data: { ...tokenData(user, 'e'), tokenDigest: 'plaintext-token' },
      }),
      /email_verification_tokens_digest_check/i,
    );
    await assert.rejects(
      prisma.passwordResetToken.create({
        data: { ...tokenData(user, 'f'), normalizedEmail: 'MixedCase@example.test' },
      }),
      /password_reset_tokens_email_canonical_check/i,
    );
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('requires expiry after creation and consumption not before creation', async () => {
    const user = await createUser();
    await assert.rejects(
      prisma.emailVerificationToken.create({
        data: { ...tokenData(user, '1'), expiresAt: new Date(Date.now() - 1000) },
      }),
      /email_verification_tokens_expiry_check/i,
    );
    const token = await prisma.passwordResetToken.create({ data: tokenData(user, '2') });
    await assert.rejects(
      prisma.passwordResetToken.update({
        where: { id: token.id },
        data: { consumedAt: new Date(token.createdAt.getTime() - 1000) },
      }),
      /password_reset_tokens_consumed_check/i,
    );
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('makes consumed tokens terminal and their claims immutable', async () => {
    const user = await createUser();
    const token = await prisma.passwordResetToken.create({ data: tokenData(user, '3') });
    const consumedAt = new Date();
    await prisma.passwordResetToken.update({
      where: { id: token.id },
      data: { consumedAt },
    });
    await assert.rejects(
      prisma.passwordResetToken.update({
        where: { id: token.id },
        data: { consumedAt: new Date(consumedAt.getTime() + 1000) },
      }),
      /Consumed authentication token state is terminal/i,
    );
    await assert.rejects(
      prisma.passwordResetToken.update({
        where: { id: token.id },
        data: { expiresAt: new Date(token.expiresAt.getTime() + 1000) },
      }),
      /Authentication token identity, email, digest, and expiry are immutable/i,
    );
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('cascades token cleanup with deletion of the owning identity', async () => {
    const user = await createUser();
    await prisma.emailVerificationToken.create({ data: tokenData(user, '4') });
    await prisma.passwordResetToken.create({ data: tokenData(user, '5') });
    await prisma.user.delete({ where: { id: user.id } });
    assert.equal(await prisma.emailVerificationToken.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.passwordResetToken.count({ where: { userId: user.id } }), 0);
  });
});
