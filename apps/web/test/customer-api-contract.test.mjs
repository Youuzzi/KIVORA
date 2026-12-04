import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CustomerApiError,
  customerLogin,
  customerRequest,
  getCurrentOrganization,
  getCustomerSession,
} from '../lib/customer-api.ts';

describe('customer API request contract', () => {
  it('always uses the HttpOnly cookie session transport and disables caching and redirects', async (t) => {
    let request;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      request = { input, init };
      return new Response(JSON.stringify({ authenticated: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const result = await customerRequest('/auth/customer/session', {
      credentials: 'omit',
      cache: 'force-cache',
      redirect: 'follow',
    });

    assert.deepEqual(result, { authenticated: true });
    assert.equal(request.input, '/api/v1/auth/customer/session');
    assert.equal(request.init.credentials, 'include');
    assert.equal(request.init.cache, 'no-store');
    assert.equal(request.init.redirect, 'error');
    assert.equal(request.init.headers.get('Accept'), 'application/json');
  });

  it('sends login credentials only in the POST body and never exposes a bearer token', async (t) => {
    let request;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      request = { input, init };
      return new Response(JSON.stringify({
        authenticated: true,
        expiresAt: '2030-01-01T00:00:00.000Z',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const result = await customerLogin({
      organizationSlug: 'acme',
      email: 'owner@example.test',
      password: 'correct horse battery staple',
    });

    assert.equal(request.input, '/api/v1/auth/customer/login');
    assert.equal(request.init.method, 'POST');
    assert.equal(request.init.credentials, 'include');
    assert.equal(request.init.headers.get('Content-Type'), 'application/json');
    assert.deepEqual(JSON.parse(request.init.body), {
      organizationSlug: 'acme',
      email: 'owner@example.test',
      password: 'correct horse battery staple',
    });
    assert.deepEqual(result, {
      authenticated: true,
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    assert.equal('token' in result, false);
  });

  it('uses the minimal authenticated session and workspace-context endpoints', async (t) => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      requests.push({ input, init });
      return new Response(JSON.stringify({ authenticated: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await getCustomerSession();
    await getCurrentOrganization();

    assert.deepEqual(requests.map((request) => request.input), [
      '/api/v1/auth/customer/session',
      '/api/v1/organizations/current/context',
    ]);
    assert.ok(requests.every((request) => request.init.credentials === 'include'));
    assert.ok(requests.every((request) => request.init.cache === 'no-store'));
  });

  it('returns undefined for a successful no-content response', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));
    assert.equal(await customerRequest('/auth/customer/logout', { method: 'POST' }), undefined);
  });

  it('normalizes structured API errors and does not expose HTML proxy bodies', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(
      '<html>upstream failure</html>',
      { status: 502, headers: { 'Content-Type': 'text/html' } },
    ));

    await assert.rejects(
      customerRequest('/auth/customer/session'),
      (error) => {
        assert.ok(error instanceof CustomerApiError);
        assert.equal(error.status, 502);
        assert.equal(error.message, 'The workspace request could not be completed.');
        assert.equal(error.message.includes('upstream failure'), false);
        return true;
      },
    );
  });
});
