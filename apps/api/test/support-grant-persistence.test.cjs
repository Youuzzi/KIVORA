const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 20000 }, fn);

describe('Support grant persistence', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();
  let bootstrapActor;

  before(async () => {
    await prisma.$connect();
    bootstrapActor = await createStaff('support-grant-bootstrap');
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
          assignedByStaffIdentityId: bootstrapActor?.staff.id ?? staff.id,
          assignmentReason: 'Support grant persistence test fixture',
        },
      });
    }

    return { user, staff };
  }

  async function createOrganization(label = 'support-grant-org') {
    return prisma.$transaction(async (transaction) => {
      const owner = await transaction.user.create({
        data: { normalizedEmail: `${label}-owner-${randomUUID()}@example.test` },
      });
      const organization = await transaction.organization.create({
        data: {
          slug: `${label}-${randomUUID().slice(0, 8)}`,
          displayName: `Support grant test ${label}`,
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

  async function createRequest(requester, organization, overrides = {}) {
    return prisma.supportGrantRequest.create({
      data: {
        organizationId: organization.id,
        requesterStaffIdentityId: requester.staff.id,
        caseReference: `CASE-${randomUUID()}`,
        reason: 'Read organization metadata to investigate the customer support case',
        scope: 'ORGANIZATION_METADATA_READ',
        requestedExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
        ...overrides,
      },
    });
  }

  async function approveRequest(request, approver, decision = 'APPROVED') {
    const approval = await prisma.supportGrantApproval.create({
      data: {
        requestId: request.id,
        approverStaffIdentityId: approver.staff.id,
        decision,
        decisionReason:
          decision === 'APPROVED'
            ? 'Approved for the documented support case'
            : 'Scope is not justified',
      },
    });
    const updatedRequest = await prisma.supportGrantRequest.findUniqueOrThrow({
      where: { id: request.id },
    });
    return { approval, updatedRequest };
  }

  async function createGrant(request, approval) {
    const grant = await prisma.supportGrant.create({
      data: {
        requestId: request.id,
        approvalId: approval.id,
        expiresAt: request.requestedExpiresAt,
      },
    });
    await prisma.supportGrantOrganizationMetadataScope.create({
      data: {
        grantId: grant.id,
        requestId: request.id,
        organizationId: request.organizationId,
      },
    });
    return grant;
  }

  testCase('accepts a bounded request from an active PLATFORM_SUPPORT identity', async () => {
    const requester = await createStaff('grant-requester', 'PLATFORM_SUPPORT');
    const organization = await createOrganization();
    const request = await createRequest(requester, organization);

    assert.equal(request.status, 'PENDING');
    assert.equal(request.scope, 'ORGANIZATION_METADATA_READ');
    assert.equal(request.requesterStaffIdentityId, requester.staff.id);
    assert.equal(request.organizationId, organization.id);

    await assert.rejects(
      createRequest(requester, organization, {
        requestedExpiresAt: new Date(Date.now() + 61 * 60 * 1000),
      }),
      /must expire within 60 minutes/i,
    );
  });

  testCase('rejects requests from non-support staff and for inactive organizations', async () => {
    const admin = await createStaff('grant-request-admin', 'PLATFORM_ADMIN');
    const requester = await createStaff('grant-request-inactive-org', 'PLATFORM_SUPPORT');
    const activeOrganization = await createOrganization('active-grant-org');
    const inactiveOrganization = await prisma.organization.create({
      data: {
        slug: `suspended-${randomUUID().slice(0, 8)}`,
        displayName: 'Suspended support grant organization',
        status: 'SUSPENDED',
      },
    });

    await assert.rejects(
      createRequest(admin, activeOrganization),
      /active PLATFORM_SUPPORT requester/i,
    );
    await assert.rejects(
      createRequest(requester, inactiveOrganization),
      /active PLATFORM_SUPPORT requester/i,
    );
  });

  testCase('allows only the requester to cancel a pending request', async () => {
    const requester = await createStaff('grant-cancel-requester', 'PLATFORM_SUPPORT');
    const otherSupport = await createStaff('grant-cancel-other', 'PLATFORM_SUPPORT');
    const organization = await createOrganization('grant-cancel');
    const request = await createRequest(requester, organization);

    await assert.rejects(
      prisma.supportGrantRequest.update({
        where: { id: request.id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelledByStaffIdentityId: otherSupport.staff.id,
          cancellationReason: 'Not the requester',
        },
      }),
      /Only the requesting staff identity may cancel/i,
    );

    const cancelled = await prisma.supportGrantRequest.update({
      where: { id: request.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelledByStaffIdentityId: requester.staff.id,
        cancellationReason: 'Customer no longer needs assistance',
      },
    });
    assert.equal(cancelled.status, 'CANCELLED');
    await assert.rejects(
      prisma.supportGrantRequest.update({
        where: { id: request.id },
        data: {
          status: 'PENDING',
          cancelledAt: null,
          cancelledByStaffIdentityId: null,
          cancellationReason: null,
        },
      }),
      /terminal state is immutable/i,
    );
  });

  testCase(
    'requires an independent active PLATFORM_ADMIN or PLATFORM_SECURITY_ADMIN approval',
    async () => {
      const requester = await createStaff('grant-approval-requester', 'PLATFORM_SUPPORT');
      const supportApprover = await createStaff('grant-approval-support', 'PLATFORM_SUPPORT');
      const admin = await createStaff('grant-approval-admin', 'PLATFORM_ADMIN');
      const organization = await createOrganization('grant-approval');
      const request = await createRequest(requester, organization);

      await assert.rejects(approveRequest(request, requester), /cannot approve their own request/i);
      await assert.rejects(
        approveRequest(request, supportApprover),
        /requires an active PLATFORM_ADMIN or PLATFORM_SECURITY_ADMIN/i,
      );

      const { approval, updatedRequest } = await approveRequest(request, admin);
      assert.equal(approval.decision, 'APPROVED');
      assert.equal(updatedRequest.status, 'APPROVED');
      assert.equal(approval.approverStaffIdentityId, admin.staff.id);
    },
  );

  testCase('records rejection as terminal and prevents grant creation', async () => {
    const requester = await createStaff('grant-reject-requester', 'PLATFORM_SUPPORT');
    const approver = await createStaff('grant-reject-admin', 'PLATFORM_ADMIN');
    const organization = await createOrganization('grant-reject');
    const request = await createRequest(requester, organization);
    const { approval, updatedRequest } = await approveRequest(request, approver, 'REJECTED');

    assert.equal(updatedRequest.status, 'REJECTED');
    await assert.rejects(createGrant(request, approval), /requires an approved request/i);
  });

  testCase('creates one grant only for the matching approved request and approval', async () => {
    const requester = await createStaff('grant-create-requester', 'PLATFORM_SUPPORT');
    const approver = await createStaff('grant-create-admin', 'PLATFORM_ADMIN');
    const otherRequester = await createStaff('grant-create-other', 'PLATFORM_SUPPORT');
    const organization = await createOrganization('grant-create');
    const request = await createRequest(requester, organization);
    const otherRequest = await createRequest(otherRequester, organization);
    const { approval } = await approveRequest(request, approver);
    const grant = await createGrant(request, approval);

    assert.equal(grant.requestId, request.id);
    assert.equal(grant.approvalId, approval.id);
    assert.equal(grant.revokedAt, null);

    await assert.rejects(createGrant(request, approval));
    await assert.rejects(
      prisma.supportGrant.create({
        data: {
          requestId: otherRequest.id,
          approvalId: approval.id,
          expiresAt: otherRequest.requestedExpiresAt,
        },
      }),
    );
    await assert.rejects(
      prisma.supportGrant.create({
        data: {
          requestId: request.id,
          approvalId: approval.id,
          expiresAt: new Date(request.requestedExpiresAt.getTime() + 60 * 1000),
        },
      }),
    );
  });

  testCase(
    'allows the requester or an authorized platform administrator to revoke a grant once',
    async () => {
      const requester = await createStaff('grant-revoke-requester', 'PLATFORM_SUPPORT');
      const otherSupport = await createStaff('grant-revoke-other', 'PLATFORM_SUPPORT');
      const approver = await createStaff('grant-revoke-admin', 'PLATFORM_ADMIN');
      const organization = await createOrganization('grant-revoke');
      const request = await createRequest(requester, organization);
      const { approval } = await approveRequest(request, approver);
      const grant = await createGrant(request, approval);

      await assert.rejects(
        prisma.supportGrant.update({
          where: { id: grant.id },
          data: {
            revokedAt: new Date(),
            revokedByStaffIdentityId: otherSupport.staff.id,
            revocationReason: 'Unrelated support actor',
          },
        }),
        /authorized platform administrator/i,
      );

      const revoked = await prisma.supportGrant.update({
        where: { id: grant.id },
        data: {
          revokedAt: new Date(),
          revokedByStaffIdentityId: requester.staff.id,
          revocationReason: 'Support case resolved',
        },
      });
      assert.ok(revoked.revokedAt);

      await assert.rejects(
        prisma.supportGrant.update({
          where: { id: grant.id },
          data: { revocationReason: 'Attempt to rewrite revocation' },
        }),
        /revocation is terminal/i,
      );
    },
  );

  testCase('allows an active PLATFORM_SECURITY_ADMIN to revoke another support grant', async () => {
    const requester = await createStaff('grant-admin-revoke-requester', 'PLATFORM_SUPPORT');
    const approver = await createStaff('grant-admin-revoke-approver', 'PLATFORM_ADMIN');
    const securityAdmin = await createStaff(
      'grant-admin-revoke-security',
      'PLATFORM_SECURITY_ADMIN',
    );
    const organization = await createOrganization('grant-admin-revoke');
    const request = await createRequest(requester, organization);
    const { approval } = await approveRequest(request, approver);
    const grant = await createGrant(request, approval);

    const revoked = await prisma.supportGrant.update({
      where: { id: grant.id },
      data: {
        revokedAt: new Date(),
        revokedByStaffIdentityId: securityAdmin.staff.id,
        revocationReason: 'Security review ended the support session',
      },
    });
    assert.equal(revoked.revokedByStaffIdentityId, securityAdmin.staff.id);
  });

  testCase(
    'records access only for the approved requester, tenant, scope, and active grant',
    async () => {
      const requester = await createStaff('grant-access-requester', 'PLATFORM_SUPPORT');
      const otherSupport = await createStaff('grant-access-other', 'PLATFORM_SUPPORT');
      const approver = await createStaff('grant-access-admin', 'PLATFORM_ADMIN');
      const organization = await createOrganization('grant-access');
      const otherOrganization = await createOrganization('grant-access-other-org');
      const request = await createRequest(requester, organization);
      const { approval } = await approveRequest(request, approver);
      const grant = await createGrant(request, approval);

      const accessEvent = await prisma.supportGrantAccessEvent.create({
        data: {
          grantId: grant.id,
          organizationId: organization.id,
          actorStaffIdentityId: requester.staff.id,
          scope: 'ORGANIZATION_METADATA_READ',
          requestCorrelationId: `req-${randomUUID()}`,
        },
      });
      assert.equal(accessEvent.grantId, grant.id);
      assert.equal(accessEvent.organizationId, organization.id);

      await assert.rejects(
        prisma.supportGrantOrganizationMetadataScope.update({
          where: { grantId: grant.id },
          data: { organizationId: otherOrganization.id },
        }),
        /resource scopes are immutable/i,
      );

      await assert.rejects(
        prisma.supportGrantAccessEvent.create({
          data: {
            grantId: grant.id,
            organizationId: organization.id,
            actorStaffIdentityId: otherSupport.staff.id,
            scope: 'ORGANIZATION_METADATA_READ',
          },
        }),
        /requesting actor/i,
      );
      await assert.rejects(
        prisma.supportGrantAccessEvent.create({
          data: {
            grantId: grant.id,
            organizationId: otherOrganization.id,
            actorStaffIdentityId: requester.staff.id,
            scope: 'ORGANIZATION_METADATA_READ',
          },
        }),
        /approved tenant/i,
      );

      await assert.rejects(
        prisma.supportGrantAccessEvent.update({
          where: { id: accessEvent.id },
          data: { occurredAt: new Date() },
        }),
        /append-only/i,
      );
      await assert.rejects(
        prisma.supportGrantAccessEvent.delete({ where: { id: accessEvent.id } }),
        /append-only/i,
      );
      await assert.rejects(
        prisma.$executeRawUnsafe('TRUNCATE TABLE "support_grant_access_events"'),
        /append-only/i,
      );

      await prisma.supportGrant.update({
        where: { id: grant.id },
        data: {
          revokedAt: new Date(),
          revokedByStaffIdentityId: requester.staff.id,
          revocationReason: 'Support case resolved before the next access',
        },
      });
      await assert.rejects(
        prisma.supportGrantAccessEvent.create({
          data: {
            grantId: grant.id,
            organizationId: organization.id,
            actorStaffIdentityId: requester.staff.id,
            scope: 'ORGANIZATION_METADATA_READ',
          },
        }),
        /not currently effective/i,
      );
    },
  );

  testCase('serializes competing approvals so only one decision can win', async () => {
    const requester = await createStaff('grant-race-requester', 'PLATFORM_SUPPORT');
    const approverOne = await createStaff('grant-race-admin-one', 'PLATFORM_ADMIN');
    const approverTwo = await createStaff('grant-race-admin-two', 'PLATFORM_SECURITY_ADMIN');
    const organization = await createOrganization('grant-race');
    const request = await createRequest(requester, organization);

    const decisions = await Promise.allSettled([
      approveRequest(request, approverOne),
      approveRequest(request, approverTwo),
    ]);
    assert.equal(decisions.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(decisions.filter(({ status }) => status === 'rejected').length, 1);
    assert.equal(await prisma.supportGrantApproval.count({ where: { requestId: request.id } }), 1);
  });
});
