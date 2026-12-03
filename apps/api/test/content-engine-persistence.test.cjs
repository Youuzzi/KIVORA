const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 30000 }, fn);

describe('Content Engine persistence', { skip: !databaseUrl, timeout: 180000 }, () => {
  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const organizationLifecycle = new OrganizationLifecycleService(prisma, audit);

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createTenant(label) {
    const user = await prisma.user.create({
      data: {
        normalizedEmail: label + '-' + randomUUID() + '@example.test',
        emailVerifiedAt: new Date(),
      },
    });
    const organization = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: user.id,
      slug: label.slice(0, 20) + '-' + randomUUID(),
      displayName: label + ' Workspace',
    });

    return {
      user,
      organizationId: organization.organizationId,
      membershipId: organization.membershipId,
    };
  }

  async function createContentType(tenant, key = 'articles') {
    return prisma.contentType.create({
      data: {
        organizationId: tenant.organizationId,
        key,
        displayName: 'Articles',
        fieldSchema: {
          fields: [
            {
              key: 'title',
              kind: 'short_text',
              required: true,
              maxLength: 160,
            },
            {
              key: 'body',
              kind: 'rich_text',
              required: false,
            },
          ],
        },
        createdByMembershipId: tenant.membershipId,
        updatedByMembershipId: tenant.membershipId,
      },
    });
  }

  async function createEntryWithFirstRevision(tenant, contentType, slug = 'first-article') {
    return prisma.$transaction(async (transaction) => {
      const entry = await transaction.contentEntry.create({
        data: {
          organizationId: tenant.organizationId,
          contentTypeId: contentType.id,
          slug,
          createdByMembershipId: tenant.membershipId,
          updatedByMembershipId: tenant.membershipId,
        },
      });
      const revision = await transaction.contentRevision.create({
        data: {
          organizationId: tenant.organizationId,
          entryId: entry.id,
          revisionNumber: 1,
          schemaVersion: contentType.schemaVersion,
          content: { title: 'First revision', body: 'Initial body' },
          createdByMembershipId: tenant.membershipId,
        },
      });

      return { entry, revision };
    });
  }

  testCase('creates a tenant-bound content type and advances immutable revisions', async () => {
    const tenant = await createTenant('content-engine-revisions');
    const contentType = await createContentType(tenant);
    const { entry, revision } = await createEntryWithFirstRevision(tenant, contentType);
    const afterFirstRevision = await prisma.contentEntry.findUniqueOrThrow({
      where: { id: entry.id },
    });

    assert.equal(afterFirstRevision.organizationId, tenant.organizationId);
    assert.equal(afterFirstRevision.contentTypeId, contentType.id);
    assert.equal(afterFirstRevision.currentRevisionNumber, 1);
    assert.equal(afterFirstRevision.lockVersion, 1);
    assert.equal(revision.revisionNumber, 1);

    await prisma.contentRevision.create({
      data: {
        organizationId: tenant.organizationId,
        entryId: entry.id,
        revisionNumber: 2,
        schemaVersion: contentType.schemaVersion,
        content: { title: 'Second revision', body: 'Updated body' },
        createdByMembershipId: tenant.membershipId,
      },
    });

    const afterSecondRevision = await prisma.contentEntry.findUniqueOrThrow({
      where: { id: entry.id },
    });
    assert.equal(afterSecondRevision.currentRevisionNumber, 2);
    assert.equal(afterSecondRevision.lockVersion, 2);

    await assert.rejects(
      prisma.contentRevision.update({
        where: { id: revision.id },
        data: { content: { title: 'Mutated history' } },
      }),
      /immutable and append-only/i,
    );
    await assert.rejects(
      prisma.contentRevision.delete({ where: { id: revision.id } }),
      /immutable and append-only/i,
    );
  });

  testCase('rejects skipped revision numbers and schema-version mismatches', async () => {
    const tenant = await createTenant('content-engine-sequence');
    const contentType = await createContentType(tenant);
    const { entry } = await createEntryWithFirstRevision(tenant, contentType, 'sequence-entry');

    await assert.rejects(
      prisma.contentRevision.create({
        data: {
          organizationId: tenant.organizationId,
          entryId: entry.id,
          revisionNumber: 3,
          schemaVersion: contentType.schemaVersion,
          content: { title: 'Skipped revision' },
          createdByMembershipId: tenant.membershipId,
        },
      }),
      /sequential/i,
    );

    await assert.rejects(
      prisma.contentRevision.create({
        data: {
          organizationId: tenant.organizationId,
          entryId: entry.id,
          revisionNumber: 2,
          schemaVersion: contentType.schemaVersion + 1,
          content: { title: 'Wrong schema version' },
          createdByMembershipId: tenant.membershipId,
        },
      }),
      /current content type schema version/i,
    );
  });

  testCase('enforces tenant-safe content type and membership relationships', async () => {
    const tenantA = await createTenant('content-engine-tenant-a');
    const tenantB = await createTenant('content-engine-tenant-b');
    const typeA = await createContentType(tenantA);

    await assert.rejects(
      prisma.contentEntry.create({
        data: {
          organizationId: tenantB.organizationId,
          contentTypeId: typeA.id,
          slug: 'cross-tenant-entry',
          createdByMembershipId: tenantB.membershipId,
          updatedByMembershipId: tenantB.membershipId,
        },
      }),
      /active content type in the same tenant|foreign key constraint/i,
    );

    const typeB = await createContentType(tenantB);
    assert.equal(typeB.key, typeA.key);
    assert.notEqual(typeB.organizationId, typeA.organizationId);

    await assert.rejects(createContentType(tenantA), /unique constraint/i);
  });

  testCase(
    'publishes an exact revision and requires withdrawal before archiving',
    async () => {
      const tenant = await createTenant('content-engine-publication');
      const contentType = await createContentType(tenant);
      const { entry, revision } = await createEntryWithFirstRevision(
        tenant,
        contentType,
        'publication-entry',
      );
      const publishedAt = new Date();

      const published = await prisma.contentEntry.update({
        where: { id: entry.id },
        data: {
          status: 'PUBLISHED',
          publishedRevisionId: revision.id,
          publishedAt,
          publishedByMembershipId: tenant.membershipId,
        },
      });
      assert.equal(published.status, 'PUBLISHED');
      assert.equal(published.publishedRevisionId, revision.id);

      await assert.rejects(
        prisma.contentEntry.update({
          where: { id: entry.id },
          data: { status: 'ARCHIVED', archivedAt: new Date() },
        }),
        /published content must be withdrawn/i,
      );

      const withdrawn = await prisma.contentEntry.update({
        where: { id: entry.id },
        data: {
          status: 'DRAFT',
          publishedRevisionId: null,
          publishedAt: null,
          publishedByMembershipId: null,
        },
      });
      assert.equal(withdrawn.status, 'DRAFT');
      assert.equal(withdrawn.publishedRevisionId, null);

      const archived = await prisma.contentEntry.update({
        where: { id: entry.id },
        data: { status: 'ARCHIVED', archivedAt: new Date() },
      });
      assert.equal(archived.status, 'ARCHIVED');
      assert.ok(archived.archivedAt);
    },
  );

  testCase('requires an initial revision before an entry transaction can commit', async () => {
    const tenant = await createTenant('content-engine-initial-revision');
    const contentType = await createContentType(tenant);

    await assert.rejects(
      prisma.$transaction((transaction) =>
        transaction.contentEntry.create({
          data: {
            organizationId: tenant.organizationId,
            contentTypeId: contentType.id,
            slug: 'missing-revision',
            createdByMembershipId: tenant.membershipId,
            updatedByMembershipId: tenant.membershipId,
          },
        }),
      ),
      /initial immutable revision/i,
    );
  });

  testCase(
    'requires explicit schema version increments and keeps archived types terminal',
    async () => {
      const tenant = await createTenant('content-engine-schema-version');
      const contentType = await createContentType(tenant);

      await assert.rejects(
        prisma.contentType.update({
          where: { id: contentType.id },
          data: { fieldSchema: { fields: [{ key: 'title', kind: 'short_text' }] } },
        }),
        /schema version increment/i,
      );

      const updated = await prisma.contentType.update({
        where: { id: contentType.id },
        data: {
          schemaVersion: 2,
          fieldSchema: { fields: [{ key: 'title', kind: 'short_text' }] },
        },
      });
      assert.equal(updated.schemaVersion, 2);

      await prisma.contentType.update({
        where: { id: contentType.id },
        data: { status: 'ARCHIVED' },
      });

      await assert.rejects(
        prisma.contentEntry.create({
          data: {
            organizationId: tenant.organizationId,
            contentTypeId: contentType.id,
            slug: 'archived-type-entry',
            createdByMembershipId: tenant.membershipId,
            updatedByMembershipId: tenant.membershipId,
          },
        }),
        /active content type/i,
      );
    },
  );
});
