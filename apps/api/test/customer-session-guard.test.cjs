const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  CUSTOMER_SESSION_COOKIE_NAME,
  CustomerSessionGuard,
} = require('../dist/modules/identity/customer-session.guard.js');

const rawToken = 'A'.repeat(43);
const principal = {
  domain: 'CUSTOMER',
  sessionPrincipalDomain: 'CUSTOMER',
  userId: 'user-id',
  organizationId: 'organization-id',
  membershipId: 'membership-id',
  role: 'OWNER',
  membershipStatus: 'ACTIVE',
};

function requestContext(request) {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  };
}

function createGuard(resolveCustomer = async () => principal) {
  const sessions = { resolveCustomer };
  return new CustomerSessionGuard(sessions);
}

describe('Customer session HTTP guard', () => {
  it('resolves the customer principal from the host-only session cookie', async () => {
    const guard = createGuard();
    const request = {
      method: 'GET',
      headers: {
        cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${rawToken}`,
      },
    };

    assert.equal(await guard.canActivate(requestContext(request)), true);
    assert.deepEqual(request.customerPrincipal, principal);
  });

  it('requires a trusted Origin for state-changing browser requests', async () => {
    const guard = createGuard();
    const request = {
      method: 'POST',
      headers: {
        cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${rawToken}`,
      },
    };

    await assert.rejects(
      guard.canActivate(requestContext(request)),
      (error) => error.getStatus() === 403,
    );
  });

  it('rejects an untrusted Origin before resolving the session', async () => {
    let resolverCalled = false;
    const guard = createGuard(async () => {
      resolverCalled = true;
      return principal;
    });
    const request = {
      method: 'POST',
      headers: {
        origin: 'https://attacker.example',
        cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${rawToken}`,
      },
    };

    await assert.rejects(
      guard.canActivate(requestContext(request)),
      (error) => error.getStatus() === 403,
    );
    assert.equal(resolverCalled, false);
  });

  it('accepts a configured Origin for a state-changing request', async () => {
    const guard = createGuard();
    const request = {
      method: 'PATCH',
      headers: {
        origin: 'http://localhost:3000',
        cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${rawToken}`,
      },
    };

    assert.equal(await guard.canActivate(requestContext(request)), true);
    assert.deepEqual(request.customerPrincipal, principal);
  });

  it('rejects missing, malformed, and duplicate session cookies', async () => {
    const guard = createGuard();
    const requests = [
      { method: 'GET', headers: {} },
      {
        method: 'GET',
        headers: { cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=invalid` },
      },
      {
        method: 'GET',
        headers: {
          cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${rawToken}; ${CUSTOMER_SESSION_COOKIE_NAME}=${rawToken}`,
        },
      },
    ];

    for (const request of requests) {
      await assert.rejects(
        guard.canActivate(requestContext(request)),
        (error) => error.getStatus() === 401,
      );
    }
  });

  it('fails closed if the resolver returns a non-customer principal', async () => {
    const guard = createGuard(async () => ({
      ...principal,
      domain: 'PLATFORM',
      sessionPrincipalDomain: 'PLATFORM',
    }));
    const request = {
      method: 'GET',
      headers: {
        cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${rawToken}`,
      },
    };

    await assert.rejects(
      guard.canActivate(requestContext(request)),
      (error) => error.getStatus() === 401,
    );
  });

  it('uses only the customer session cookie and never a bearer token', async () => {
    const guard = createGuard();
    const request = {
      method: 'GET',
      headers: {
        authorization: `Bearer ${rawToken}`,
      },
    };

    await assert.rejects(
      guard.canActivate(requestContext(request)),
      (error) => error.getStatus() === 401,
    );
  });
});
