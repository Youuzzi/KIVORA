const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 15000 }, fn);

describe('CUSTOMER WebAuthn and step-up persistence', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();
  const organizationLifecycle = new OrganizationLifecycleService(
    prisma,
    new SecurityAuditService(),
  );

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  function digest() {
    return createHash('sha256').update(randomBytes(32)).digest('hex');
  }

  async function createCustomerContext(label = 'customer-mfa') {
    const user = await prisma.user.create({
      data: {
        normalizedEmail: label + '-' + randomUUID() + '@example.test',
        emailVerifiedAt: new Date(),
      },
    });
    const organization = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: user.id,
      slug: label + '-' + randomUUID(),
      displayName: label + ' Workspace',
    });
    const now = new Date();
    const session = await prisma.browserSession.create({
      data: {
        userId: user.id,
        principalDomain: 'CUSTOMER',
        organizationId: organization.organizationId,
        tokenDigest: digest(),
        createdAt: now,
        lastSeenAt: now,
        idleExpiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(now.getTime() + 8 * 60 * 60 * 1000),
        assuranceLevel: 'PASSWORD',
        assuranceAt: null,
      },
    });

    return {
      user,
      organizationId: organization.organizationId,
      membershipId: organization.membershipId,
      session,
    };
  }

  function credentialData(context, overrides = {}) {
    return {
      userId: context.user.id,
      credentialId: randomBytes(32).toString('base64url'),
      publicKey: Buffer.from([0xa1, 0x01, 0x26, 0x03, 0x21]),
      credentialDeviceType: 'singleDevice',
      transports: ['internal'],
      ...overrides,
    };
  }

  function challengeData(context, overrides = {}) {
    return {
      userId: context.user.id,
      organizationId: context.organizationId,
      membershipId: context.membershipId,
      browserSessionId: context.session.id,
      principalDomain: 'CUSTOMER',
      ceremony: 'AUTHENTICATION',
      purpose: 'ROLE_ASSIGN',
      actionDigest: digest(),
      challengeDigest: digest(),
      expiresAt: new Date(Date.now() + 4 * 60 * 1000),
      ...overrides,
    };
  }

  async function consumeChallenge(challenge) {
    return prisma.customerWebAuthnChallenge.update({
      where: { id: challenge.id },
      data: { consumedAt: new Date() },
    });
  }

  testCase('stores public credential material for an active customer user', async () => {
    const context = await createCustomerContext();
    const credential = await prisma.customerWebAuthnCredential.create({
      data: credentialData(context),
    });

    assert.equal(credential.userId, context.user.id);
    assert.ok(credential.publicKey instanceof Uint8Array);
    assert.equal(credential.signCount, 0n);
    assert.equal(credential.revokedAt, null);
  });

  testCase('keeps credential identity immutable and counters monotonic', async () => {
    const context = await createCustomerContext('customer-mfa-counter');
    const credential = await prisma.customerWebAuthnCredential.create({
      data: credentialData(context),
    });

    await prisma.customerWebAuthnCredential.update({
      where: { id: credential.id },
      data: { signCount: 2n, lastUsedAt: new Date() },
    });
    await assert.rejects(
      prisma.customerWebAuthnCredential.update({
        where: { id: credential.id },
        data: { signCount: 1n },
      }),
      /signature counter cannot decrease/i,
    );
    await assert.rejects(
      prisma.customerWebAuthnCredential.update({
        where: { id: credential.id },
        data: { publicKey: Buffer.from([0x01, 0x02]) },
      }),
      /identity and public-key claims are immutable/i,
    );

    await prisma.customerWebAuthnCredential.update({
      where: { id: credential.id },
      data: { revokedAt: new Date() },
    });
    await assert.rejects(
      prisma.customerWebAuthnCredential.update({
        where: { id: credential.id },
        data: { signCount: 3n },
      }),
      /revoked customer WebAuthn credential cannot be used or modified/i,
    );
    await assert.rejects(
      prisma.customerWebAuthnCredential.delete({ where: { id: credential.id } }),
      /append-only/i,
    );
  });

  testCase('binds challenges to the exact active CUSTOMER session and membership', async () => {
    const context = await createCustomerContext('customer-mfa-binding');
    const challenge = await prisma.customerWebAuthnChallenge.create({
      data: challengeData(context),
    });

    assert.equal(challenge.principalDomain, 'CUSTOMER');
    assert.equal(challenge.userId, context.user.id);
    assert.equal(challenge.organizationId, context.organizationId);
    assert.equal(challenge.membershipId, context.membershipId);
    assert.equal(challenge.browserSessionId, context.session.id);
    assert.equal(challenge.consumedAt, null);
  });

  testCase('rejects a challenge that mixes a user, tenant, membership, and session', async () => {
    const first = await createCustomerContext('customer-mfa-first');
    const second = await createCustomerContext('customer-mfa-second');

    await assert.rejects(
      prisma.customerWebAuthnChallenge.create({
        data: challengeData(first, {
          organizationId: second.organizationId,
          membershipId: second.membershipId,
        }),
      }),
      /exact active customer session and membership/i,
    );
  });

  testCase('requires purpose-bound action digests for authentication challenges', async () => {
    const context = await createCustomerContext('customer-mfa-purpose');

    await assert.rejects(
      prisma.customerWebAuthnChallenge.create({
        data: challengeData(context, { purpose: null, actionDigest: null }),
      }),
    );
    await assert.rejects(
      prisma.customerWebAuthnChallenge.create({
        data: challengeData(context, { actionDigest: null }),
      }),
    );
    await assert.rejects(
      prisma.customerWebAuthnChallenge.create({
        data: challengeData(context, {
          ceremony: 'REGISTRATION',
          purpose: 'ROLE_ASSIGN',
          actionDigest: digest(),
        }),
      }),
    );
  });

  testCase('limits customer WebAuthn challenges to five minutes', async () => {
    const context = await createCustomerContext('customer-mfa-expiry');

    await assert.rejects(
      prisma.customerWebAuthnChallenge.create({
        data: challengeData(context, {
          expiresAt: new Date(Date.now() + 6 * 60 * 1000),
        }),
      }),
      /expire within five minutes/i,
    );
  });

  testCase('consumes a challenge once and rejects mutation or deletion afterward', async () => {
    const context = await createCustomerContext('customer-mfa-consume');
    const challenge = await prisma.customerWebAuthnChallenge.create({
      data: challengeData(context),
    });

    await consumeChallenge(challenge);
    await assert.rejects(
      consumeChallenge(challenge),
      /challenge may only be consumed once while valid/i,
    );
    await assert.rejects(
      prisma.customerWebAuthnChallenge.update({
        where: { id: challenge.id },
        data: { purpose: 'MEMBER_REMOVE' },
      }),
      /challenge claims are immutable/i,
    );
    await assert.rejects(
      prisma.customerWebAuthnChallenge.delete({ where: { id: challenge.id } }),
      /append-only/i,
    );
  });

  testCase('serializes concurrent challenge consumption so exactly one succeeds', async () => {
    const context = await createCustomerContext('customer-mfa-concurrent');
    const challenge = await prisma.customerWebAuthnChallenge.create({
      data: challengeData(context),
    });
    const consume = () =>
      prisma.$transaction((tx) =>
        tx.customerWebAuthnChallenge.update({
          where: { id: challenge.id },
          data: { consumedAt: new Date() },
        }),
      );

    const outcomes = await Promise.allSettled([consume(), consume()]);
    assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
  });

  testCase('cannot consume a challenge after its customer session is revoked', async () => {
    const context = await createCustomerContext('customer-mfa-revoked');
    const challenge = await prisma.customerWebAuthnChallenge.create({
      data: challengeData(context),
    });
    await prisma.browserSession.update({
      where: { id: context.session.id },
      data: { revokedAt: new Date(), revocationReason: 'SECURITY' },
    });

    await assert.rejects(
      consumeChallenge(challenge),
      /exact active customer session and membership/i,
    );
  });

  testCase('creates purpose-bound evidence only from its exact consumed challenge', async () => {
    const context = await createCustomerContext('customer-mfa-evidence');
    const challenge = await prisma.customerWebAuthnChallenge.create({
      data: challengeData(context, {
        purpose: 'MEMBER_SUSPEND',
        actionDigest: digest(),
      }),
    });
    await consumeChallenge(challenge);
    const verifiedAt = new Date();
    const evidence = await prisma.customerMfaStepUpEvidence.create({
      data: {
        userId: context.user.id,
        organizationId: context.organizationId,
        membershipId: context.membershipId,
        browserSessionId: context.session.id,
        challengeId: challenge.id,
        purpose: challenge.purpose,
        actionDigest: challenge.actionDigest,
        tokenDigest: digest(),
        verifiedAt,
        expiresAt: new Date(verifiedAt.getTime() + 90 * 1000),
      },
    });

    assert.equal(evidence.purpose, 'MEMBER_SUSPEND');
    assert.equal(evidence.actionDigest, challenge.actionDigest);
    assert.equal(evidence.consumedAt, null);
  });

  testCase('rejects evidence with a different purpose, action digest, or excessive lifetime', async () => {
    const context = await createCustomerContext('customer-mfa-evidence-binding');
    const challenge = await prisma.customerWebAuthnChallenge.create({
      data: challengeData(context, {
        purpose: 'ROLE_ASSIGN',
        actionDigest: digest(),
      }),
    });
    await consumeChallenge(challenge);
    const verifiedAt = new Date();

    await assert.rejects(
      prisma.customerMfaStepUpEvidence.create({
        data: {
          userId: context.user.id,
          organizationId: context.organizationId,
          membershipId: context.membershipId,
          browserSessionId: context.session.id,
          challengeId: challenge.id,
          purpose: 'MEMBER_REMOVE',
          actionDigest: challenge.actionDigest,
          tokenDigest: digest(),
          verifiedAt,
          expiresAt: new Date(verifiedAt.getTime() + 60 * 1000),
        },
      }),
      /exact consumed WebAuthn authentication challenge/i,
    );
    await assert.rejects(
      prisma.customerMfaStepUpEvidence.create({
        data: {
          userId: context.user.id,
          organizationId: context.organizationId,
          membershipId: context.membershipId,
          browserSessionId: context.session.id,
          challengeId: challenge.id,
          purpose: challenge.purpose,
          actionDigest: challenge.actionDigest,
          tokenDigest: digest(),
          verifiedAt,
          expiresAt: new Date(verifiedAt.getTime() + 3 * 60 * 1000),
        },
      }),
      /short-lived/i,
    );
  });

  testCase('consumes step-up evidence once and preserves it as immutable history', async () => {
    const context = await createCustomerContext('customer-mfa-evidence-consume');
    const challenge = await prisma.customerWebAuthnChallenge.create({
      data: challengeData(context, {
        purpose: 'CREDENTIAL_REVOKE',
        actionDigest: digest(),
      }),
    });
    await consumeChallenge(challenge);
    const verifiedAt = new Date();
    const evidence = await prisma.customerMfaStepUpEvidence.create({
      data: {
        userId: context.user.id,
        organizationId: context.organizationId,
        membershipId: context.membershipId,
        browserSessionId: context.session.id,
        challengeId: challenge.id,
        purpose: challenge.purpose,
        actionDigest: challenge.actionDigest,
        tokenDigest: digest(),
        verifiedAt,
        expiresAt: new Date(verifiedAt.getTime() + 90 * 1000),
      },
    });

    await prisma.customerMfaStepUpEvidence.update({
      where: { id: evidence.id },
      data: { consumedAt: new Date() },
    });
    await assert.rejects(
      prisma.customerMfaStepUpEvidence.update({
        where: { id: evidence.id },
        data: { consumedAt: new Date() },
      }),
      /evidence may only be consumed once while valid/i,
    );
    await assert.rejects(
      prisma.customerMfaStepUpEvidence.delete({ where: { id: evidence.id } }),
      /append-only/i,
    );
  });
});
