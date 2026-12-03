const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 15000 }, fn);

describe(
  'Platform bootstrap persistence invariants',
  { skip: !databaseUrl, timeout: 120000 },
  () => {
    const prisma = new PrismaClient();

    before(async () => {
      await prisma.$connect();
    });

    after(async () => {
      await prisma.$disconnect();
    });

    async function createCandidate(label, overrides = {}) {
      const user = await prisma.user.create({
        data: {
          normalizedEmail: `${label}-${randomUUID()}@example.test`,
          emailVerifiedAt: new Date(),
          ...overrides.user,
        },
      });
      const staff = await prisma.platformStaffIdentity.create({
        data: {
          userId: user.id,
          status: 'ACTIVE',
          activatedAt: new Date(),
          ...overrides.staff,
        },
      });
      return { user, staff };
    }

    function challengeInput(candidate, overrides = {}) {
      return {
        attemptId: randomUUID(),
        candidateUserId: candidate.user.id,
        staffIdentityId: candidate.staff.id,
        challengeDigest: createHash('sha256').update(randomBytes(32)).digest('hex'),
        expiresAt: new Date(Date.now() + 2 * 60 * 1000),
        ...overrides,
      };
    }

    testCase('migration provisions exactly the uninitialized singleton state', async () => {
      const state = await prisma.platformBootstrapState.findUniqueOrThrow({
        where: { singletonKey: 1 },
      });

      assert.equal(state.status, 'UNINITIALIZED');
      assert.equal(state.completedAt, null);
      assert.equal(state.ownerStaffIdentityId, null);

      await assert.rejects(
        prisma.platformBootstrapState.create({
          data: { singletonKey: 2, status: 'UNINITIALIZED' },
        }),
        /platform_bootstrap_state_singleton_check/,
      );
    });

    testCase('refuses completion without the full candidate-bound bootstrap ceremony', async () => {
      const candidate = await createCandidate('bootstrap-incomplete');

      await assert.rejects(
        prisma.platformBootstrapState.update({
          where: { singletonKey: 1 },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            ownerStaffIdentityId: candidate.staff.id,
          },
        }),
        /fresh consumed candidate-bound WebAuthn challenge/i,
      );

      const state = await prisma.platformBootstrapState.findUniqueOrThrow({
        where: { singletonKey: 1 },
      });
      assert.equal(state.status, 'UNINITIALIZED');
      assert.equal(state.ownerStaffIdentityId, null);
    });

    testCase(
      'stores only a digest bound to a verified candidate and matching active staff identity',
      async () => {
        const candidate = await createCandidate('bootstrap-valid');
        const input = challengeInput(candidate);
        const challenge = await prisma.platformBootstrapChallenge.create({ data: input });

        assert.equal(challenge.candidateUserId, candidate.user.id);
        assert.equal(challenge.staffIdentityId, candidate.staff.id);
        assert.equal(challenge.challengeDigest, input.challengeDigest);
        assert.match(challenge.challengeDigest, /^[0-9a-f]{64}$/);
        assert.equal(challenge.consumedAt, null);
      },
    );

    testCase('rejects bootstrap challenges for an unverified candidate', async () => {
      const candidate = await createCandidate('bootstrap-unverified', {
        user: { emailVerifiedAt: null },
      });

      await assert.rejects(
        prisma.platformBootstrapChallenge.create({ data: challengeInput(candidate) }),
        /active verified candidate and active matching staff identity/i,
      );
    });

    testCase('rejects bootstrap challenges bound to another users staff identity', async () => {
      const candidate = await createCandidate('bootstrap-candidate');
      const other = await createCandidate('bootstrap-other');

      await assert.rejects(
        prisma.platformBootstrapChallenge.create({
          data: challengeInput(candidate, { staffIdentityId: other.staff.id }),
        }),
        /active verified candidate and active matching staff identity/i,
      );
    });

    testCase('rejects challenge expiry beyond the five-minute ceremony window', async () => {
      const candidate = await createCandidate('bootstrap-long-expiry');

      await assert.rejects(
        prisma.platformBootstrapChallenge.create({
          data: challengeInput(candidate, { expiresAt: new Date(Date.now() + 6 * 60 * 1000) }),
        }),
        /expire within five minutes/i,
      );
    });

    testCase('consumes a valid challenge once and prevents deletion of its history', async () => {
      const candidate = await createCandidate('bootstrap-consume');
      const challenge = await prisma.platformBootstrapChallenge.create({
        data: challengeInput(candidate),
      });

      await prisma.platformBootstrapChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      });

      await assert.rejects(
        prisma.platformBootstrapChallenge.update({
          where: { id: challenge.id },
          data: { consumedAt: new Date() },
        }),
        /may only be consumed once while valid/i,
      );

      await assert.rejects(
        prisma.platformBootstrapChallenge.delete({ where: { id: challenge.id } }),
        /append-only/i,
      );
    });

    testCase('keeps challenge claims immutable after issuance', async () => {
      const candidate = await createCandidate('bootstrap-immutable');
      const challenge = await prisma.platformBootstrapChallenge.create({
        data: challengeInput(candidate),
      });

      await assert.rejects(
        prisma.platformBootstrapChallenge.update({
          where: { id: challenge.id },
          data: { candidateUserId: randomUUID() },
        }),
        /claims are immutable/i,
      );
    });
  },
);
