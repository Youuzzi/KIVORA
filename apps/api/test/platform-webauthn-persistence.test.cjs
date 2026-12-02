const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;
const test = (name, fn) => it(name, { timeout: 15000 }, fn);

describe('Platform WebAuthn persistence', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createPrincipal(label = 'webauthn') {
    const user = await prisma.user.create({
      data: { normalizedEmail: label + '-' + randomUUID() + '@example.test' },
    });
    const staff = await prisma.platformStaffIdentity.create({
      data: { userId: user.id, status: 'ACTIVE', activatedAt: new Date() },
    });
    const actorUser = await prisma.user.create({
      data: { normalizedEmail: label + '-governor-' + randomUUID() + '@example.test' },
    });
    const actorStaff = await prisma.platformStaffIdentity.create({
      data: { userId: actorUser.id, status: 'ACTIVE', activatedAt: new Date() },
    });
    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: actorStaff.id,
        role: 'PLATFORM_OWNER',
        assignedByStaffIdentityId: staff.id,
        assignmentReason: 'WebAuthn persistence test governance fixture',
      },
    });
    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: staff.id,
        role: 'PLATFORM_SECURITY_ADMIN',
        assignedByStaffIdentityId: actorStaff.id,
        assignmentReason: 'WebAuthn persistence test principal fixture',
      },
    });
    const now = Date.now();
    const session = await prisma.browserSession.create({
      data: {
        userId: user.id,
        principalDomain: 'PLATFORM',
        platformStaffIdentityId: staff.id,
        tokenDigest: createHash('sha256').update(randomBytes(32)).digest('hex'),
        idleExpiresAt: new Date(now + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(now + 8 * 60 * 60 * 1000),
        assuranceLevel: 'MFA_WEBAUTHN',
        assuranceAt: new Date(now - 1000),
      },
    });
    return { user, staff, actorUser, actorStaff, session };
  }

  async function cleanup(principals) {
    const staffIds = principals.flatMap(({ staff, actorStaff }) => [staff.id, actorStaff.id]);
    await prisma.platformWebAuthnChallenge.deleteMany({
      where: { staffIdentityId: { in: staffIds } },
    });
    await prisma.platformWebAuthnCredential.deleteMany({
      where: { staffIdentityId: { in: staffIds } },
    });
    await prisma.browserSession.deleteMany({
      where: { platformStaffIdentityId: { in: staffIds } },
    });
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
      where: { id: { in: principals.flatMap(({ user, actorUser }) => [user.id, actorUser.id]) } },
    });
  }

  function credentialData(staffIdentityId, overrides = {}) {
    return {
      staffIdentityId,
      credentialId: randomBytes(32).toString('base64url'),
      publicKey: Buffer.from([0xa1, 0x01, 0x26, 0x03, 0x21]),
      credentialDeviceType: 'singleDevice',
      transports: ['internal'],
      ...overrides,
    };
  }

  function challengeData(principal, overrides = {}) {
    const now = Date.now();
    return {
      staffIdentityId: principal.staff.id,
      browserSessionId: principal.session.id,
      ceremony: 'AUTHENTICATION',
      purpose: 'SUPPORT_GRANT_REQUEST',
      actionDigest: createHash('sha256').update(randomBytes(32)).digest('hex'),
      challengeDigest: createHash('sha256').update(randomBytes(32)).digest('hex'),
      expiresAt: new Date(now + 4 * 60 * 1000),
      ...overrides,
    };
  }

  test('stores public credential material for an active platform staff identity', async () => {
    const principal = await createPrincipal();
    const credential = await prisma.platformWebAuthnCredential.create({
      data: credentialData(principal.staff.id),
    });

    assert.equal(credential.staffIdentityId, principal.staff.id);
    assert.ok(credential.publicKey instanceof Uint8Array);
    assert.equal(credential.signCount, 0n);
    assert.equal(credential.revokedAt, null);
    await cleanup([principal]);
  });

  test('rejects duplicate credential identifiers globally', async () => {
    const first = await createPrincipal('webauthn-first');
    const second = await createPrincipal('webauthn-second');
    const credential = credentialData(first.staff.id);
    await prisma.platformWebAuthnCredential.create({ data: credential });

    await assert.rejects(
      prisma.platformWebAuthnCredential.create({
        data: credentialData(second.staff.id, { credentialId: credential.credentialId }),
      }),
    );
    await cleanup([first, second]);
  });

  test('rejects credential registration for inactive staff', async () => {
    const principal = await createPrincipal();
    await prisma.platformStaffIdentity.update({
      where: { id: principal.staff.id },
      data: { status: 'SUSPENDED' },
    });

    await assert.rejects(
      prisma.platformWebAuthnCredential.create({
        data: credentialData(principal.staff.id),
      }),
      /active platform staff identity and user/i,
    );
    await cleanup([principal]);
  });

  test('keeps credential identity and public key immutable and counters monotonic', async () => {
    const principal = await createPrincipal();
    const credential = await prisma.platformWebAuthnCredential.create({
      data: credentialData(principal.staff.id),
    });

    await prisma.platformWebAuthnCredential.update({
      where: { id: credential.id },
      data: { signCount: 2n, lastUsedAt: new Date() },
    });
    await assert.rejects(
      prisma.platformWebAuthnCredential.update({
        where: { id: credential.id },
        data: { signCount: 1n },
      }),
      /signature counter cannot decrease/i,
    );
    await assert.rejects(
      prisma.platformWebAuthnCredential.update({
        where: { id: credential.id },
        data: { publicKey: Buffer.from([0x01, 0x02]) },
      }),
      /identity and public-key claims are immutable/i,
    );
    await cleanup([principal]);
  });

  test('makes credential revocation terminal', async () => {
    const principal = await createPrincipal();
    const credential = await prisma.platformWebAuthnCredential.create({
      data: credentialData(principal.staff.id),
    });
    await prisma.platformWebAuthnCredential.update({
      where: { id: credential.id },
      data: { revokedAt: new Date() },
    });

    await assert.rejects(
      prisma.platformWebAuthnCredential.update({
        where: { id: credential.id },
        data: { revokedAt: null },
      }),
      /revocation is terminal/i,
    );
    await assert.rejects(
      prisma.platformWebAuthnCredential.update({
        where: { id: credential.id },
        data: { signCount: 1n },
      }),
      /revoked WebAuthn credential cannot be used or modified/i,
    );
    await cleanup([principal]);
  });

  test('binds a short-lived challenge to the exact active platform session', async () => {
    const principal = await createPrincipal();
    const challenge = await prisma.platformWebAuthnChallenge.create({
      data: challengeData(principal),
    });

    assert.equal(challenge.staffIdentityId, principal.staff.id);
    assert.equal(challenge.browserSessionId, principal.session.id);
    assert.equal(challenge.principalDomain, 'PLATFORM');
    assert.equal(challenge.consumedAt, null);
    await cleanup([principal]);
  });

  test('rejects challenges with an expiry beyond five minutes', async () => {
    const principal = await createPrincipal();
    await assert.rejects(
      prisma.platformWebAuthnChallenge.create({
        data: challengeData(principal, {
          expiresAt: new Date(Date.now() + 6 * 60 * 1000),
        }),
      }),
      /expire within five minutes/i,
    );
    await cleanup([principal]);
  });

  test('rejects consumption after the challenge has expired', async () => {
    const principal = await createPrincipal();
    const challenge = await prisma.platformWebAuthnChallenge.create({
      data: challengeData(principal, {
        expiresAt: new Date(Date.now() + 1500),
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 1700));

    await assert.rejects(
      prisma.platformWebAuthnChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      }),
    );
    await cleanup([principal]);
  });

  test('rejects a challenge whose staff identity differs from its session', async () => {
    const first = await createPrincipal('webauthn-session-owner');
    const second = await createPrincipal('webauthn-other-staff');

    await assert.rejects(
      prisma.platformWebAuthnChallenge.create({
        data: challengeData(first, { staffIdentityId: second.staff.id }),
      }),
      /matching active platform staff session/i,
    );
    await cleanup([first, second]);
  });

  test('challenge claims are immutable and consumption is terminal', async () => {
    const principal = await createPrincipal();
    const challenge = await prisma.platformWebAuthnChallenge.create({
      data: challengeData(principal),
    });

    await assert.rejects(
      prisma.platformWebAuthnChallenge.update({
        where: { id: challenge.id },
        data: { ceremony: 'REGISTRATION' },
      }),
      /challenge claims are immutable/i,
    );

    await prisma.platformWebAuthnChallenge.update({
      where: { id: challenge.id },
      data: { consumedAt: new Date() },
    });
    await assert.rejects(
      prisma.platformWebAuthnChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      }),
      /consumption is terminal/i,
    );
    await cleanup([principal]);
  });

  test('serializes concurrent challenge consumption so exactly one succeeds', async () => {
    const principal = await createPrincipal();
    const challenge = await prisma.platformWebAuthnChallenge.create({
      data: challengeData(principal),
    });
    const consume = () =>
      prisma.$transaction((tx) =>
        tx.platformWebAuthnChallenge.update({
          where: { id: challenge.id },
          data: { consumedAt: new Date() },
        }),
      );

    const outcomes = await Promise.allSettled([consume(), consume()]);
    assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
    await cleanup([principal]);
  });

  test('cannot consume a challenge after its session has been revoked', async () => {
    const principal = await createPrincipal();
    const challenge = await prisma.platformWebAuthnChallenge.create({
      data: challengeData(principal),
    });
    await prisma.browserSession.update({
      where: { id: principal.session.id },
      data: { revokedAt: new Date(), revocationReason: 'SECURITY' },
    });

    await assert.rejects(
      prisma.platformWebAuthnChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      }),
      /inactive or revoked principal/i,
    );
    await cleanup([principal]);
  });
});
