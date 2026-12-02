const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  AuthorizationDecisionService,
} = require('../dist/modules/identity/authorization-decision.service.js');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');
const {
  PlatformSupportGrantService,
} = require('../dist/modules/identity/platform-support-grant.service.js');
const {
  PlatformRoleGovernanceService,
} = require('../dist/modules/identity/platform-role-governance.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 30000 }, fn);

describe('Platform support grant service', { skip: !databaseUrl, timeout: 180000 }, () => {
  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const authorization = new AuthorizationDecisionService(
    prisma,
    audit,
    new AuthorizationPolicyService(),
  );
  const service = new PlatformSupportGrantService(prisma, authorization, audit);
  let bootstrapActor;

  before(async () => {
    await prisma.$connect();
    bootstrapActor = await createStaff('support-grant-service-bootstrap');
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createStaff(label, role) {
    const user = await prisma.user.create({
      data: { normalizedEmail: `${label}-${randomUUID()}@example.test` },
    });
    const staff = await prisma.platformStaffIdentity.create({
      data: { userId: user.id, status: 'ACTIVE', activatedAt: new Date() },
    });

    if (role) {
      await prisma.platformRoleAssignment.create({
        data: {
          staffIdentityId: staff.id,
          role,
          assignedByStaffIdentityId: bootstrapActor.staff.id,
          assignmentReason: 'Support grant service integration fixture',
        },
      });
    }

    return { user, staff };
  }

  async function createOrganization(label = 'support-service-org') {
    return prisma.$transaction(async (transaction) => {
      const owner = await transaction.user.create({
        data: { normalizedEmail: `${label}-owner-${randomUUID()}@example.test` },
      });
      const organization = await transaction.organization.create({
        data: {
          slug: `${label}-${randomUUID().slice(0, 8)}`,
          displayName: `Support service test ${label}`,
          status: 'ACTIVE',
        },
      });
      await transaction.organizationMembership.create({
        data: {
          organizationId: organization.id,
          userId: owner.id,
          role: 'OWNER',
          status: 'ACTIVE',
          activatedAt: new Date(),
        },
      });
      return organization;
    });
  }

  function principal(identity, role) {
    return {
      domain: 'PLATFORM',
      sessionPrincipalDomain: 'PLATFORM',
      userId: identity.user.id,
      staffIdentityId: identity.staff.id,
      role,
      staffStatus: 'ACTIVE',
      mfaVerified: true,
    };
  }

  async function requestGrant(requester, organization, options = {}) {
    return service.requestGrant(principal(requester, 'PLATFORM_SUPPORT'), {
      organizationId: organization.id,
      caseReference: `CASE-${randomUUID()}`,
      reason: 'Investigate a customer-reported organization metadata issue',
      ...options,
    });
  }

  async function approveGrant(request, approver, decision = 'APPROVED') {
    return service.decideRequest(
      principal(approver, approver.role),
      request.requestId,
      decision,
      decision === 'APPROVED'
        ? 'Approved for the documented support case'
        : 'The requested scope is not justified',
    );
  }

  async function createApprovedGrant(label = 'support-service-grant') {
    const requester = await createStaff(`${label}-requester`, 'PLATFORM_SUPPORT');
    const approver = await createStaff(`${label}-approver`, 'PLATFORM_ADMIN');
    const organization = await createOrganization(label);
    const request = await requestGrant(requester, organization);
    const decision = await approveGrant(request, { ...approver, role: 'PLATFORM_ADMIN' });
    return { requester, approver, organization, request, decision };
  }

  testCase('creates a 30-minute request and audits it in the mutation transaction', async () => {
    const requester = await createStaff('support-service-requester', 'PLATFORM_SUPPORT');
    const organization = await createOrganization('support-service-request');
    const request = await requestGrant(requester, organization, {
      caseReference: 'CASE-2026-001',
      requestId: 'support-request-001',
    });

    const stored = await prisma.supportGrantRequest.findUniqueOrThrow({
      where: { id: request.requestId },
    });
    const event = await prisma.securityAuditEvent.findFirstOrThrow({
      where: {
        eventType: 'PLATFORM.SUPPORT_GRANT_REQUESTED',
        targetId: request.requestId,
      },
    });

    assert.equal(request.status, 'PENDING');
    assert.equal(stored.scope, 'ORGANIZATION_METADATA_READ');
    assert.equal(stored.caseReference, 'CASE-2026-001');
    assert.ok(stored.requestedExpiresAt.getTime() - Date.now() <= 30 * 60 * 1000);
    assert.ok(stored.requestedExpiresAt.getTime() - Date.now() > 29 * 60 * 1000);
    assert.equal(event.actorStaffIdentityId, requester.staff.id);
    assert.equal(event.organizationId, organization.id);
    assert.deepEqual(event.metadata, { supportGrantScope: 'ORGANIZATION_METADATA_READ' });
  });

  testCase(
    'rejects non-support requesters and invalid duration without creating a request',
    async () => {
      const admin = await createStaff('support-service-non-support', 'PLATFORM_ADMIN');
      const requester = await createStaff('support-service-invalid-duration', 'PLATFORM_SUPPORT');
      const organization = await createOrganization('support-service-invalid');

      await assert.rejects(
        service.requestGrant(principal(admin, 'PLATFORM_ADMIN'), {
          organizationId: organization.id,
          caseReference: 'CASE-INVALID-ROLE',
          reason: 'A role without support request authority',
        }),
        /not authorized/i,
      );
      await assert.rejects(
        requestGrant(requester, organization, { durationMinutes: 61 }),
        /between 1 and 60 minutes/i,
      );
      assert.equal(
        await prisma.supportGrantRequest.count({
          where: { organizationId: organization.id },
        }),
        0,
      );
    },
  );

  testCase('allows the requester to cancel only their own pending request', async () => {
    const requester = await createStaff('support-service-cancel-requester', 'PLATFORM_SUPPORT');
    const otherSupport = await createStaff('support-service-cancel-other', 'PLATFORM_SUPPORT');
    const organization = await createOrganization('support-service-cancel');
    const request = await requestGrant(requester, organization);

    await assert.rejects(
      service.cancelRequest(
        principal(otherSupport, 'PLATFORM_SUPPORT'),
        request.requestId,
        'Attempt to cancel another staff member request',
      ),
      /Only the requesting support identity/i,
    );

    await service.cancelRequest(
      principal(requester, 'PLATFORM_SUPPORT'),
      request.requestId,
      'The customer case was resolved without access',
    );
    const stored = await prisma.supportGrantRequest.findUniqueOrThrow({
      where: { id: request.requestId },
    });
    const event = await prisma.securityAuditEvent.findFirstOrThrow({
      where: {
        eventType: 'PLATFORM.SUPPORT_GRANT_REQUEST_CANCELLED',
        targetId: request.requestId,
      },
    });
    assert.equal(stored.status, 'CANCELLED');
    assert.equal(event.actorStaffIdentityId, requester.staff.id);
  });

  testCase(
    'approves independently and creates a typed grant with atomic audit evidence',
    async () => {
      const { requester, approver, organization, request, decision } = await createApprovedGrant(
        'support-service-approval',
      );
      const grant = await prisma.supportGrant.findUniqueOrThrow({
        where: { id: decision.grantId },
      });
      const scope = await prisma.supportGrantOrganizationMetadataScope.findUniqueOrThrow({
        where: { grantId: decision.grantId },
      });
      const approval = await prisma.supportGrantApproval.findUniqueOrThrow({
        where: { requestId: request.requestId },
      });
      const requestEvent = await prisma.securityAuditEvent.findFirstOrThrow({
        where: {
          eventType: 'PLATFORM.SUPPORT_GRANT_APPROVED',
          targetId: request.requestId,
        },
      });
      const grantEvent = await prisma.securityAuditEvent.findFirstOrThrow({
        where: {
          eventType: 'PLATFORM.SUPPORT_GRANT_CREATED',
          targetId: decision.grantId,
        },
      });

      assert.equal(decision.status, 'APPROVED');
      assert.equal(approval.approverStaffIdentityId, approver.staff.id);
      assert.notEqual(approval.approverStaffIdentityId, requester.staff.id);
      assert.equal(grant.requestId, request.requestId);
      assert.equal(scope.organizationId, organization.id);
      assert.equal(requestEvent.actorStaffIdentityId, approver.staff.id);
      assert.equal(grantEvent.metadata.supportGrantId, decision.grantId);
    },
  );

  testCase('rejects a request without creating a grant', async () => {
    const requester = await createStaff('support-service-reject-requester', 'PLATFORM_SUPPORT');
    const approver = await createStaff('support-service-reject-admin', 'PLATFORM_SECURITY_ADMIN');
    const organization = await createOrganization('support-service-reject');
    const request = await requestGrant(requester, organization);
    const decision = await service.decideRequest(
      principal(approver, 'PLATFORM_SECURITY_ADMIN'),
      request.requestId,
      'REJECTED',
      'The support case does not require tenant metadata access',
    );

    assert.equal(decision.status, 'REJECTED');
    assert.equal(decision.grantId, null);
    assert.equal(await prisma.supportGrant.count({ where: { requestId: request.requestId } }), 0);
  });

  testCase(
    'returns only the explicit metadata allowlist and records every successful access',
    async () => {
      const { requester, organization, decision } =
        await createApprovedGrant('support-service-access');
      const metadata = await service.readOrganizationMetadata(
        principal(requester, 'PLATFORM_SUPPORT'),
        decision.grantId,
        'support-access-allowed-01',
      );
      const accessEvent = await prisma.supportGrantAccessEvent.findFirstOrThrow({
        where: { grantId: decision.grantId },
      });
      const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
        where: {
          eventType: 'PLATFORM.SUPPORT_GRANT_ACCESS_ALLOWED',
          targetId: decision.grantId,
        },
      });

      assert.deepEqual(Object.keys(metadata).sort(), [
        'createdAt',
        'displayName',
        'id',
        'slug',
        'status',
        'updatedAt',
      ]);
      assert.equal(metadata.id, organization.id);
      assert.equal(accessEvent.actorStaffIdentityId, requester.staff.id);
      assert.equal(accessEvent.organizationId, organization.id);
      assert.equal(auditEvent.actorStaffIdentityId, requester.staff.id);
      assert.equal(auditEvent.outcome, 'SUCCEEDED');
    },
  );

  testCase('denies another support identity and audits the denied grant access', async () => {
    const { decision } = await createApprovedGrant('support-service-denied-access');
    const otherSupport = await createStaff('support-service-denied-actor', 'PLATFORM_SUPPORT');

    await assert.rejects(
      service.readOrganizationMetadata(
        principal(otherSupport, 'PLATFORM_SUPPORT'),
        decision.grantId,
        'support-access-denied-01',
      ),
      /does not authorize this access/i,
    );

    const event = await prisma.securityAuditEvent.findFirstOrThrow({
      where: {
        eventType: 'PLATFORM.SUPPORT_GRANT_ACCESS_DENIED',
        targetId: decision.grantId,
      },
    });
    assert.equal(event.actorStaffIdentityId, otherSupport.staff.id);
    assert.equal(event.outcome, 'DENIED');
  });

  testCase('revokes a grant immediately and blocks subsequent access', async () => {
    const { requester, decision } = await createApprovedGrant('support-service-revoke');
    await service.revokeGrant(
      principal(requester, 'PLATFORM_SUPPORT'),
      decision.grantId,
      'Support case resolved; close temporary access',
    );

    const grant = await prisma.supportGrant.findUniqueOrThrow({
      where: { id: decision.grantId },
    });
    assert.ok(grant.revokedAt);
    await assert.rejects(
      service.readOrganizationMetadata(principal(requester, 'PLATFORM_SUPPORT'), decision.grantId),
      /does not authorize this access/i,
    );
  });

  testCase(
    'allows an administrator to revoke any grant but not support staff to revoke another',
    async () => {
      const first = await createApprovedGrant('support-service-revoke-owner');
      const otherSupport = await createStaff('support-service-revoke-other', 'PLATFORM_SUPPORT');
      const second = await createApprovedGrant('support-service-revoke-admin');
      const securityAdmin = await createStaff(
        'support-service-revoke-security',
        'PLATFORM_SECURITY_ADMIN',
      );

      await assert.rejects(
        service.revokeGrant(
          principal(otherSupport, 'PLATFORM_SUPPORT'),
          first.decision.grantId,
          'Attempt to revoke another support identity grant',
        ),
        /only their own support grants/i,
      );

      await service.revokeGrant(
        principal(securityAdmin, 'PLATFORM_SECURITY_ADMIN'),
        second.decision.grantId,
        'Security review ended the support access',
      );
      const revoked = await prisma.supportGrant.findUniqueOrThrow({
        where: { id: second.decision.grantId },
      });
      assert.equal(revoked.revokedByStaffIdentityId, securityAdmin.staff.id);
    },
  );

  testCase(
    'revalidates live database role instead of trusting a stale support principal',
    async () => {
      const admin = await createStaff('support-service-stale-admin', 'PLATFORM_ADMIN');
      const organization = await createOrganization('support-service-stale');
      const staleSupportPrincipal = principal(admin, 'PLATFORM_SUPPORT');

      await assert.rejects(
        service.requestGrant(staleSupportPrincipal, {
          organizationId: organization.id,
          caseReference: 'CASE-STALE-ROLE',
          reason: 'Stale role must not request access',
        }),
        /current platform role/i,
      );
      assert.equal(
        await prisma.supportGrantRequest.count({ where: { organizationId: organization.id } }),
        0,
      );
    },
  );

  testCase(
    'does not approve a request after its requester loses PLATFORM_SUPPORT authority',
    async () => {
      const requester = await createStaff('support-service-revoked-requester', 'PLATFORM_SUPPORT');
      const approver = await createStaff('support-service-revoked-approver', 'PLATFORM_ADMIN');
      const owner = await createStaff('support-service-revoked-owner', 'PLATFORM_OWNER');
      const organization = await createOrganization('support-service-revoked-requester');
      const request = await requestGrant(requester, organization);
      const governance = new PlatformRoleGovernanceService(prisma, authorization, audit);

      await governance.revokeRole(
        principal(owner, 'PLATFORM_OWNER'),
        requester.staff.id,
        'Requester left the support rotation',
      );

      await assert.rejects(
        service.decideRequest(
          principal(approver, 'PLATFORM_ADMIN'),
          request.requestId,
          'APPROVED',
          'Cannot approve a request from a no-longer-authorized requester',
        ),
        /no longer has PLATFORM_SUPPORT authority/i,
      );
      await assert.rejects(
        prisma.supportGrantApproval.create({
          data: {
            requestId: request.requestId,
            approverStaffIdentityId: approver.staff.id,
            decision: 'APPROVED',
            decisionReason: 'Direct database writes must enforce requester eligibility',
          },
        }),
        /retain active PLATFORM_SUPPORT authority/i,
      );
      assert.equal(
        await prisma.supportGrantApproval.count({ where: { requestId: request.requestId } }),
        0,
      );
    },
  );

  testCase('does not convert a successful-access audit outage into a denial', async () => {
    const { requester, decision } = await createApprovedGrant(
      'support-service-access-audit-failure',
    );
    const failingAudit = {
      async record() {
        throw new Error('audit store unavailable');
      },
    };
    const serviceWithFailingAudit = new PlatformSupportGrantService(
      prisma,
      authorization,
      failingAudit,
    );

    await assert.rejects(
      serviceWithFailingAudit.readOrganizationMetadata(
        principal(requester, 'PLATFORM_SUPPORT'),
        decision.grantId,
        'support-access-audit-failure-01',
      ),
      /audit store unavailable/i,
    );

    assert.equal(
      await prisma.supportGrantAccessEvent.count({ where: { grantId: decision.grantId } }),
      0,
    );
    assert.equal(
      await prisma.securityAuditEvent.count({
        where: {
          eventType: 'PLATFORM.SUPPORT_GRANT_ACCESS_DENIED',
          targetId: decision.grantId,
          requestId: 'support-access-audit-failure-01',
        },
      }),
      0,
    );
  });

  testCase('rolls back a request when its mutation audit cannot be persisted', async () => {
    const requester = await createStaff('support-service-audit-failure', 'PLATFORM_SUPPORT');
    const organization = await createOrganization('support-service-audit-failure');
    const failingAudit = {
      async record() {
        throw new Error('audit store unavailable');
      },
    };
    const serviceWithFailingAudit = new PlatformSupportGrantService(
      prisma,
      authorization,
      failingAudit,
    );

    await assert.rejects(
      serviceWithFailingAudit.requestGrant(principal(requester, 'PLATFORM_SUPPORT'), {
        organizationId: organization.id,
        caseReference: 'CASE-AUDIT-FAIL',
        reason: 'This request must roll back with the audit failure',
      }),
      /audit store unavailable/i,
    );
    assert.equal(
      await prisma.supportGrantRequest.count({ where: { organizationId: organization.id } }),
      0,
    );
  });
});
