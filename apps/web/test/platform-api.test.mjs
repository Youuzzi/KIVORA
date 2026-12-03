import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlatformApiError, platformRequest } from '../lib/platform-api.ts';

test('rejects paths outside the Platform API namespace before fetch', async () => {
  await assert.rejects(platformRequest('/api/customer/profile'), TypeError);
  await assert.rejects(platformRequest('/api/platform/../admin'), TypeError);
  await assert.rejects(platformRequest('/api/platform/%2e%2e/admin'), TypeError);
  await assert.rejects(platformRequest('/api/platform/%2f..%2fadmin'), TypeError);
  await assert.rejects(platformRequest('//attacker.example/api/platform'), TypeError);
  await assert.rejects(platformRequest('/api/platform/resource#fragment'), TypeError);
});

test('sends same-origin, non-cacheable Platform requests without bearer tokens', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async () =>
    new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );

  const result = await platformRequest<{ items: unknown[] }>('/api/platform/tenants?page=1', {
    method: 'GET',
  });

  assert.deepEqual(result, { items: [] });
  assert.equal(fetch.mock.calls.length, 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, '/api/platform/tenants?page=1');
  assert.equal(init?.credentials, 'same-origin');
  assert.equal(init?.cache, 'no-store');
  assert.equal(init?.redirect, 'error');
  assert.equal(new Headers(init?.headers).get('X-Kivora-Principal-Domain'), 'PLATFORM');
  assert.equal(new Headers(init?.headers).get('Authorization'), null);
});

test('normalizes safe API error responses', async (context) => {
  context.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        JSON.stringify({
          code: 'FORBIDDEN',
          message: 'Platform permission denied.',
          requestId: 'req-platform-123',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      ),
  );

  await assert.rejects(
    platformRequest('/api/platform/staff'),
    (error: unknown) => {
      assert.ok(error instanceof PlatformApiError);
      assert.equal(error.status, 403);
      assert.equal(error.code, 'FORBIDDEN');
      assert.equal(error.requestId, 'req-platform-123');
      return true;
    },
  );
});

test('returns undefined for successful no-content responses', async (context) => {
  context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));

  assert.equal(await platformRequest<void>('/api/platform/staff/current'), undefined);
});
