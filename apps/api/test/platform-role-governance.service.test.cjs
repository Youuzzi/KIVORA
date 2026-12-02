const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, afterEach, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  AuthorizationDecisionService,
} = require('../dist/modules/identity/authorization-decision.service.js');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');
const {
  PlatformRoleGovernanceService,
} = require('../dist/modules/identity/platform-role-governance.service.js');
const {
  SecurityAuditService,
} = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;

describe('Platform role governance service', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();
  const createdStaff = [];
  const audit = new SecurityAuditService();
  const authorization = new AuthorizationDecisionService(
    prisma,
    audit,
    new AuthorizationPolicyService(),
  );
  const service = new PlatformRoleGovernanceService(prisma, authorization, audit);

  before(async () => {
    await prisma.$connect();
  });

  afterEach(async () => {
    if (createdStaff.length === 0) {
      return;
    }
    const staffIds = createdStaff.map(({ staff }) => staff.id);
    const userIds = createdStaff.map(({ user }) => user.id);
    await prisma.securityAuditEvent.deleteMany({
      where: {
        OR: [
          { actorStaffIdentityId: { in: staffIds } },
          { targetId: { in: staffIds } },
        ],
      },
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
    await prisma.browserSession.deleteMany({
      where: { platformStaffIdentityId: { in: staffIds } },
    });
    await prisma.platformStaffIdentity.deleteMany({ where: { id: { in: staffIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    createdStaff.length = 0;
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
    const record = { user, staff };
    createdStaff.push(record);
    return record;
  }

  async function createPlatformOwner(label = 'governance-owner') {
    const bootstrapActor = await createStaff(`${label}-bootstrap`);
    const owner = await createStaff(label);
    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: owner.staff.id,
        role: 'PLATFORM_OWNER',
        assignedByStaffIdentityId: bootstrapActor.staff.id,
        assignmentReason: 'Controlled test trust-root bootstrap',
      },
    });
    return owner;
  }

  function ownerPrincipal(owner) {
    return {
      domain: 'PLATFORM',
      sessionPrincipalDomain: 'PLATFORM',
      userId: owner.user.id,
      staffIdentityId: owner.staff.id,
      role: 'PLATFORM_OWNER',
      staffStatus: 'ACTIVE',
      mfaVerified: true,
    };
  }

  it('allows only a current PLATFORM_OWNER to assign a platform role', async () => {
    const bootstrapActor = await createStaff('support-bootstrap');
    const support = await createStaff('support-actor');
    const target = await createStaff('support-target');
    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: support.staff.id,
        role: 'PLATFORM_SUPPORT',
        assignedByStaffIdentityId: bootstrapActor.staff.id,
        assignmentReason: 'Support test fixture',
      },
    });
    const supportPrincipal = {
      ...ownerPrincipal(support),
      role: 'PLATFORM_SUPPORT',
    };

    await assert.rejects(
      service.assignRole(supportPrincipal, target.staff.id, 'PLATFORM_ADMIN', 'Test denial'),
      /not authorized/i,
    );
    assert.equal(
      await prisma.platformRoleAssignment.count({
        where: { staffIdentityId: target.staff.id, revokedAt: null },
      }),
      0,
    );
  });

  it('assigns a role and records its audit event in the mutation transaction', async () => {
    const owner = await createPlatformOwner();
    const target = await createStaff('new-platform-admin');

    const result = await service.assignRole(
      ownerPrincipal(owner),
      target.staff.id,
      'PLATFORM_ADMIN',
      'Approved operational administration assignment',
    );

    const assignment = await prisma.platformRoleAssignment.findUniqueOrThrow({
      where: { id: result.assignmentId },
    });
    const event = await prisma.securityAuditEvent.findFirstOrThrow({
      where: {
        eventType: 'PLATFORM.STAFF_ROLE_ASSIGNED',
        targetId: target.staff.id,
      },
    });
    assert.equal(assignment.role, 'PLATFORM_ADMIN');
    assert.equal(assignment.assignedByStaffIdentityId, owner.staff.id);
    assert.equal(event.actorStaffIdentityId, owner.staff.id);
    assert.equal(event.actorUserId, owner.user.id);
    assert.equal(event.outcome, 'SUCCEEDED');
    assert.deepEqual(event.metadata, { newRole: 'PLATFORM_ADMIN' });
  });

  it('rejects self-assignment and duplicate active roles', async () => {
    const owner = await createPlatformOwner('self-assignment-owner');
    const target = await createStaff('duplicate-role-target');

    await assert.rejects(
      service.assignRole(
        ownerPrincipal(owner),
        owner.staff.id,
        'PLATFORM_ADMIN',
        'Attempt self-assignment',
      ),
      /own role/i,
    );

    await service.assignRole(
      ownerPrincipal(owner),
      target.staff.id,
      'PLATFORM_SUPPORT',
      'Initial support assignment',
    );
    await assert.rejects(
      service.assignRole(
        ownerPrincipal(owner),
        target.staff.id,
        'PLATFORM_AUDITOR',
        'Attempt duplicate assignment',
      ),
      /already has an active platform role/i,
    );
  });

  it('revalidates current database authority instead of trusting a stale owner principal', async () => {
    const owner = await createPlatformOwner('stale-owner');
    const target = await createStaff('stale-owner-target');
    await prisma.platformRoleAssignment.updateMany({
      where: { staffIdentityId: owner.staff.id, revokedAt: null },
      data: {
        revokedAt: new Date(),
        revokedByStaffIdentityId: owner.staff.id,
        revocationReason: 'Test authority revoked',
      },
    });

    await assert.rejects(
      service.assignRole(
        ownerPrincipal(owner),
        target.staff.id,
        'PLATFORM_ADMIN',
        'Stale principal must not grant roles',
      ),
      /active PLATFORM_OWNER/i,
    );
    assert.equal(
      await prisma.platformRoleAssignment.count({
        where: { staffIdentityId: target.staff.id, revokedAt: null },
      }),
      0,
    );
  });

  it('revokes a role, writes audit evidence, and relies on persistence to revoke sessions', async () => {
    const owner = await createPlatformOwner('revoker-owner');
    const target = await createStaff('revoked-support');
    await service.assignRole(
      ownerPrincipal(owner),
      target.staff.id,
      'PLATFORM_SUPPORT',
      'Initial support assignment',
    );
    const session = await prisma.browserSession.create({
      data: {
        userId: target.user.id,
        principalDomain: 'PLATFORM',
        organizationId: null,
        platformStaffIdentityId: target.staff.id,
        tokenDigest: randomUUID().replaceAll('-', '').padEnd(64, 'a').slice(0, 64),
        idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
        assuranceLevel: 'MFA_WEBAUTHN',
        assuranceAt: new Date(),
      },
    });

    await service.revokeRole(ownerPrincipal(owner), target.staff.id, 'Support assignment ended');

    const revoked = await prisma.platformRoleAssignment.findFirstOrThrow({
      where: { staffIdentityId: target.staff.id },
    });
    const revokedSession = await prisma.browserSession.findUniqueOrThrow({
      where: { id: session.id },
    });
    const event = await prisma.securityAuditEvent.findFirstOrThrow({
      where: {
        eventType: 'PLATFORM.STAFF_ROLE_REVOKED',
        targetId: target.staff.id,
      },
    });
    assert.ok(revoked.revokedAt);
    assert.equal(revoked.revokedByStaffIdentityId, owner.staff.id);
    assert.equal(revokedSession.revocationReason, 'SECURITY');
    assert.deepEqual(event.metadata, { previousRole: 'PLATFORM_SUPPORT' });
  });

  it('preserves a final trust root and prevents an owner from revoking their own role', async () => {
    const owner = await createPlatformOwner('last-owner');
    const target = await createStaff('last-owner-target');
    await service.assignRole(
      ownerPrincipal(owner),
      target.staff.id,
      'PLATFORM_OWNER',
      'Second trust-root owner',
    );

    await service.revokeRole(ownerPrincipal(owner), target.staff.id, 'Remove second trust root');

    await assert.rejects(
      service.revokeRole(ownerPrincipal(owner), owner.staff.id, 'Attempt self-revocation'),
      /own role/i,
    );
    assert.equal(
      await prisma.platformRoleAssignment.count({
        where: {
          staffIdentityId: owner.staff.id,
          role: 'PLATFORM_OWNER',
          revokedAt: null,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.platformRoleAssignment.count({
        where: {
          staffIdentityId: target.staff.id,
          role: 'PLATFORM_OWNER',
          revokedAt: null,
        },
      }),
      0,
    );
  });

  it('rolls back a role assignment when its mutation audit event cannot be persisted', async () => {
    const owner = await createPlatformOwner('audit-failure-owner');
    const target = await createStaff('audit-failure-target');
    const failingAudit = {
      async record() {
        throw new Error('audit store unavailable');
      },
    };
    const serviceWithFailingMutationAudit = new PlatformRoleGovernanceService(
      prisma,
      authorization,
      failingAudit,
    );

    await assert.rejects(
      serviceWithFailingMutationAudit.assignRole(
        ownerPrincipal(owner),
        target.staff.id,
        'PLATFORM_ADMIN',
        'Must roll back without audit',
      ),
      /audit store unavailable/,
    );
    assert.equal(
      await prisma.platformRoleAssignment.count({
        where: { staffIdentityId: target.staff.id, revokedAt: null },
      }),
      0,
    );
  });
});
