const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
require('reflect-metadata');
const { PATH_METADATA, GUARDS_METADATA } = require('@nestjs/common/constants');
const { CustomerOrganizationController } = require('../dist/modules/organizations/customer-organization.controller.js');
const { CustomerSessionGuard } = require('../dist/modules/identity/customer-session.guard.js');
const { PrismaClient } = require('@prisma/client');
const {
  CustomerOrganizationQueryService,
} = require('../dist/modules/organizations/customer-organization-query.service.js');
const {
  AuthorizationDecisionService,
} = require('../dist/modules/identity/authorization-decision.service.js');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 15000 }, fn);

describe('Customer organization query boundary', { skip: !databaseUrl, timeout: 120000 }, () => {
  it('exposes the minimal context route behind the CUSTOMER session guard', () => {
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, CustomerOrganizationController),
      'organizations/current',
    );
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, CustomerOrganizationController.prototype.getCurrentOrganizationContext),
      'context',
    );
    assert.ok(
      Reflect.getMetadata(GUARDS_METADATA, CustomerOrganizationController).includes(CustomerSessionGuard),
    );
  });

  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const policy = new AuthorizationPolicyService();
  const decisions = new AuthorizationDecisionService(prisma, audit, policy);
  const organizationLifecycle = new OrganizationLifecycleService(prisma, audit);
  const service = new CustomerOrganizationQueryService(prisma, decisions);

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createTenant(label) {
    const owner = await prisma.user.create({
      data: {
        normalizedEmail: label + '-' + randomUUID() + '@example.test',
        emailVerifiedAt: new Date(),
      },
    });
    const created = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: owner.id,
      slug: label + '-' + randomUUID(),
      displayName: label + ' Workspace',
    });
    return {
      owner,
      organizationId: created.organizationId,
      membershipId: created.membershipId,
      principal: {
        domain: 'CUSTOMER',
        sessionPrincipalDomain: 'CUSTOMER',
        userId: owner.id,
        organizationId: created.organizationId,
        membershipId: created.membershipId,
        role: 'OWNER',
        membershipStatus: 'ACTIVE',
      },
    };
  }

  async function cleanupTenant(tenant, additionalUserIds = []) {
    await prisma.organization.delete({ where: { id: tenant.organizationId } });
    await prisma.user.deleteMany({
      where: { id: { in: [tenant.owner.id, ...additionalUserIds] } },
    });
  }

  testCase('returns only the organization bound to the authenticated principal', async () => {
    const first = await createTenant('organization-read-first');
    const second = await createTenant('organization-read-second');

    const firstResult = await service.getCurrentOrganization(first.principal);
    const secondResult = await service.getCurrentOrganization(second.principal);

    assert.equal(firstResult.id, first.organizationId);
    assert.equal(firstResult.slug.includes('organization-read-first'), true);
    assert.equal(secondResult.id, second.organizationId);
    assert.notEqual(firstResult.id, secondResult.id);

    const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
      where: {
        eventType: 'AUTHORIZATION.CUSTOMER_PERMISSION_DECIDED',
        targetId: first.membershipId,
        reasonCode: 'PERMISSION_ORGANIZATION_READ',
        outcome: 'SUCCEEDED',
      },
    });
    assert.equal(auditEvent.organizationId, first.organizationId);

    await cleanupTenant(first);
    await cleanupTenant(second);
  });

  testCase(
    'lists members only from the principal organization and omits removed memberships',
    async () => {
      const first = await createTenant('org-members-first');
      const second = await createTenant('org-members-second');
      const firstEditor = await prisma.user.create({
        data: {
          normalizedEmail: 'editor-' + randomUUID() + '@example.test',
          emailVerifiedAt: new Date(),
        },
      });
      const secondAuthor = await prisma.user.create({
        data: {
          normalizedEmail: 'author-' + randomUUID() + '@example.test',
          emailVerifiedAt: new Date(),
        },
      });
      await prisma.organizationMembership.create({
        data: {
          organizationId: first.organizationId,
          userId: firstEditor.id,
          role: 'EDITOR',
          status: 'ACTIVE',
        },
      });
      const removedAt = new Date();
      await prisma.organizationMembership.create({
        data: {
          organizationId: first.organizationId,
          userId: secondAuthor.id,
          role: 'AUTHOR',
          status: 'REMOVED',
          activatedAt: removedAt,
          removedAt,
        },
      });

      const firstPage = await service.listCurrentOrganizationMembers(first.principal, {
        limit: 1,
      });
      const secondPage = await service.listCurrentOrganizationMembers(first.principal, {
        limit: 1,
        cursor: firstPage.page.nextCursor,
      });
      const secondTenantPage = await service.listCurrentOrganizationMembers(second.principal);

      assert.equal(firstPage.items.length, 1);
      assert.equal(firstPage.page.limit, 1);
      assert.equal(firstPage.page.hasNextPage, true);
      assert.ok(firstPage.page.nextCursor);
      assert.equal(secondPage.items.length, 1);
      assert.equal(secondPage.page.hasNextPage, false);
      assert.equal(secondPage.page.nextCursor, null);
      assert.deepEqual(
        [...firstPage.items, ...secondPage.items].map((item) => item.email).sort(),
        [first.owner.normalizedEmail, firstEditor.normalizedEmail].sort(),
      );
      assert.equal(
        secondTenantPage.items.some((item) => item.email === firstEditor.normalizedEmail),
        false,
      );
      assert.equal(secondTenantPage.items.length, 1);
      assert.equal(secondTenantPage.items[0].email, second.owner.normalizedEmail);

      await assert.rejects(
        service.listCurrentOrganizationMembers(first.principal, {
          limit: 1,
          cursor: second.membershipId,
        }),
        (error) => error.getStatus() === 404,
      );

      await cleanupTenant(first, [firstEditor.id, secondAuthor.id]);
      await cleanupTenant(second);
    },
  );

  testCase(
    'denies EDITOR and AUTHOR access to organization and member administration reads',
    async () => {
      const tenant = await createTenant('organization-read-denied');
      const editor = await prisma.user.create({
        data: {
          normalizedEmail: 'editor-' + randomUUID() + '@example.test',
          emailVerifiedAt: new Date(),
        },
      });
      const author = await prisma.user.create({
        data: {
          normalizedEmail: 'author-' + randomUUID() + '@example.test',
          emailVerifiedAt: new Date(),
        },
      });
      const editorMembership = await prisma.organizationMembership.create({
        data: { organizationId: tenant.organizationId, userId: editor.id, role: 'EDITOR' },
      });
      const authorMembership = await prisma.organizationMembership.create({
        data: { organizationId: tenant.organizationId, userId: author.id, role: 'AUTHOR' },
      });

      const editorPrincipal = {
        ...tenant.principal,
        userId: editor.id,
        membershipId: editorMembership.id,
        role: 'EDITOR',
      };
      const authorPrincipal = {
        ...tenant.principal,
        userId: author.id,
        membershipId: authorMembership.id,
        role: 'AUTHOR',
      };

      const editorContext = await service.getCurrentOrganizationContext(editorPrincipal);
      const authorContext = await service.getCurrentOrganizationContext(authorPrincipal);
      assert.equal(editorContext.id, tenant.organizationId);
      assert.equal(editorContext.slug, (await prisma.organization.findUniqueOrThrow({
        where: { id: tenant.organizationId },
        select: { slug: true },
      })).slug);
      assert.equal(authorContext.id, tenant.organizationId);

      await assert.rejects(
        service.getCurrentOrganization(editorPrincipal),
        (error) => error.getStatus() === 403,
      );
      await assert.rejects(
        service.listCurrentOrganizationMembers(editorPrincipal),
        (error) => error.getStatus() === 403,
      );
      await assert.rejects(
        service.getCurrentOrganization(authorPrincipal),
        (error) => error.getStatus() === 403,
      );
      await assert.rejects(
        service.listCurrentOrganizationMembers(authorPrincipal),
        (error) => error.getStatus() === 403,
      );

      await cleanupTenant(tenant, [editor.id, author.id]);
    },
  );

  testCase('fails closed when the authorization audit cannot be persisted', async () => {
    let organizationQueryCalled = false;
    const failingService = new CustomerOrganizationQueryService(
      {
        organization: {
          findFirst: async () => {
            organizationQueryCalled = true;
            return null;
          },
        },
      },
      {
        authorizeCustomer: async () => {
          throw new Error('authorization audit unavailable');
        },
      },
    );
    const tenant = await createTenant('organization-audit-failure');

    await assert.rejects(
      failingService.getCurrentOrganization(tenant.principal),
      /authorization audit unavailable/,
    );
    assert.equal(organizationQueryCalled, false);

    await cleanupTenant(tenant);
  });
});
