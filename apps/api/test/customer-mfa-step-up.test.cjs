const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service.js');
const {
  CustomerMfaStepUpService,
} = require('../dist/modules/identity/customer-mfa-step-up.service.js');
const {
  CustomerSessionContextService,
} = require('../dist/modules/identity/customer-session-context.service.js');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');
const {
  createCustomerMfaStepUpToken,
  digestCustomerMfaStepUpToken,
  normalizeCustomerMfaStepUpAction,
} = require('../dist/modules/identity/customer-mfa-step-up.action.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 15000 }, fn);

describe('CUSTOMER MFA step-up consumption', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const sessionContext = new CustomerSessionContextService();
  const policy = new AuthorizationPolicyService();
  const service = new CustomerMfaStepUpService(sessionContext, policy, audit);
  const organizationLifecycle = new OrganizationLifecycleService(prisma, audit);

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  function digest() {
    return createHash('sha256').update(randomBytes(32)).digest('hex');
  }

  async function createCustomerContext(label) {
    const user = await prisma.user.create({
      data: {
        normalizedEmail: label + '-' + randomUUID() + '@example.test',
        emailVerifiedAt: new Date(),
      },
    });
    const organization = await organizationLifecycle.createOrganizationWithOwner({
      ownerUserId: user.id,
      slug: label + '-' + randomUUID(),
      displayName: label + ' Workspace',
    });
    const now = new Date();
    const session = await prisma.browserSession.create({
      data: {
        userId: user.id,
        principalDomain: 'CUSTOMER',
        organizationId: organization.organizationId,
        tokenDigest: digest(),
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
      organizationId: organization.organizationId,
      membershipId: organization.membershipId,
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

  async function createTargetMember(context, role = 'AUTHOR') {
    const user = await prisma.user.create({
      data: {
        normalizedEmail: 'target-' + randomUUID() + '@example.test',
        emailVerifiedAt: new Date(),
      },
    });
    const now = new Date();
    const membership = await prisma.organizationMembership.create({
      data: {
        organizationId: context.organizationId,
        userId: user.id,
        role,
        status: 'ACTIVE',
        createdAt: now,
        activatedAt: now,
      },
    });
    return { user, membership };
  }

  async function createEvidence(context, action) {
    const normalized = normalizeCustomerMfaStepUpAction(context.principal, action);
    const rawToken = createCustomerMfaStepUpToken();
    const tokenDigest = digestCustomerMfaStepUpToken(rawToken);
    const challenge = await prisma.customerWebAuthnChallenge.create({
      data: {
        userId: context.user.id,
        organizationId: context.organizationId,
        membershipId: context.membershipId,
        browserSessionId: context.session.id,
        principalDomain: 'CUSTOMER',
        ceremony: 'AUTHENTICATION',
        purpose: normalized.purpose,
        actionDigest: normalized.actionDigest,
        challengeDigest: digest(),
        expiresAt: new Date(Date.now() + 4 * 60 * 1000),
      },
    });
    await prisma.customerWebAuthnChallenge.update({
      where: { id: challenge.id },
      data: { consumedAt: new Date() },
    });
    const verifiedAt = new Date();
    const evidence = await prisma.customerMfaStepUpEvidence.create({
      data: {
        userId: context.user.id,
        organizationId: context.organizationId,
        membershipId: context.membershipId,
        browserSessionId: context.session.id,
        challengeId: challenge.id,
        purpose: normalized.purpose,
        actionDigest: normalized.actionDigest,
        tokenDigest,
        verifiedAt,
        expiresAt: new Date(verifiedAt.getTime() + 90 * 1000),
      },
    });

    return { evidence, rawToken, challenge };
  }

  async function consume(context, token, action) {
    return prisma.$transaction((transaction) =>
      service.consume(transaction, context.principal, token, action),
    );
  }

  testCase('consumes matching step-up evidence and audits the exact purpose', async () => {
    const context = await createCustomerContext('customer-stepup-success');
    const target = await createTargetMember(context);
    const action = {
      purpose: 'ROLE_ASSIGN',
      membershipId: target.membership.id,
      targetUserId: target.user.id,
      targetRole: 'EDITOR',
    };
    const { evidence, rawToken } = await createEvidence(context, action);

    assert.equal(await consume(context, rawToken, action), true);

    const stored = await prisma.customerMfaStepUpEvidence.findUniqueOrThrow({
      where: { id: evidence.id },
    });
    assert.ok(stored.consumedAt);
    const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
      where: {
        targetId: evidence.id,
        eventType: 'CUSTOMER.MFA_STEP_UP_CONSUMED.ROLE_ASSIGN',
        outcome: 'SUCCEEDED',
      },
    });
    assert.equal(auditEvent.sessionId, context.session.id);
    assert.equal(auditEvent.organizationId, context.organizationId);
  });

  testCase('denies replay and records a denial without consuming twice', async () => {
    const context = await createCustomerContext('customer-stepup-replay');
    const target = await createTargetMember(context);
    const action = {
      purpose: 'MEMBER_SUSPEND',
      membershipId: target.membership.id,
      targetUserId: target.user.id,
      targetRole: 'AUTHOR',
    };
    const { evidence, rawToken } = await createEvidence(context, action);

    assert.equal(await consume(context, rawToken, action), true);
    assert.equal(await consume(context, rawToken, action), false);

    const denial = await prisma.securityAuditEvent.findFirstOrThrow({
      where: {
        targetId: evidence.id,
        eventType: 'CUSTOMER.MFA_STEP_UP_DENIED.MEMBER_SUSPEND',
        outcome: 'DENIED',
      },
    });
    assert.equal(denial.reasonCode, 'MFA_STEP_UP_DENIED');
  });

  testCase('denies evidence when the canonical action or target role changes', async () => {
    const context = await createCustomerContext('customer-stepup-action');
    const target = await createTargetMember(context);
    const originalAction = {
      purpose: 'ROLE_ASSIGN',
      membershipId: target.membership.id,
      targetUserId: target.user.id,
      targetRole: 'EDITOR',
    };
    const changedAction = { ...originalAction, targetRole: 'AUTHOR' };
    const { evidence, rawToken } = await createEvidence(context, originalAction);

    assert.equal(await consume(context, rawToken, changedAction), false);
    const stored = await prisma.customerMfaStepUpEvidence.findUniqueOrThrow({
      where: { id: evidence.id },
    });
    assert.equal(stored.consumedAt, null);
  });

  testCase('denies evidence presented from a different customer session or tenant', async () => {
    const first = await createCustomerContext('customer-stepup-first');
    const second = await createCustomerContext('customer-stepup-second');
    const firstTarget = await createTargetMember(first);
    const secondTarget = await createTargetMember(second);
    const firstAction = {
      purpose: 'MEMBER_REMOVE',
      membershipId: firstTarget.membership.id,
      targetUserId: firstTarget.user.id,
      targetRole: 'AUTHOR',
    };
    const { evidence, rawToken } = await createEvidence(first, firstAction);
    const secondAction = {
      purpose: 'MEMBER_REMOVE',
      membershipId: secondTarget.membership.id,
      targetUserId: secondTarget.user.id,
      targetRole: 'AUTHOR',
    };

    assert.equal(await consume(second, rawToken, secondAction), false);
    const stored = await prisma.customerMfaStepUpEvidence.findUniqueOrThrow({
      where: { id: evidence.id },
    });
    assert.equal(stored.consumedAt, null);
  });

  testCase('does not consume evidence when the authorization policy denies the target role', async () => {
    const context = await createCustomerContext('customer-stepup-policy');
    const target = await createTargetMember(context);
    const action = {
      purpose: 'ROLE_ASSIGN',
      membershipId: target.membership.id,
      targetUserId: target.user.id,
      targetRole: 'OWNER',
    };
    const { evidence, rawToken } = await createEvidence(context, action);

    assert.equal(await consume(context, rawToken, action), false);
    const stored = await prisma.customerMfaStepUpEvidence.findUniqueOrThrow({
      where: { id: evidence.id },
    });
    assert.equal(stored.consumedAt, null);
  });

  testCase('denies evidence when the originating CUSTOMER session is revoked', async () => {
    const context = await createCustomerContext('customer-stepup-revoked');
    const action = {
      purpose: 'CREDENTIAL_REVOKE',
      credentialId: randomUUID(),
      credentialOwnerUserId: context.user.id,
    };
    const { evidence, rawToken } = await createEvidence(context, action);
    await prisma.browserSession.update({
      where: { id: context.session.id },
      data: { revokedAt: new Date(), revocationReason: 'SECURITY' },
    });

    assert.equal(await consume(context, rawToken, action), false);
    const stored = await prisma.customerMfaStepUpEvidence.findUniqueOrThrow({
      where: { id: evidence.id },
    });
    assert.equal(stored.consumedAt, null);
  });

  testCase('rolls evidence consumption and success audit back with the protected mutation', async () => {
    const context = await createCustomerContext('customer-stepup-rollback');
    const target = await createTargetMember(context);
    const action = {
      purpose: 'ROLE_ASSIGN',
      membershipId: target.membership.id,
      targetUserId: target.user.id,
      targetRole: 'EDITOR',
    };
    const { evidence, rawToken } = await createEvidence(context, action);

    await assert.rejects(
      prisma.$transaction(async (transaction) => {
        assert.equal(await service.consume(transaction, context.principal, rawToken, action), true);
        throw new Error('simulate protected mutation failure');
      }),
      /simulate protected mutation failure/,
    );

    const rolledBack = await prisma.customerMfaStepUpEvidence.findUniqueOrThrow({
      where: { id: evidence.id },
    });
    assert.equal(rolledBack.consumedAt, null);
    const rolledBackAudit = await prisma.securityAuditEvent.findFirst({
      where: {
        targetId: evidence.id,
        eventType: 'CUSTOMER.MFA_STEP_UP_CONSUMED.ROLE_ASSIGN',
      },
    });
    assert.equal(rolledBackAudit, null);

    assert.equal(await consume(context, rawToken, action), true);
  });

  testCase('serializes concurrent evidence consumption so only one transaction succeeds', async () => {
    const context = await createCustomerContext('customer-stepup-concurrent');
    const target = await createTargetMember(context);
    const action = {
      purpose: 'ROLE_ASSIGN',
      membershipId: target.membership.id,
      targetUserId: target.user.id,
      targetRole: 'EDITOR',
    };
    const { rawToken } = await createEvidence(context, action);

    const outcomes = await Promise.all([
      consume(context, rawToken, action),
      consume(context, rawToken, action),
    ]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    assert.equal(outcomes.filter((value) => !value).length, 1);
  });

  testCase('rejects malformed or non-canonical step-up tokens', async () => {
    const context = await createCustomerContext('cust-stepup-invalid');
    const target = await createTargetMember(context);
    const action = {
      purpose: 'ROLE_ASSIGN',
      membershipId: target.membership.id,
      targetUserId: target.user.id,
      targetRole: 'EDITOR',
    };

    assert.equal(await consume(context, 'not-a-step-up-token', action), false);
  });
});
