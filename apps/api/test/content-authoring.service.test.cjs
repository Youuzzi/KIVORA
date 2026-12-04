const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');
const {
  CustomerSessionContextService,
} = require('../dist/modules/identity/customer-session-context.service.js');
const { ContentAuthoringService } = require('../dist/modules/content/content-authoring.service.js');
const { ContentSchemaValidator } = require('../dist/modules/content/content-schema.validator.js');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 45000 }, fn);

describe('ContentAuthoringService', { skip: !databaseUrl, timeout: 240000 }, () => {
  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const policy = new AuthorizationPolicyService();
  const sessionContext = new CustomerSessionContextService();
  const schemaValidator = new ContentSchemaValidator();
  const organizationLifecycle = new OrganizationLifecycleService(prisma, audit);
  const service = new ContentAuthoringService(
    prisma,
    policy,
    sessionContext,
    audit,
    schemaValidator,
  );

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createUser(label) {
    return prisma.user.create({
      data: {
        normalizedEmail: label + '-' + randomUUID() + '@example.test',
        emailVerifiedAt: new Date(),
      },
    });
  }

  async function createSession(userId, organizationId, membershipId, role) {
    const session = await prisma.browserSession.create({
      data: {
        userId,
        principalDomain: 'CUSTOMER',
        organizationId,
        tokenDigest: createHash('sha256').update(randomBytes(32)).digest('hex'),
        idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
        assuranceLevel: 'PASSWORD',
      },
    });

    return {
      domain: 'CUSTOMER',
      sessionPrincipalDomain: 'CUSTOMER',
      userId,
      organizationId,
      membershipId,
      sessionId: session.id,
      role,
      membershipStatus: 'ACTIVE',
    };
  }

  async function createTenant(label) {
    const ownerUser = await createUser(label + '-owner');
    const organization = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: ownerUser.id,
      slug: label.slice(0, 16).replace(/-+$/, '') + '-' + randomUUID(),
      displayName: label + ' Workspace',
    });
    const owner = await createSession(
      ownerUser.id,
      organization.organizationId,
      organization.membershipId,
      'OWNER',
    );

    return { organizationId: organization.organizationId, owner };
  }

  async function addMember(tenant, label, role) {
    const user = await createUser(label);
    const membership = await prisma.organizationMembership.create({
      data: {
        organizationId: tenant.organizationId,
        userId: user.id,
        role,
        status: 'ACTIVE',
      },
    });
    const principal = await createSession(user.id, tenant.organizationId, membership.id, role);
    return principal;
  }

  const articleSchema = {
    fields: [
      {
        key: 'title',
        label: 'Title',
        kind: 'short_text',
        required: true,
        minLength: 3,
        maxLength: 160,
      },
      {
        key: 'summary',
        label: 'Summary',
        kind: 'long_text',
        required: false,
        maxLength: 1000,
      },
    ],
  };

  testCase('enforces tenant ownership, revisions, editorial transitions, and audit', async () => {
    const tenant = await createTenant('content-service-lifecycle');
    const editor = await addMember(tenant, 'content-editor', 'EDITOR');
    const author = await addMember(tenant, 'content-author', 'AUTHOR');
    const contentType = await service.createContentType(editor, {
      key: 'articles',
      displayName: 'Articles',
      fieldSchema: articleSchema,
    });

    const authorEntry = await service.createEntry(author, {
      contentTypeId: contentType.id,
      slug: 'author-article',
      content: { title: 'A first article', summary: 'Initial summary' },
    });
    const editorEntry = await service.createEntry(editor, {
      contentTypeId: contentType.id,
      slug: 'editor-article',
      content: { title: 'An editor article' },
    });

    assert.equal(authorEntry.currentRevisionNumber, 1);
    assert.equal(authorEntry.revisions[0].revisionNumber, 1);
    assert.equal((await service.listEntries(author)).total, 1);
    assert.equal((await service.getEntry(author, authorEntry.id)).id, authorEntry.id);
    const initialHistory = await service.listEntryRevisions(author, authorEntry.id, {
      page: 1,
      pageSize: 1,
    });
    assert.equal(initialHistory.total, 1);
    assert.equal(initialHistory.items[0].revisionNumber, 1);
    assert.equal('content' in initialHistory.items[0], false);
    const initialSnapshot = await service.getEntryRevision(author, authorEntry.id, 1);
    assert.equal(initialSnapshot.content.title, 'A first article');
    await assert.rejects(
      service.getEntryRevision(author, editorEntry.id, 1),
      /content entry not found/i,
    );
    await assert.rejects(
      service.listEntryRevisions(author, editorEntry.id),
      /content entry not found/i,
    );
    await assert.rejects(service.getEntry(author, editorEntry.id), /content entry not found/i);
    await assert.rejects(service.archiveEntry(author, authorEntry.id, 1), /not authorized/i);

    const saved = await service.saveEntry(author, authorEntry.id, 1, {
      title: 'An updated article',
      summary: 'Updated summary',
    });
    assert.equal(saved.currentRevisionNumber, 2);
    assert.equal(saved.revisions[0].revisionNumber, 2);
    const boundedEntryDetail = await service.getEntry(author, authorEntry.id);
    assert.equal(boundedEntryDetail.revisions.length, 1);
    assert.equal(boundedEntryDetail.revisions[0].revisionNumber, 2);
    const revisionHistory = await service.listEntryRevisions(author, authorEntry.id, {
      page: 1,
      pageSize: 1,
    });
    assert.equal(revisionHistory.total, 2);
    assert.equal(revisionHistory.items[0].revisionNumber, 2);
    const olderRevision = await service.listEntryRevisions(author, authorEntry.id, {
      page: 2,
      pageSize: 1,
    });
    assert.equal(olderRevision.items[0].revisionNumber, 1);

    await assert.rejects(
      service.saveEntry(author, authorEntry.id, 1, { title: 'Stale update' }),
      /content entry changed/i,
    );

    const submitted = await service.submitForReview(author, authorEntry.id, 2);
    assert.equal(submitted.status, 'IN_REVIEW');

    const changesRequested = await service.requestChanges(editor, authorEntry.id, 2);
    assert.equal(changesRequested.status, 'CHANGES_REQUESTED');

    const revised = await service.saveEntry(author, authorEntry.id, 2, {
      title: 'A reviewed article',
    });
    assert.equal(revised.status, 'DRAFT');
    assert.equal(revised.currentRevisionNumber, 3);

    const resubmitted = await service.submitForReview(author, authorEntry.id, 3);
    assert.equal(resubmitted.status, 'IN_REVIEW');

    const published = await service.publishEntry(editor, authorEntry.id, 3);
    assert.equal(published.status, 'PUBLISHED');
    assert.ok(published.publishedRevisionId);

    await assert.rejects(
      service.saveEntry(author, authorEntry.id, 3, { title: 'Edit while published' }),
      /unpublish this entry/i,
    );

    const withdrawn = await service.unpublishEntry(editor, authorEntry.id, 3);
    assert.equal(withdrawn.status, 'DRAFT');
    assert.equal(withdrawn.publishedRevisionId, null);

    const archived = await service.archiveEntry(editor, authorEntry.id, 3);
    assert.equal(archived.status, 'ARCHIVED');
    assert.ok(archived.archivedAt);

    await assert.rejects(
      service.saveEntry(author, authorEntry.id, 3, { title: 'After archive' }),
      /cannot be edited/i,
    );

    const auditEvents = await prisma.securityAuditEvent.findMany({
      where: { organizationId: tenant.organizationId, targetId: authorEntry.id },
    });
    assert.ok(auditEvents.some((event) => event.eventType === 'CUSTOMER.CONTENT_ENTRY_PUBLISHED'));
    assert.ok(auditEvents.some((event) => event.eventType === 'CUSTOMER.CONTENT_ENTRY_ARCHIVED'));
  });

  testCase('blocks cross-tenant reads and schema changes after entries exist', async () => {
    const tenantA = await createTenant('content-service-tenant-a');
    const tenantB = await createTenant('content-service-tenant-b');
    const editorA = await addMember(tenantA, 'content-editor-a', 'EDITOR');
    const typeA = await service.createContentType(editorA, {
      key: 'articles',
      displayName: 'Articles',
      fieldSchema: articleSchema,
    });
    const entryA = await service.createEntry(editorA, {
      contentTypeId: typeA.id,
      slug: 'tenant-a-entry',
      content: { title: 'Tenant A content' },
    });

    await assert.rejects(service.getEntry(tenantB.owner, entryA.id), /content entry not found/i);
    await assert.rejects(
      service.listEntryRevisions(tenantB.owner, entryA.id),
      /content entry not found/i,
    );
    await assert.rejects(
      service.getEntryRevision(tenantB.owner, entryA.id, 1),
      /content entry not found/i,
    );
    assert.equal((await service.listEntries(tenantB.owner)).total, 0);

    await assert.rejects(
      service.updateContentTypeSchema(editorA, typeA.id, 1, {
        fields: [
          ...articleSchema.fields,
          {
            key: 'category',
            label: 'Category',
            kind: 'short_text',
            required: false,
          },
        ],
      }),
      /explicit migration plan/i,
    );
  });

  testCase('allows schema evolution before entries and blocks archived content types', async () => {
    const tenant = await createTenant('content-service-schema');
    const editor = await addMember(tenant, 'content-schema-editor', 'EDITOR');
    const contentType = await service.createContentType(editor, {
      key: 'announcements',
      displayName: 'Announcements',
      fieldSchema: articleSchema,
    });
    const updated = await service.updateContentTypeSchema(editor, contentType.id, 1, {
      fields: [
        ...articleSchema.fields,
        {
          key: 'priority',
          label: 'Priority',
          kind: 'integer',
          required: false,
          min: 1,
          max: 5,
        },
      ],
    });
    assert.equal(updated.schemaVersion, 2);
    await assert.rejects(
      service.updateContentTypeSchema(editor, contentType.id, 1, articleSchema),
      /schema changed/i,
    );

    const entry = await service.createEntry(editor, {
      contentTypeId: contentType.id,
      slug: 'active-entry',
      content: { title: 'Still active' },
    });
    await assert.rejects(
      service.archiveContentType(editor, contentType.id),
      /archive all entries/i,
    );
    await service.archiveEntry(editor, entry.id, 1);
    await service.archiveContentType(editor, contentType.id);
    await assert.rejects(
      service.createEntry(editor, {
        contentTypeId: contentType.id,
        slug: 'blocked-entry',
        content: { title: 'Cannot create' },
      }),
      /content type not found/i,
    );
  });

  testCase('rolls back content writes when transactional audit recording fails', async () => {
    const tenant = await createTenant('content-service-audit-rollback');
    const editor = await addMember(tenant, 'content-audit-editor', 'EDITOR');
    const failingAudit = {
      record: async () => {
        throw new Error('audit sink unavailable');
      },
    };
    const failingService = new ContentAuthoringService(
      prisma,
      policy,
      sessionContext,
      failingAudit,
      schemaValidator,
    );

    await assert.rejects(
      failingService.createContentType(editor, {
        key: 'audit-rollback',
        displayName: 'Audit rollback',
        fieldSchema: articleSchema,
      }),
      /audit sink unavailable/i,
    );

    assert.equal(
      await prisma.contentType.count({
        where: { organizationId: tenant.organizationId, key: 'audit-rollback' },
      }),
      0,
    );
  });
});
