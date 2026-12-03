const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  CUSTOMER_SESSION_COOKIE_NAME,
  CUSTOMER_SESSION_COOKIE_OPTIONS,
} = require('../dist/modules/identity/customer-session.guard.js');
const {
  CustomerAuthenticationController,
} = require('../dist/modules/identity/customer-authentication.controller.js');

const validToken = 'A'.repeat(43);
const expiresAt = new Date('2030-01-01T00:00:00.000Z');

function responseDouble() {
  return {
    cookies: [],
    cleared: [],
    headers: {},
    cookie(name, value, options) {
      this.cookies.push({ name, value, options });
    },
    clearCookie(name, options) {
      this.cleared.push({ name, options });
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
  };
}

function createController(overrides = {}) {
  const calls = { login: [], rotate: [], logout: [] };
  const issuance = {
    async login(input) {
      calls.login.push(input);
      return { sessionId: 'session-id', rawToken: validToken, expiresAt };
    },
  };
  const lifecycle = {
    async rotate(token, requestId) {
      calls.rotate.push({ token, requestId });
      return { sessionId: 'rotated-session', rawToken: 'B'.repeat(43), expiresAt };
    },
    async logout(token, requestId) {
      calls.logout.push({ token, requestId });
      return { revoked: true };
    },
  };
  const networks = {
    resolveClientNetwork(ip) {
      calls.clientIp = ip;
      return '203.0.113.0/24';
    },
  };
  return {
    controller: new CustomerAuthenticationController(
      overrides.issuance ?? issuance,
      overrides.lifecycle ?? lifecycle,
      networks,
    ),
    calls,
  };
}

describe('Customer authentication HTTP controller', () => {
  it('issues only the secure host cookie and never returns the raw token', async () => {
    const { controller, calls } = createController();
    const response = responseDouble();
    const result = await controller.login(
      {
        email: 'owner@example.test',
        password: 'correct horse battery staple',
        organizationSlug: 'acme',
      },
      { ip: '203.0.113.12', headers: { origin: 'http://localhost:3000' } },
      response,
    );

    assert.deepEqual(result, { authenticated: true, expiresAt: expiresAt.toISOString() });
    assert.equal(JSON.stringify(result).includes(validToken), false);
    assert.equal(calls.login.length, 1);
    assert.equal(calls.login[0].networkIdentifier, '203.0.113.0/24');
    assert.equal(calls.login[0].email, 'owner@example.test');
    assert.equal(calls.clientIp, '203.0.113.12');
    assert.equal(response.cookies.length, 1);
    assert.equal(response.cookies[0].name, CUSTOMER_SESSION_COOKIE_NAME);
    assert.equal(response.cookies[0].value, validToken);
    assert.deepEqual(response.cookies[0].options, {
      ...CUSTOMER_SESSION_COOKIE_OPTIONS,
      expires: expiresAt,
    });
    assert.equal(response.headers['Cache-Control'], 'no-store');
    assert.equal(response.headers.Pragma, 'no-cache');
  });

  it('fails closed when the trusted request IP is unavailable', async () => {
    const { controller, calls } = createController();
    const response = responseDouble();

    await assert.rejects(
      controller.login(
        { email: 'owner@example.test', password: 'secret', organizationSlug: 'acme' },
        { headers: { origin: 'http://localhost:3000' } },
        response,
      ),
      (error) => error.getStatus() === 503,
    );
    assert.equal(calls.login.length, 0);
    assert.equal(response.cookies.length, 0);
  });

  it('rejects login without an exact configured Origin before network or password work', async () => {
    const { controller, calls } = createController();
    const response = responseDouble();

    await assert.rejects(
      controller.login(
        { email: 'owner@example.test', password: 'secret', organizationSlug: 'acme' },
        { ip: '203.0.113.12', headers: { origin: 'https://attacker.example' } },
        response,
      ),
      (error) => error.getStatus() === 403,
    );
    assert.equal(calls.login.length, 0);
    assert.equal(calls.clientIp, undefined);
    assert.equal(response.cookies.length, 0);
  });

  it('rotates only the cookie token and replaces the cookie with the successor', async () => {
    const { controller, calls } = createController();
    const response = responseDouble();
    const result = await controller.rotate(
      {
        headers: { cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${validToken}` },
      },
      response,
    );

    assert.deepEqual(result, { authenticated: true, expiresAt: expiresAt.toISOString() });
    assert.equal(calls.rotate.length, 1);
    assert.equal(calls.rotate[0].token, validToken);
    assert.equal(response.cookies[0].value, 'B'.repeat(43));
    assert.equal(response.headers['Cache-Control'], 'no-store');
  });

  it('revokes and clears the cookie on logout', async () => {
    const { controller, calls } = createController();
    const response = responseDouble();
    const result = await controller.logout(
      {
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${validToken}`,
        },
      },
      response,
    );

    assert.deepEqual(result, { authenticated: false });
    assert.equal(calls.logout.length, 1);
    assert.equal(calls.logout[0].token, validToken);
    assert.equal(response.cleared.length, 1);
    assert.equal(response.cleared[0].name, CUSTOMER_SESSION_COOKIE_NAME);
    assert.deepEqual(response.cleared[0].options, CUSTOMER_SESSION_COOKIE_OPTIONS);
  });

  it('clears malformed or missing cookies on logout without revealing session state', async () => {
    const { controller, calls } = createController();
    const response = responseDouble();
    const result = await controller.logout(
      { headers: { origin: 'http://localhost:3000', cookie: 'other=value' } },
      response,
    );

    assert.deepEqual(result, { authenticated: false });
    assert.equal(calls.logout.length, 0);
    assert.equal(response.cleared.length, 1);
  });

  it('rejects logout from an untrusted origin without clearing or revoking', async () => {
    const { controller, calls } = createController();
    const response = responseDouble();

    await assert.rejects(
      controller.logout(
        {
          headers: {
            origin: 'https://attacker.example',
            cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${validToken}`,
          },
        },
        response,
      ),
      (error) => error.getStatus() === 403,
    );
    assert.equal(calls.logout.length, 0);
    assert.equal(response.cleared.length, 0);
  });
});
