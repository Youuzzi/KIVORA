import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createContentEntry,
  createContentType,
  getContentEntry,
  getContentEntryRevision,
  listContentEntries,
  listContentEntryRevisions,
  listContentTypes,
  saveContentEntry,
  transitionContentEntry,
} from '../lib/content-api.ts';

describe('customer content API contract', () => {
  it('lists content entries with tenant-relative filters and pagination', async (t) => {
    let request;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      request = { input, init };
      return new Response(JSON.stringify({ items: [], page: 2, pageSize: 10, total: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const result = await listContentEntries({
      contentTypeId: 'type-123',
      status: 'DRAFT',
      page: 2,
      pageSize: 10,
    });

    assert.equal(
      request.input,
      '/api/v1/organizations/current/content-entries?contentTypeId=type-123&status=DRAFT&page=2&pageSize=10',
    );
    assert.equal(request.init.credentials, 'include');
    assert.equal(request.init.cache, 'no-store');
    assert.equal(result.page, 2);
  });

  it('lists and creates content types through the authenticated organization boundary', async (t) => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      requests.push({ input, init });
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await listContentTypes();
    await createContentType({
      key: 'articles',
      displayName: 'Articles',
      fieldSchema: { fields: [{ key: 'title', kind: 'short_text', required: true }] },
    });

    assert.equal(requests[0].input, '/api/v1/organizations/current/content-types');
    assert.equal(requests[0].init.method ?? 'GET', 'GET');
    assert.equal(requests[1].input, '/api/v1/organizations/current/content-types');
    assert.equal(requests[1].init.method, 'POST');
    assert.deepEqual(JSON.parse(requests[1].init.body), {
      key: 'articles',
      displayName: 'Articles',
      fieldSchema: { fields: [{ key: 'title', kind: 'short_text', required: true }] },
    });
  });

  it('keeps valid UUID entry identifiers inside the organization route', async (t) => {
    let request;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      request = { input, init };
      return new Response(JSON.stringify({ id: 'd9428888-122b-11e1-b85c-61cd3cbb3210' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await getContentEntry('d9428888-122b-11e1-b85c-61cd3cbb3210');
    assert.equal(
      request.input,
      '/api/v1/organizations/current/content-entries/d9428888-122b-11e1-b85c-61cd3cbb3210',
    );
    await assert.rejects(getContentEntry('entry/segment'), TypeError);
  });

  it('lists a tenant entry revision page without accepting tenant selectors', async (t) => {
    let request;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      request = { input, init };
      return new Response(JSON.stringify({
        items: [{ id: 'revision-1', revisionNumber: 2, schemaVersion: 1, createdAt: '2030-01-01T00:00:00.000Z' }],
        page: 2,
        pageSize: 5,
        total: 8,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const result = await listContentEntryRevisions(
      'd9428888-122b-11e1-b85c-61cd3cbb3210',
      2,
      5,
    );

    assert.equal(
      request.input,
      '/api/v1/organizations/current/content-entries/d9428888-122b-11e1-b85c-61cd3cbb3210/revisions?page=2&pageSize=5',
    );
    assert.equal(request.init.credentials, 'include');
    assert.equal(request.init.cache, 'no-store');
    assert.equal(result.total, 8);
  });

  it('fetches a single revision snapshot only when requested', async (t) => {
    let request;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      request = { input, init };
      return new Response(JSON.stringify({
        id: 'revision-2',
        revisionNumber: 2,
        schemaVersion: 1,
        createdAt: '2030-01-01T00:00:00.000Z',
        content: { title: 'Historical snapshot' },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const result = await getContentEntryRevision(
      'd9428888-122b-11e1-b85c-61cd3cbb3210',
      2,
    );

    assert.equal(
      request.input,
      '/api/v1/organizations/current/content-entries/d9428888-122b-11e1-b85c-61cd3cbb3210/revisions/2',
    );
    assert.equal(request.init.credentials, 'include');
    assert.equal(request.init.cache, 'no-store');
    assert.deepEqual(result.content, { title: 'Historical snapshot' });
  });

  it('creates entries and sends immutable revision preconditions on every write', async (t) => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      requests.push({ input, init });
      return new Response(JSON.stringify({ id: 'entry-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await createContentEntry({
      contentTypeId: 'type-1',
      slug: 'hello-world',
      content: { title: 'Hello' },
    });
    await saveContentEntry('entry-1', {
      expectedRevisionNumber: 3,
      content: { title: 'Updated' },
    });
    await transitionContentEntry('entry-1', 'submit-review', 4);

    assert.equal(requests[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(requests[0].init.body), {
      contentTypeId: 'type-1',
      slug: 'hello-world',
      content: { title: 'Hello' },
    });
    assert.equal(requests[1].init.method, 'PUT');
    assert.deepEqual(JSON.parse(requests[1].init.body), {
      expectedRevisionNumber: 3,
      content: { title: 'Updated' },
    });
    assert.equal(
      requests[2].input,
      '/api/v1/organizations/current/content-entries/entry-1/submit-review',
    );
    assert.equal(requests[2].init.method, 'POST');
    assert.deepEqual(JSON.parse(requests[2].init.body), {
      expectedRevisionNumber: 4,
    });
    assert.ok(requests.every((request) => request.init.credentials === 'include'));
    assert.ok(requests.every((request) => request.init.cache === 'no-store'));
  });
});
