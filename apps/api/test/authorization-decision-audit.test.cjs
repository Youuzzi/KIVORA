const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  AuthorizationDecisionService,
} = require('../dist/modules/identity/authorization-decision.service.js');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ORGANIZATION_ID = '22222222-2222-4222-8222-222222222222';
const MEMBERSHIP_ID = '33333333-3333-4333-8333-333333333333';
const STAFF_ID = '44444444-4444-4444-8444-444444444444';
const testCase = (name, fn) => it(name, fn);

function customer(role = 'OWNER', overrides = {}) {
  return {
    domain: 'CUSTOMER',
    sessionPrincipalDomain: 'CUSTOMER',
    userId: USER_ID,
    organizationId: ORGANIZATION_ID,
    membershipId: MEMBERSHIP_ID,
    role,
    membershipStatus: 'ACTIVE',
    ...overrides,
  };
}

function platform(role = 'PLATFORM_ADMIN', overrides = {}) {
  return {
    domain: 'PLATFORM',
    sessionPrincipalDomain: 'PLATFORM',
    userId: USER_ID,
    staffIdentityId: STAFF_ID,
    role,
    staffStatus: 'ACTIVE',
    mfaVerified: true,
    ...overrides,
  };
}

function harness(options = {}) {
  const events = [];
  const transaction = { marker: 'caller-audit-transaction' };
  const audit = {
    async record(receivedTransaction, input) {
      assert.equal(receivedTransaction, transaction);
      if (options.auditError) {
        throw options.auditError;
      }
      events.push(input);
      return input;
    },
  };
  const prisma = {
    async $transaction(callback) {
      return callback(transaction);
    },
  };
  const policy = options.policy ?? new AuthorizationPolicyService();
  return {
    events,
    service: new AuthorizationDecisionService(prisma, audit, policy),
  };
}

describe('Authorization decision audit service', () => {
  testCase(
    'records an allowed customer permission with tenant and membership attribution',
    async () => {
      const { events, service } = harness();

      await service.authorizeCustomer(
        customer(),
        'organization.read',
        { organizationId: ORGANIZATION_ID },
        { requestId: 'req-customer-allow-01' },
      );

      assert.equal(events.length, 1);
      assert.equal(events[0].actorDomain, 'CUSTOMER');
      assert.equal(events[0].actorUserId, USER_ID);
      assert.equal(events[0].organizationId, ORGANIZATION_ID);
      assert.equal(events[0].targetType, 'CUSTOMER_MEMBERSHIP');
      assert.equal(events[0].targetId, MEMBERSHIP_ID);
      assert.equal(
        events[0].eventType,
        'AUTHORIZATION.CUSTOMER_PERMISSION_DECIDED',
      );
      assert.equal(events[0].outcome, 'SUCCEEDED');
      assert.equal(events[0].reasonCode, 'PERMISSION_ORGANIZATION_READ');
      assert.equal(events[0].requestId, 'req-customer-allow-01');
    },
  );

  testCase(
    'records a denied customer permission and preserves the policy denial',
    async () => {
      const { events, service } = harness();

      await assert.rejects(
        service.authorizeCustomer(
          customer('AUTHOR'),
          'member.remove',
          {
            organizationId: ORGANIZATION_ID,
            resourceOrganizationId: ORGANIZATION_ID,
            targetRole: 'EDITOR',
          },
        ),
        /not authorized/,
      );

      assert.equal(events.length, 1);
      assert.equal(events[0].outcome, 'DENIED');
      assert.equal(events[0].reasonCode, 'PERMISSION_MEMBER_REMOVE');
      assert.equal(events[0].actorDomain, 'CUSTOMER');
    },
  );

  testCase(
    'records platform authorization denials without crossing into customer context',
    async () => {
      const { events, service } = harness();

      await assert.rejects(
        service.authorizePlatform(
          platform('PLATFORM_SUPPORT'),
          'platform.billing.manage',
        ),
        /not authorized/,
      );

      assert.equal(events.length, 1);
      assert.equal(events[0].actorDomain, 'PLATFORM');
      assert.equal(events[0].actorStaffIdentityId, STAFF_ID);
      assert.equal(events[0].organizationId, undefined);
      assert.equal(events[0].targetType, 'PLATFORM_STAFF_IDENTITY');
      assert.equal(events[0].targetId, STAFF_ID);
      assert.equal(events[0].outcome, 'DENIED');
      assert.equal(
        events[0].reasonCode,
        'PERMISSION_PLATFORM_BILLING_MANAGE',
      );
    },
  );

  testCase(
    'does not fabricate a customer actor for a missing or cross-domain principal',
    async () => {
      const { events, service } = harness();

      await assert.rejects(
        service.authorizeCustomer(null, 'organization.read', {
          organizationId: ORGANIZATION_ID,
        }),
        /not authorized/,
      );
      await assert.rejects(
        service.authorizeCustomer(
          customer('OWNER', {
            domain: 'PLATFORM',
            sessionPrincipalDomain: 'PLATFORM',
          }),
          'organization.read',
          { organizationId: ORGANIZATION_ID },
        ),
        /not authorized/,
      );

      assert.equal(events.length, 0);
    },
  );

  testCase(
    'fails closed when the audit writer cannot persist an allowed decision',
    async () => {
      const { service } = harness({
        auditError: new Error('audit store unavailable'),
      });

      await assert.rejects(
        service.authorizeCustomer(customer(), 'organization.read', {
          organizationId: ORGANIZATION_ID,
        }),
        /audit store unavailable/,
      );
    },
  );

  testCase(
    'records unexpected policy evaluation errors as failed decisions',
    async () => {
      const policy = {
        authorizeCustomer() {
          throw new Error('unexpected policy failure');
        },
      };
      const { events, service } = harness({ policy });

      await assert.rejects(
        service.authorizeCustomer(customer(), 'organization.read', {
          organizationId: ORGANIZATION_ID,
        }),
        /unexpected policy failure/,
      );

      assert.equal(events.length, 1);
      assert.equal(events[0].outcome, 'FAILED');
      assert.equal(events[0].reasonCode, 'POLICY_EVALUATION_ERROR');
    },
  );
});
