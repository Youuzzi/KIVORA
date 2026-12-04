const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { json } = require('express');
const { ValidationPipe } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { PrismaClient } = require('@prisma/client');
const { AppModule } = require('../dist/app.module.js');
const { OrganizationLifecycleService } = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const ORIGIN = 'http://localhost:3000';
const COOKIE_NAME = '__Host-kivora_customer_session';
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('CUSTOMER workspace HTTP E2E', { timeout: 240000 }, () => {
  const prisma = new PrismaClient();
  const organizationLifecycle = new OrganizationLifecycleService(prisma, new SecurityAuditService());
  let app;
  let baseUrl;
  let tenantA;
  let tenantB;
  let authorA;
  let ownerEntryA;

  async function createUser(label) {
    return prisma.user.create({
      data: {
        normalizedEmail: `${label}-${randomUUID()}@example.test`,
        emailVerifiedAt: new Date(),
      },
    });
  }

  async function createSession(userId, organizationId, membershipId, role) {
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    await prisma.browserSession.create({
      data: {
        userId,
        principalDomain: 'CUSTOMER',
        organizationId,
        tokenDigest: createHash('sha256').update(token).digest('hex'),
        idleExpiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(now.getTime() + 8 * 60 * 60 * 1000),
        assuranceLevel: 'PASSWORD',
        createdAt: now,
        lastSeenAt: now,
      },
    });
    return { token, cookie: `${COOKIE_NAME}=${token}` };
  }

  async function createTenant(label) {
    const user = await createUser(label);
    const organization = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: user.id,
      slug: `${label}-${randomUUID().slice(0, 8)}`,
      displayName: `${label} Workspace`,
    });
    const session = await createSession(
      user.id,
      organization.organizationId,
      organization.membershipId,
      'OWNER',
    );
    return {
      userId: user.id,
      organizationId: organization.organizationId,
      membershipId: organization.membershipId,
      session,
    };
  }

  async function request(path, session, options = {}) {
    const headers = new Headers(options.headers);
    if (session) headers.set('Cookie', session.cookie);
    if (options.method && options.method !== 'GET') headers.set('Origin', ORIGIN);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch(new URL(`/api/v1${path}`, baseUrl), {
      ...options,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  }

  before(async () => {
    await prisma.$connect();
    app = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
    app.use(json({ limit: '300kb' }));
    app.setGlobalPrefix('api/v1');
    app.enableCors({ origin: [ORIGIN], credentials: true });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();

    tenantA = await createTenant('http-e2e-a');
    tenantB = await createTenant('http-e2e-b');

    const authorUser = await createUser('http-e2e-author');
    const membership = await prisma.organizationMembership.create({
      data: {
        organizationId: tenantA.organizationId,
        userId: authorUser.id,
        role: 'AUTHOR',
        status: 'ACTIVE',
      },
    });
    authorA = await createSession(
      authorUser.id,
      tenantA.organizationId,
      membership.id,
      'AUTHOR',
    );
  });

  after(async () => {
    if (app) await app.close();
    await prisma.$disconnect();
  });

  it('rejects workspace session and content access without the CUSTOMER cookie', async () => {
    const session = await request('/auth/customer/session', null);
    assert.equal(session.status, 401);
    const content = await request('/organizations/current/content-entries', null);
    assert.equal(content.status, 401);
  });

  it('resolves the authenticated session and tenant context from the cookie only', async () => {
    const sessionResponse = await request('/auth/customer/session', tenantA.session);
    assert.equal(sessionResponse.status, 200);
    const session = await sessionResponse.json();
    assert.equal(session.authenticated, true);
    assert.equal(session.organizationId, tenantA.organizationId);
    assert.equal(session.role, 'OWNER');

    const contextResponse = await request('/organizations/current/context', tenantA.session);
    assert.equal(contextResponse.status, 200);
    const context = await contextResponse.json();
    assert.equal(context.id, tenantA.organizationId);
    assert.match(context.slug, /^http-e2e-a-/);
    assert.equal(context.displayName, 'http-e2e-a Workspace');
  });

  it('creates content and reads bounded revision history through real HTTP routes', async () => {
    const typeResponse = await request('/organizations/current/content-types', tenantA.session, {
      method: 'POST',
      body: {
        key: 'articles',
        displayName: 'Articles',
        fieldSchema: {
          fields: [
            { key: 'title', label: 'Title', kind: 'short_text', required: true, minLength: 3 },
          ],
        },
      },
    });
    assert.equal(typeResponse.status, 201);
    const contentType = await typeResponse.json();

    const entryResponse = await request('/organizations/current/content-entries', tenantA.session, {
      method: 'POST',
      body: {
        contentTypeId: contentType.id,
        slug: 'http-e2e-owner-entry',
        content: { title: 'Owner entry' },
      },
    });
    assert.equal(entryResponse.status, 201);
    const entry = await entryResponse.json();
    ownerEntryA = entry;

    const historyResponse = await request(
      `/organizations/current/content-entries/${entry.id}/revisions?page=1&pageSize=10`,
      tenantA.session,
    );
    assert.equal(historyResponse.status, 200);
    const history = await historyResponse.json();
    assert.equal(history.total, 1);
    assert.equal(history.items[0].revisionNumber, 1);
    assert.equal('content' in history.items[0], false);

    const snapshotResponse = await request(
      `/organizations/current/content-entries/${entry.id}/revisions/1`,
      tenantA.session,
    );
    assert.equal(snapshotResponse.status, 200);
    const snapshot = await snapshotResponse.json();
    assert.equal(snapshot.content.title, 'Owner entry');
    assert.match(snapshotResponse.headers.get('cache-control') ?? '', /private, no-store/);
  });

  it('enforces AUTHOR ownership and tenant isolation at the HTTP boundary', async () => {
    const ownerTypes = await request('/organizations/current/content-types', tenantA.session);
    assert.equal(ownerTypes.status, 200);
    const types = await ownerTypes.json();

    const authorEntryResponse = await request(
      '/organizations/current/content-entries',
      authorA,
      {
        method: 'POST',
        body: {
          contentTypeId: types[0].id,
          slug: 'http-e2e-author-entry',
          content: { title: 'Author entry' },
        },
      },
    );
    assert.equal(authorEntryResponse.status, 201);
    const authorEntry = await authorEntryResponse.json();

    const authorOwnEntryRead = await request(
      `/organizations/current/content-entries/${authorEntry.id}`,
      authorA,
    );
    assert.equal(authorOwnEntryRead.status, 200);

    const authorOtherEntryRead = await request(
      `/organizations/current/content-entries/${ownerEntryA.id}`,
      authorA,
    );
    assert.equal(authorOtherEntryRead.status, 404);

    const tenantBRead = await request(
      `/organizations/current/content-entries/${authorEntry.id}`,
      tenantB.session,
    );
    assert.equal(tenantBRead.status, 404);

    const tenantBHistory = await request(
      `/organizations/current/content-entries/${authorEntry.id}/revisions`,
      tenantB.session,
    );
    assert.equal(tenantBHistory.status, 404);
  });

  it('revokes a CUSTOMER session through HTTP logout and rejects its next request', async () => {
    const logout = await request('/auth/customer/logout', tenantA.session, { method: 'POST' });
    assert.equal(logout.status, 200);
    assert.deepEqual(await logout.json(), { authenticated: false });

    const afterLogout = await request('/auth/customer/session', tenantA.session);
    assert.equal(afterLogout.status, 401);
  });
});
