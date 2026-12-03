const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;
const test = (name, fn) => it(name, { timeout: 15000 }, fn);

describe('Stage 2 platform role assignments', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createStaff(label) {
    const user = await prisma.user.create({
      data: { normalizedEmail: `${label}-${randomUUID()}@example.test` },
    });
    const staff = await prisma.platformStaffIdentity.create({
      data: { userId: user.id, status: 'ACTIVE', activatedAt: new Date() },
    });
    return { user, staff };
  }

  async function createGovernedStaff(label) {
    const target = await createStaff(`${label}-target`);
    const governor = await createStaff(`${label}-governor`);
    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: governor.staff.id,
        role: 'PLATFORM_OWNER',
        assignedByStaffIdentityId: target.staff.id,
        assignmentReason: 'Test trust-root fixture',
      },
    });
    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: target.staff.id,
        role: 'PLATFORM_SECURITY_ADMIN',
        assignedByStaffIdentityId: governor.staff.id,
        assignmentReason: 'Test platform session fixture',
      },
    });
    return { target, governor };
  }

  async function cleanupStaff(...staffRecords) {
    const staffIds = staffRecords.map(({ staff }) => staff.id);
    const userIds = staffRecords.map(({ user }) => user.id);
    await prisma.platformRoleAssignment.deleteMany({
      where: {
        OR: [
          { staffIdentityId: { in: staffIds } },
          { assignedByStaffIdentityId: { in: staffIds } },
          { revokedByStaffIdentityId: { in: staffIds } },
        ],
      },
    });
    await prisma.browserSession.deleteMany({
      where: { platformStaffIdentityId: { in: staffIds } },
    });
    await prisma.platformStaffIdentity.deleteMany({ where: { id: { in: staffIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }

  test('denies PLATFORM sessions when active staff has no active role', async () => {
    const { user, staff } = await createStaff('no-platform-role');
    const now = Date.now();

    await assert.rejects(
      prisma.browserSession.create({
        data: {
          userId: user.id,
          principalDomain: 'PLATFORM',
          organizationId: null,
          platformStaffIdentityId: staff.id,
          tokenDigest: randomUUID().replaceAll('-', '').padEnd(64, 'e').slice(0, 64),
          idleExpiresAt: new Date(now + 30 * 60 * 1000),
          absoluteExpiresAt: new Date(now + 8 * 60 * 60 * 1000),
          assuranceLevel: 'MFA_WEBAUTHN',
          assuranceAt: new Date(),
        },
      }),
      /Platform session requires an effective active platform role assignment/i,
    );

    await cleanupStaff({ user, staff });
  });

  test('enforces at most one active role per staff identity', async () => {
    const { target, governor } = await createGovernedStaff('single-role');
    await assert.rejects(
      prisma.platformRoleAssignment.create({
        data: {
          staffIdentityId: target.staff.id,
          role: 'PLATFORM_SUPPORT',
          assignedByStaffIdentityId: governor.staff.id,
          assignmentReason: 'Attempt second concurrent role',
        },
      }),
    );

    await cleanupStaff(target, governor);
  });

  test('changes a role by revoking history and creating a new row atomically', async () => {
    const { target, governor } = await createGovernedStaff('role-change');
    const current = await prisma.platformRoleAssignment.findFirstOrThrow({
      where: { staffIdentityId: target.staff.id, revokedAt: null },
    });

    const next = await prisma.$transaction(async (tx) => {
      await tx.platformRoleAssignment.update({
        where: { id: current.id },
        data: {
          revokedAt: new Date(),
          revokedByStaffIdentityId: governor.staff.id,
          revocationReason: 'Approved role transition',
        },
      });
      return tx.platformRoleAssignment.create({
        data: {
          staffIdentityId: target.staff.id,
          role: 'PLATFORM_ADMIN',
          assignedByStaffIdentityId: governor.staff.id,
          assignmentReason: 'Approved role transition',
        },
      });
    });

    assert.equal(next.role, 'PLATFORM_ADMIN');
    assert.equal(
      await prisma.platformRoleAssignment.count({
        where: { staffIdentityId: target.staff.id, revokedAt: null },
      }),
      1,
    );
    await cleanupStaff(target, governor);
  });

  test('restricts trust-root assignment to a consumed candidate-bound bootstrap challenge', async () => {
    const unchallengedUser = await prisma.user.create({
      data: {
        normalizedEmail: `bootstrap-no-challenge-${randomUUID()}@example.test`,
        emailVerifiedAt: new Date(),
      },
    });
    const unchallengedStaff = await prisma.platformStaffIdentity.create({
      data: {
        userId: unchallengedUser.id,
        status: 'ACTIVE',
        activatedAt: new Date(),
      },
    });

    await assert.rejects(
      prisma.platformRoleAssignment.create({
        data: {
          staffIdentityId: unchallengedStaff.id,
          role: 'PLATFORM_OWNER',
          assignmentSource: 'TRUST_ROOT_BOOTSTRAP',
          assignedByStaffIdentityId: null,
          assignmentReason: 'Controlled trust-root bootstrap',
        },
      }),
      /consumed candidate-bound WebAuthn challenge/i,
    );

    const rollback = new Error('Rollback successful bootstrap test fixture');
    await assert.rejects(
      prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            normalizedEmail: `bootstrap-valid-${randomUUID()}@example.test`,
            emailVerifiedAt: new Date(),
          },
        });
        const staff = await tx.platformStaffIdentity.create({
          data: {
            userId: user.id,
            status: 'ACTIVE',
            activatedAt: new Date(),
          },
        });
        const challenge = await tx.platformBootstrapChallenge.create({
          data: {
            attemptId: randomUUID(),
            candidateUserId: user.id,
            staffIdentityId: staff.id,
            challengeDigest: createHash('sha256')
              .update(randomBytes(32))
              .digest('hex'),
            expiresAt: new Date(Date.now() + 2 * 60 * 1000),
          },
        });

        await tx.platformBootstrapChallenge.update({
          where: { id: challenge.id },
          data: { consumedAt: new Date() },
        });

        const assignment = await tx.platformRoleAssignment.create({
          data: {
            staffIdentityId: staff.id,
            role: 'PLATFORM_OWNER',
            assignmentSource: 'TRUST_ROOT_BOOTSTRAP',
            assignedByStaffIdentityId: null,
            assignmentReason: 'Controlled trust-root bootstrap',
          },
        });

        assert.equal(assignment.assignmentSource, 'TRUST_ROOT_BOOTSTRAP');
        assert.equal(assignment.assignedByStaffIdentityId, null);
        throw rollback;
      }),
      (error) => error === rollback,
    );
  });

  test('allows multiple PLATFORM_OWNER identities until trust-root governance is separately decided', async () => {
    const first = await createGovernedStaff('owner-one');
    const second = await createGovernedStaff('owner-two');

    assert.equal(
      await prisma.platformRoleAssignment.count({
        where: {
          role: 'PLATFORM_OWNER',
          revokedAt: null,
          staffIdentityId: { in: [first.governor.staff.id, second.governor.staff.id] },
        },
      }),
      2,
    );

    await cleanupStaff(first.target, first.governor, second.target, second.governor);
  });

  test('rejects self-assignment and inactive assignment actors', async () => {
    const target = await createStaff('self-target');
    await assert.rejects(
      prisma.platformRoleAssignment.create({
        data: {
          staffIdentityId: target.staff.id,
          role: 'PLATFORM_ADMIN',
          assignedByStaffIdentityId: target.staff.id,
          assignmentReason: 'Self assignment must fail',
        },
      }),
    );

    const governor = await createStaff('inactive-governor');
    await prisma.platformStaffIdentity.update({
      where: { id: governor.staff.id },
      data: { status: 'SUSPENDED' },
    });
    await assert.rejects(
      prisma.platformRoleAssignment.create({
        data: {
          staffIdentityId: target.staff.id,
          role: 'PLATFORM_ADMIN',
          assignedByStaffIdentityId: governor.staff.id,
          assignmentReason: 'Inactive actor must fail',
        },
      }),
      /Platform role assignment requires active target and assigning staff identities/i,
    );

    await cleanupStaff(target, governor);
  });

  test('keeps assignment claims immutable and revocation terminal', async () => {
    const { target, governor } = await createGovernedStaff('immutable-role');
    const assignment = await prisma.platformRoleAssignment.findFirstOrThrow({
      where: { staffIdentityId: target.staff.id, revokedAt: null },
    });

    await assert.rejects(
      prisma.platformRoleAssignment.update({
        where: { id: assignment.id },
        data: { role: 'PLATFORM_ADMIN' },
      }),
      /Platform role assignment history is immutable/i,
    );

    const revokedAt = new Date();
    await prisma.platformRoleAssignment.update({
      where: { id: assignment.id },
      data: {
        revokedAt,
        revokedByStaffIdentityId: governor.staff.id,
        revocationReason: 'Security review',
      },
    });
    await assert.rejects(
      prisma.platformRoleAssignment.update({
        where: { id: assignment.id },
        data: { revocationReason: 'Rewrite history' },
      }),
      /Platform role revocation is terminal/i,
    );

    await cleanupStaff(target, governor);
  });

  test('revoking a role or suspending staff immediately revokes platform sessions', async () => {
    const { target, governor } = await createGovernedStaff('session-revocation');
    const currentRole = await prisma.platformRoleAssignment.findFirstOrThrow({
      where: { staffIdentityId: target.staff.id, revokedAt: null },
    });
    const createSession = () =>
      prisma.browserSession.create({
        data: {
          userId: target.user.id,
          principalDomain: 'PLATFORM',
          organizationId: null,
          platformStaffIdentityId: target.staff.id,
          tokenDigest: randomUUID().replaceAll('-', '').padEnd(64, 'f').slice(0, 64),
          idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
          absoluteExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
          assuranceLevel: 'MFA_WEBAUTHN',
          assuranceAt: new Date(),
        },
      });

    const firstSession = await createSession();
    await prisma.platformRoleAssignment.update({
      where: { id: currentRole.id },
      data: {
        revokedAt: new Date(),
        revokedByStaffIdentityId: governor.staff.id,
        revocationReason: 'Role removed for security review',
      },
    });
    const revokedByRole = await prisma.browserSession.findUniqueOrThrow({
      where: { id: firstSession.id },
    });
    assert.equal(revokedByRole.revocationReason, 'SECURITY');

    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: target.staff.id,
        role: 'PLATFORM_SUPPORT',
        assignedByStaffIdentityId: governor.staff.id,
        assignmentReason: 'Temporary support duty',
      },
    });
    const secondSession = await createSession();
    await prisma.platformStaffIdentity.update({
      where: { id: target.staff.id },
      data: { status: 'SUSPENDED' },
    });
    const revokedBySuspension = await prisma.browserSession.findUniqueOrThrow({
      where: { id: secondSession.id },
    });
    assert.equal(revokedBySuspension.revocationReason, 'SECURITY');

    await cleanupStaff(target, governor);
  });

  test('serializes competing active role grants for one staff identity', async () => {
    const target = await createStaff('concurrent-target');
    const governorOne = await createStaff('concurrent-governor-one');
    const governorTwo = await createStaff('concurrent-governor-two');

    const grant = (role, actor) =>
      prisma.platformRoleAssignment.create({
        data: {
          staffIdentityId: target.staff.id,
          role,
          assignedByStaffIdentityId: actor.staff.id,
          assignmentReason: 'Concurrent grant test',
        },
      });

    const outcomes = await Promise.allSettled([
      grant('PLATFORM_SUPPORT', governorOne),
      grant('PLATFORM_AUDITOR', governorTwo),
    ]);
    assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);

    await cleanupStaff(target, governorOne, governorTwo);
  });
});
