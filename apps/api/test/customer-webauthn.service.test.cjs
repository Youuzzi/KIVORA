const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');
const {
  CustomerMfaStepUpService,
} = require('../dist/modules/identity/customer-mfa-step-up.service.js');
const {
  CustomerSessionContextService,
} = require('../dist/modules/identity/customer-session-context.service.js');
const {
  CustomerWebAuthnConfiguration,
} = require('../dist/modules/identity/customer-webauthn.configuration.js');
const {
  CustomerWebAuthnService,
} = require('../dist/modules/identity/customer-webauthn.service.js');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');
const {
  digestCustomerMfaStepUpToken,
} = require('../dist/modules/identity/customer-mfa-step-up.action.js');

const databaseUrl = process.env.DATABASE_URL;
const RP_ID = 'customer.kivora.test';
const ORIGIN = 'https://customer.kivora.test';
const testCase = (name, fn) => it(name, { timeout: 30000 }, fn);

describe('CUSTOMER WebAuthn orchestration', { skip: !databaseUrl, timeout: 180000 }, () => {
  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const policy = new AuthorizationPolicyService();
  const sessionContext = new CustomerSessionContextService();
  const configuration = new CustomerWebAuthnConfiguration();
  const organizationLifecycle = new OrganizationLifecycleService(prisma, audit);
  const verifier = {
    async verifyAuthentication(response, challengeDigest, expectedUserHandle, credential) {
      assert.equal(response.id, credential.credentialId);
      assert.match(challengeDigest, /^[0-9a-f]{64}$/);
      assert.match(expectedUserHandle, /^[A-Za-z0-9_-]{43}$/);
      return {
        newCounter: response.testCounter,
        credentialDeviceType: 'singleDevice',
        backedUp: false,
      };
    },
  };
  const service = new CustomerWebAuthnService(
    prisma,
    policy,
    audit,
    configuration,
    sessionContext,
    verifier,
  );
  const stepUp = new CustomerMfaStepUpService(sessionContext, policy, audit);
  const originalEnvironment = {
    rpId: process.env.KIVORA_CUSTOMER_WEBAUTHN_RP_ID,
    rpName: process.env.KIVORA_CUSTOMER_WEBAUTHN_RP_NAME,
    origins: process.env.KIVORA_CUSTOMER_WEBAUTHN_ALLOWED_ORIGINS,
  };

  before(async () => {
    process.env.KIVORA_CUSTOMER_WEBAUTHN_RP_ID = RP_ID;
    process.env.KIVORA_CUSTOMER_WEBAUTHN_RP_NAME = 'KIVORA';
    process.env.KIVORA_CUSTOMER_WEBAUTHN_ALLOWED_ORIGINS = ORIGIN;
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
    if (originalEnvironment.rpId === undefined) {
      delete process.env.KIVORA_CUSTOMER_WEBAUTHN_RP_ID;
    } else {
      process.env.KIVORA_CUSTOMER_WEBAUTHN_RP_ID = originalEnvironment.rpId;
    }
    if (originalEnvironment.rpName === undefined) {
      delete process.env.KIVORA_CUSTOMER_WEBAUTHN_RP_NAME;
    } else {
      process.env.KIVORA_CUSTOMER_WEBAUTHN_RP_NAME = originalEnvironment.rpName;
    }
    if (originalEnvironment.origins === undefined) {
      delete process.env.KIVORA_CUSTOMER_WEBAUTHN_ALLOWED_ORIGINS;
    } else {
      process.env.KIVORA_CUSTOMER_WEBAUTHN_ALLOWED_ORIGINS = originalEnvironment.origins;
    }
  });

  async function createPrincipal(label = 'customer-webauthn') {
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
    const now = new Date();
    const session = await prisma.browserSession.create({
      data: {
        userId: user.id,
        principalDomain: 'CUSTOMER',
        organizationId: organization.organizationId,
        tokenDigest: createHash('sha256').update(randomBytes(32)).digest('hex'),
        createdAt: now,
        lastSeenAt: now,
        idleExpiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(now.getTime() + 8 * 60 * 60 * 1000),
        assuranceLevel: 'PASSWORD',
        assuranceAt: null,
      },
    });

    return {
      user,
      session,
      principal: {
        domain: 'CUSTOMER',
        sessionPrincipalDomain: 'CUSTOMER',
        userId: user.id,
        organizationId: organization.organizationId,
        membershipId: organization.membershipId,
        sessionId: session.id,
        role: 'OWNER',
        membershipStatus: 'ACTIVE',
      },
    };
  }

  async function createCredential(context, signCount = 0n) {
    return prisma.customerWebAuthnCredential.create({
      data: {
        userId: context.user.id,
        credentialId: randomBytes(32).toString('base64url'),
        publicKey: Buffer.from([0xa1, 0x01, 0x26, 0x03, 0x21]),
        signCount,
        credentialDeviceType: 'singleDevice',
        backedUp: false,
        transports: ['internal'],
      },
    });
  }

  function action(userId) {
    return {
      purpose: 'CREDENTIAL_CREATE',
      credentialOwnerUserId: userId,
    };
  }

  function response(credential, testCounter = 1) {
    return {
      id: credential.credentialId,
      rawId: credential.credentialId,
      type: 'public-key',
      response: { userHandle: null },
      clientExtensionResults: {},
      testCounter,
    };
  }

  testCase('accepts the configured CUSTOMER relying-party hostname and origin', () => {
    assert.deepEqual(configuration.getSettings(), {
      rpName: 'KIVORA',
      rpId: RP_ID,
      allowedOrigins: [ORIGIN],
    });
  });

  testCase(
    'creates a session-bound authentication challenge with a digest-only purpose binding',
    async () => {
      const context = await createPrincipal('customer-webauthn-begin');
      const credential = await createCredential(context);
      const started = await service.beginAuthentication(context.principal, action(context.user.id));
      const challenge = await prisma.customerWebAuthnChallenge.findUniqueOrThrow({
        where: { id: started.challengeId },
      });

      assert.equal(started.options.rpId, RP_ID);
      assert.equal(started.options.userVerification, 'required');
      assert.deepEqual(
        started.options.allowCredentials.map((item) => item.id),
        [credential.credentialId],
      );
      assert.equal(challenge.userId, context.user.id);
      assert.equal(challenge.organizationId, context.principal.organizationId);
      assert.equal(challenge.membershipId, context.principal.membershipId);
      assert.equal(challenge.browserSessionId, context.session.id);
      assert.equal(challenge.ceremony, 'AUTHENTICATION');
      assert.equal(challenge.purpose, 'CREDENTIAL_CREATE');
      assert.match(challenge.challengeDigest, /^[0-9a-f]{64}$/);
      assert.equal(challenge.challengeDigest.includes(started.options.challenge), false);
      assert.ok(challenge.expiresAt.getTime() - Date.now() <= 5 * 60 * 1000);
      assert.equal(challenge.consumedAt, null);
    },
  );

  testCase(
    'verifies an assertion, updates the credential, and issues opaque one-time evidence',
    async () => {
      const context = await createPrincipal('customer-webauthn-success');
      const credential = await createCredential(context);
      const actionInput = action(context.user.id);
      const started = await service.beginAuthentication(context.principal, actionInput);

      const issued = await service.completeAuthentication(
        context.principal,
        started.challengeId,
        actionInput,
        response(credential, 1),
      );
      const storedCredential = await prisma.customerWebAuthnCredential.findUniqueOrThrow({
        where: { id: credential.id },
      });
      const challenge = await prisma.customerWebAuthnChallenge.findUniqueOrThrow({
        where: { id: started.challengeId },
      });
      const evidence = await prisma.customerMfaStepUpEvidence.findUniqueOrThrow({
        where: { challengeId: started.challengeId },
      });
      const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
        where: {
          eventType: 'CUSTOMER.MFA_STEP_UP_ISSUED',
          targetId: evidence.id,
        },
      });

      assert.match(issued.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(issued.purpose, 'CREDENTIAL_CREATE');
      assert.ok(issued.expiresAt > Date.now());
      assert.ok(challenge.consumedAt);
      assert.equal(storedCredential.signCount, 1n);
      assert.ok(storedCredential.lastUsedAt);
      assert.equal(evidence.tokenDigest, digestCustomerMfaStepUpToken(issued.token));
      assert.notEqual(evidence.tokenDigest, issued.token);
      assert.equal(evidence.purpose, 'CREDENTIAL_CREATE');
      assert.equal(evidence.browserSessionId, context.session.id);
      assert.equal(auditEvent.metadata.mfaPurpose, 'CREDENTIAL_CREATE');

      const consumed = await prisma.$transaction((transaction) =>
        stepUp.consume(transaction, context.principal, issued.token, actionInput),
      );
      assert.equal(consumed, true);

      const replay = await prisma.$transaction((transaction) =>
        stepUp.consume(transaction, context.principal, issued.token, actionInput),
      );
      assert.equal(replay, false);
    },
  );

  testCase('rejects a second completion after the challenge has been consumed', async () => {
    const context = await createPrincipal('customer-webauthn-replay');
    const credential = await createCredential(context);
    const actionInput = action(context.user.id);
    const started = await service.beginAuthentication(context.principal, actionInput);

    await service.completeAuthentication(
      context.principal,
      started.challengeId,
      actionInput,
      response(credential, 1),
    );

    await assert.rejects(
      service.completeAuthentication(
        context.principal,
        started.challengeId,
        actionInput,
        response(credential, 2),
      ),
      /challenge is invalid or unavailable/i,
    );
  });

  testCase('rejects assertion counters that roll back', async () => {
    const context = await createPrincipal('customer-webauthn-counter');
    const credential = await createCredential(context, 2n);
    const actionInput = action(context.user.id);
    const started = await service.beginAuthentication(context.principal, actionInput);

    await assert.rejects(
      service.completeAuthentication(
        context.principal,
        started.challengeId,
        actionInput,
        response(credential, 1),
      ),
      /could not be verified/i,
    );

    const stored = await prisma.customerWebAuthnCredential.findUniqueOrThrow({
      where: { id: credential.id },
    });
    assert.equal(stored.signCount, 2n);
    assert.equal(
      await prisma.customerMfaStepUpEvidence.count({
        where: { challengeId: started.challengeId },
      }),
      0,
    );
  });

  testCase('requires an active passkey before issuing an authentication challenge', async () => {
    const context = await createPrincipal('customer-webauthn-no-credential');

    await assert.rejects(
      service.beginAuthentication(context.principal, action(context.user.id)),
      /no active CUSTOMER passkey/i,
    );
  });
});
