const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');
const {
  PlatformMfaStepUpService,
} = require('../dist/modules/identity/platform-mfa-step-up.service.js');
const {
  PlatformSessionContextService,
} = require('../dist/modules/identity/platform-session-context.service.js');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');
const {
  digestPlatformMfaStepUpAction,
  digestPlatformMfaStepUpToken,
} = require('../dist/modules/identity/platform-mfa-step-up.action.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 30000 }, fn);

describe(
  'Purpose-bound platform MFA step-up service',
  { skip: !databaseUrl, timeout: 180000 },
  () => {
    const prisma = new PrismaClient();
    const audit = new SecurityAuditService();
    const stepUp = new PlatformMfaStepUpService(
      audit,
      new PlatformSessionContextService(),
      new AuthorizationPolicyService(),
    );

    before(async () => {
      await prisma.$connect();
    });

    after(async () => {
      await prisma.$disconnect();
    });

    async function createPrincipal(label = 'mfa-step-up') {
      const user = await prisma.user.create({
        data: { normalizedEmail: `${label}-${randomUUID()}@example.test` },
      });
      const staff = await prisma.platformStaffIdentity.create({
        data: { userId: user.id, status: 'ACTIVE', activatedAt: new Date() },
      });
      const governorUser = await prisma.user.create({
        data: { normalizedEmail: `${label}-governor-${randomUUID()}@example.test` },
      });
      const governor = await prisma.platformStaffIdentity.create({
        data: { userId: governorUser.id, status: 'ACTIVE', activatedAt: new Date() },
      });
      await prisma.platformRoleAssignment.create({
        data: {
          staffIdentityId: governor.id,
          role: 'PLATFORM_OWNER',
          assignedByStaffIdentityId: staff.id,
          assignmentReason: 'MFA step-up test governance fixture',
        },
      });
      await prisma.platformRoleAssignment.create({
        data: {
          staffIdentityId: staff.id,
          role: 'PLATFORM_SUPPORT',
          assignedByStaffIdentityId: governor.id,
          assignmentReason: 'MFA step-up test principal fixture',
        },
      });

      const now = Date.now();
      const session = await prisma.browserSession.create({
        data: {
          userId: user.id,
          principalDomain: 'PLATFORM',
          platformStaffIdentityId: staff.id,
          tokenDigest: createHash('sha256').update(randomBytes(32)).digest('hex'),
          idleExpiresAt: new Date(now + 30 * 60 * 1000),
          absoluteExpiresAt: new Date(now + 8 * 60 * 60 * 1000),
          assuranceLevel: 'MFA_WEBAUTHN',
          assuranceAt: new Date(now - 1000),
        },
      });

      return {
        user,
        staff,
        governorUser,
        governor,
        session,
        principal: {
          domain: 'PLATFORM',
          sessionPrincipalDomain: 'PLATFORM',
          userId: user.id,
          staffIdentityId: staff.id,
          sessionId: session.id,
          role: 'PLATFORM_SUPPORT',
          staffStatus: 'ACTIVE',
          mfaVerified: true,
        },
      };
    }

    function requestAction() {
      return {
        purpose: 'SUPPORT_GRANT_REQUEST',
        organizationId: randomUUID(),
        caseReference: `CASE-${randomUUID()}`,
        reason: 'Investigate the documented customer support issue',
        durationMinutes: 30,
      };
    }

    async function issueEvidence(identity, action, ttlMs = 2 * 60 * 1000) {
      const token = randomBytes(32).toString('base64url');
      const tokenDigest = digestPlatformMfaStepUpToken(token);
      const actionDigest = digestPlatformMfaStepUpAction(action);
      const challengeClock = await prisma.$queryRaw`SELECT clock_timestamp() AS "database_now"`;
      const challengeCreatedAt = challengeClock[0].database_now;
      const challenge = await prisma.platformWebAuthnChallenge.create({
        data: {
          staffIdentityId: identity.staff.id,
          browserSessionId: identity.session.id,
          ceremony: 'AUTHENTICATION',
          purpose: action.purpose,
          actionDigest,
          challengeDigest: randomBytes(32).toString('hex'),
          expiresAt: new Date(challengeCreatedAt.getTime() + 4 * 60 * 1000),
        },
      });
      const verifiedClock = await prisma.$queryRaw`SELECT clock_timestamp() AS "database_now"`;
      const verifiedAt = verifiedClock[0].database_now;
      await prisma.platformWebAuthnChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: verifiedAt },
      });
      const evidence = await prisma.platformMfaStepUpEvidence.create({
        data: {
          staffIdentityId: identity.staff.id,
          browserSessionId: identity.session.id,
          challengeId: challenge.id,
          purpose: action.purpose,
          actionDigest,
          tokenDigest,
          verifiedAt,
          expiresAt: new Date(verifiedAt.getTime() + ttlMs),
        },
      });
      return { token, evidence, actionDigest };
    }

    async function consume(identity, token, action, targetService = stepUp) {
      return prisma.$transaction((transaction) =>
        targetService.consume(transaction, identity.principal, token, action),
      );
    }

    testCase(
      'consumes evidence once for the exact session, purpose, and action digest',
      async () => {
        const identity = await createPrincipal('mfa-step-up-valid');
        const action = requestAction();
        const issued = await issueEvidence(identity, action);

        assert.equal(await consume(identity, issued.token, action), true);

        const stored = await prisma.platformMfaStepUpEvidence.findUniqueOrThrow({
          where: { id: issued.evidence.id },
        });
        assert.ok(stored.consumedAt);
        assert.equal(stored.tokenDigest, digestPlatformMfaStepUpToken(issued.token));
        assert.notEqual(stored.tokenDigest, issued.token);

        const event = await prisma.securityAuditEvent.findFirstOrThrow({
          where: {
            eventType: 'PLATFORM.MFA_STEP_UP_CONSUMED',
            targetId: issued.evidence.id,
          },
        });
        assert.equal(event.sessionId, identity.session.id);
        assert.equal(event.metadata.mfaPurpose, action.purpose);
        assert.equal(event.metadata.authMethod, 'WEBAUTHN');
      },
    );

    testCase(
      'denies a changed purpose or action without consuming the valid evidence',
      async () => {
        const identity = await createPrincipal('mfa-step-up-action-mismatch');
        const action = requestAction();
        const issued = await issueEvidence(identity, action);
        const changedAction = { ...action, reason: 'A different reason after MFA' };
        const changedPurpose = {
          purpose: 'SUPPORT_GRANT_METADATA_READ',
          grantId: randomUUID(),
        };

        assert.equal(await consume(identity, issued.token, changedAction), false);
        assert.equal(await consume(identity, issued.token, changedPurpose), false);
        const afterDeniedAttempt = await prisma.platformMfaStepUpEvidence.findUniqueOrThrow({
          where: { id: issued.evidence.id },
        });
        assert.equal(afterDeniedAttempt.consumedAt, null);

        assert.equal(await consume(identity, issued.token, action), true);
      },
    );

    testCase('denies expired evidence and records a purpose-specific denial event', async () => {
      const identity = await createPrincipal('mfa-step-up-expired');
      const action = requestAction();
      const issued = await issueEvidence(identity, action, 2000);
      await new Promise((resolve) => setTimeout(resolve, 2250));

      assert.equal(await consume(identity, issued.token, action), false);
      const stored = await prisma.platformMfaStepUpEvidence.findUniqueOrThrow({
        where: { id: issued.evidence.id },
      });
      assert.equal(stored.consumedAt, null);
      const event = await prisma.securityAuditEvent.findFirstOrThrow({
        where: {
          eventType: 'PLATFORM.MFA_STEP_UP_DENIED',
          targetId: issued.evidence.id,
        },
      });
      assert.equal(event.metadata.failureCategory, 'EVIDENCE_EXPIRED');
      assert.equal(event.metadata.mfaPurpose, action.purpose);
    });

    testCase('binds evidence to its original staff identity and browser session', async () => {
      const first = await createPrincipal('mfa-step-up-first-session');
      const second = await createPrincipal('mfa-step-up-second-session');
      const action = requestAction();
      const issued = await issueEvidence(first, action);

      assert.equal(await consume(second, issued.token, action), false);
      assert.equal(await consume(first, issued.token, action), true);
    });

    testCase('denies revoked sessions and revoked platform roles', async () => {
      const revokedSession = await createPrincipal('mfa-step-up-revoked-session');
      const sessionAction = requestAction();
      const sessionEvidence = await issueEvidence(revokedSession, sessionAction);
      await prisma.browserSession.update({
        where: { id: revokedSession.session.id },
        data: { revokedAt: new Date(), revocationReason: 'SECURITY' },
      });
      assert.equal(await consume(revokedSession, sessionEvidence.token, sessionAction), false);

      const revokedRole = await createPrincipal('mfa-step-up-revoked-role');
      const action = requestAction();
      const roleEvidence = await issueEvidence(revokedRole, action);
      await prisma.platformRoleAssignment.updateMany({
        where: { staffIdentityId: revokedRole.staff.id, revokedAt: null },
        data: {
          revokedAt: new Date(),
          revokedByStaffIdentityId: revokedRole.governor.id,
          revocationReason: 'MFA step-up test role revocation',
        },
      });
      assert.equal(await consume(revokedRole, roleEvidence.token, action), false);
    });

    testCase('serializes concurrent consumption so only one transaction succeeds', async () => {
      const identity = await createPrincipal('mfa-step-up-concurrent');
      const action = requestAction();
      const issued = await issueEvidence(identity, action);

      const outcomes = await Promise.all([
        consume(identity, issued.token, action),
        consume(identity, issued.token, action),
      ]);
      assert.equal(outcomes.filter(Boolean).length, 1);
      assert.equal(outcomes.filter((value) => !value).length, 1);
    });

    testCase(
      'rolls back evidence consumption when the success audit cannot be persisted',
      async () => {
        const identity = await createPrincipal('mfa-step-up-audit-failure');
        const action = requestAction();
        const issued = await issueEvidence(identity, action);
        const failingAudit = {
          record: async () => {
            throw new Error('MFA step-up audit persistence unavailable');
          },
        };
        const failingService = new PlatformMfaStepUpService(
          failingAudit,
          new PlatformSessionContextService(),
          new AuthorizationPolicyService(),
        );

        await assert.rejects(
          consume(identity, issued.token, action, failingService),
          /MFA step-up audit persistence unavailable/i,
        );
        const stored = await prisma.platformMfaStepUpEvidence.findUniqueOrThrow({
          where: { id: issued.evidence.id },
        });
        assert.equal(stored.consumedAt, null);
      },
    );
  },
);
