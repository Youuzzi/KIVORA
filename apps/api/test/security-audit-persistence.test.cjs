const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 15000 }, fn);

describe('Security audit persistence', { skip: !databaseUrl, timeout: 120000 }, () => {
  const prisma = new PrismaClient();
  const service = new SecurityAuditService();

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  function customerEvent(overrides = {}) {
    return {
      actorDomain: 'CUSTOMER',
      actorUserId: randomUUID(),
      organizationId: randomUUID(),
      eventType: 'ORGANIZATION.MEMBERSHIP_ROLE_CHANGED',
      targetType: 'MEMBERSHIP',
      targetId: randomUUID(),
      outcome: 'SUCCEEDED',
      metadata: {
        previousRole: 'AUTHOR',
        newRole: 'EDITOR',
        changedFieldNames: 'role',
      },
      ...overrides,
    };
  }

  testCase(
    'records customer, platform, and system audit events in caller transactions',
    async () => {
      const customer = await prisma.$transaction((transaction) =>
        service.record(transaction, customerEvent()),
      );
      assert.equal(customer.actorDomain, 'CUSTOMER');
      assert.equal(customer.metadata.previousRole, 'AUTHOR');
      assert.equal(customer.metadata.newRole, 'EDITOR');

      const platform = await prisma.$transaction((transaction) =>
        service.record(transaction, {
          actorDomain: 'PLATFORM',
          actorUserId: randomUUID(),
          actorStaffIdentityId: randomUUID(),
          eventType: 'PLATFORM.SUPPORT_GRANT_APPROVED',
          targetType: 'SUPPORT_GRANT',
          targetId: randomUUID(),
          outcome: 'SUCCEEDED',
          reasonCode: 'CUSTOMER_REQUEST',
          requestId: 'req-' + randomUUID(),
          metadata: { supportGrantScope: 'ORGANIZATION_METADATA' },
        }),
      );
      assert.equal(platform.actorDomain, 'PLATFORM');
      assert.ok(platform.actorStaffIdentityId);

      const system = await prisma.$transaction((transaction) =>
        service.record(transaction, {
          actorDomain: 'SYSTEM',
          eventType: 'IDENTITY.TOKEN_EXPIRY_CLEANUP',
          outcome: 'SUCCEEDED',
          metadata: { sessionRevokedCount: 3 },
        }),
      );
      assert.equal(system.actorDomain, 'SYSTEM');
      assert.equal(system.actorUserId, null);
    },
  );

  testCase('records system-attributed bootstrap assignment with attempt correlation', async () => {
    const attemptId = randomUUID();
    const event = await prisma.$transaction((transaction) =>
      service.record(transaction, {
        actorDomain: 'SYSTEM',
        eventType: 'PLATFORM.BOOTSTRAP_OWNER_ASSIGNED',
        targetType: 'PLATFORM_STAFF_IDENTITY',
        targetId: randomUUID(),
        outcome: 'SUCCEEDED',
        reasonCode: 'PLATFORM_BOOTSTRAP_COMPLETED',
        requestId: attemptId,
        metadata: { authMethod: 'WEBAUTHN' },
      }),
    );

    assert.equal(event.actorDomain, 'SYSTEM');
    assert.equal(event.requestId, attemptId);
    assert.equal(event.metadata.authMethod, 'WEBAUTHN');
  });

  testCase('allows only closed MFA step-up purposes in audit metadata', async () => {
    const event = await prisma.$transaction((transaction) =>
      service.record(transaction, {
        actorDomain: 'PLATFORM',
        actorUserId: randomUUID(),
        actorStaffIdentityId: randomUUID(),
        sessionId: randomUUID(),
        eventType: 'PLATFORM.MFA_STEP_UP_CONSUMED',
        targetType: 'PLATFORM_MFA_STEP_UP_EVIDENCE',
        targetId: randomUUID(),
        outcome: 'SUCCEEDED',
        reasonCode: 'MFA_STEP_UP_CONSUMED',
        metadata: {
          authMethod: 'WEBAUTHN',
          mfaPurpose: 'SUPPORT_GRANT_REQUEST',
        },
      }),
    );
    assert.equal(event.metadata.mfaPurpose, 'SUPPORT_GRANT_REQUEST');

    await assert.rejects(
      prisma.$transaction((transaction) =>
        service.record(transaction, {
          actorDomain: 'PLATFORM',
          actorUserId: randomUUID(),
          actorStaffIdentityId: randomUUID(),
          eventType: 'PLATFORM.MFA_STEP_UP_DENIED',
          outcome: 'DENIED',
          reasonCode: 'MFA_STEP_UP_DENIED',
          metadata: {
            authMethod: 'WEBAUTHN',
            mfaPurpose: 'UNSUPPORTED_PURPOSE',
          },
        }),
      ),
      /invalid or sensitive data/i,
    );

    await assert.rejects(
      prisma.securityAuditEvent.create({
        data: {
          actorDomain: 'PLATFORM',
          actorUserId: randomUUID(),
          actorStaffIdentityId: randomUUID(),
          eventType: 'PLATFORM.MFA_STEP_UP_DENIED',
          outcome: 'DENIED',
          reasonCode: 'MFA_STEP_UP_DENIED',
          metadata: {
            authMethod: 'WEBAUTHN',
            mfaPurpose: 'UNSUPPORTED_PURPOSE',
          },
        },
      }),
      /MFA purpose is unsupported/i,
    );
  });

  testCase('accepts the closed CUSTOMER MFA step-up purposes', async () => {
    const purposes = [
      'ORGANIZATION_OWNERSHIP_TRANSFER',
      'MEMBER_SUSPEND',
      'MEMBER_REMOVE',
      'ROLE_ASSIGN',
      'CREDENTIAL_CREATE',
      'CREDENTIAL_ROTATE',
      'CREDENTIAL_REVOKE',
    ];

    for (const purpose of purposes) {
      const event = await prisma.$transaction((transaction) =>
        service.record(
          transaction,
          customerEvent({
            eventType: 'CUSTOMER.MFA_STEP_UP_ISSUED',
            metadata: { authMethod: 'WEBAUTHN', mfaPurpose: purpose },
          }),
        ),
      );
      assert.equal(event.metadata.mfaPurpose, purpose);
    }

    await assert.rejects(
      prisma.$transaction((transaction) =>
        service.record(
          transaction,
          customerEvent({
            eventType: 'CUSTOMER.MFA_STEP_UP_ISSUED',
            metadata: { authMethod: 'WEBAUTHN', mfaPurpose: 'PLATFORM_OWNER_BOOTSTRAP' },
          }),
        ),
      ),
      /invalid or sensitive data/i,
    );
  });

  testCase('rolls back audit insertion with the caller transaction', async () => {
    const requestId = 'rollback-' + randomUUID();

    await assert.rejects(
      prisma.$transaction(async (transaction) => {
        await service.record(transaction, customerEvent({ requestId }));
        throw new Error('force audit transaction rollback');
      }),
      /force audit transaction rollback/,
    );

    assert.equal(await prisma.securityAuditEvent.count({ where: { requestId } }), 0);
  });

  testCase('rejects invalid actor-domain combinations and malformed event metadata', async () => {
    await assert.rejects(
      prisma.$transaction((transaction) =>
        service.record(
          transaction,
          customerEvent({
            actorDomain: 'PLATFORM',
            actorStaffIdentityId: null,
          }),
        ),
      ),
      /invalid or sensitive data/i,
    );

    await assert.rejects(
      prisma.$transaction((transaction) =>
        service.record(
          transaction,
          customerEvent({
            metadata: { password: 'must-never-be-recorded' },
          }),
        ),
      ),
      /invalid or sensitive data/i,
    );

    await assert.rejects(
      prisma.$transaction((transaction) =>
        service.record(
          transaction,
          customerEvent({
            metadata: { failureCategory: 'person@example.test' },
          }),
        ),
      ),
      /invalid or sensitive data/i,
    );

    await assert.rejects(
      prisma.$transaction((transaction) =>
        service.record(
          transaction,
          customerEvent({
            metadata: { targetRole: { nested: 'value' } },
          }),
        ),
      ),
      /invalid or sensitive data/i,
    );
  });

  testCase(
    'enforces actor and metadata constraints even when the service is bypassed',
    async () => {
      await assert.rejects(
        prisma.securityAuditEvent.create({
          data: {
            actorDomain: 'PLATFORM',
            actorUserId: null,
            actorStaffIdentityId: null,
            eventType: 'PLATFORM.INVALID_ACTOR',
            outcome: 'DENIED',
          },
        }),
        /security_audit_events_actor_domain_check/,
      );

      await assert.rejects(
        prisma.securityAuditEvent.create({
          data: {
            actorDomain: 'CUSTOMER',
            actorUserId: randomUUID(),
            eventType: 'IDENTITY.SENSITIVE_METADATA_REJECTED',
            outcome: 'DENIED',
            metadata: { password: 'never-store-this' },
          },
        }),
        /unsupported key/,
      );
    },
  );

  testCase('rejects update, delete, and truncate mutations on the append-only table', async () => {
    const event = await prisma.$transaction((transaction) =>
      service.record(transaction, customerEvent()),
    );

    await assert.rejects(
      prisma.securityAuditEvent.update({
        where: { id: event.id },
        data: { outcome: 'DENIED' },
      }),
      /append-only/i,
    );

    await assert.rejects(
      prisma.securityAuditEvent.delete({ where: { id: event.id } }),
      /append-only/i,
    );

    await assert.rejects(
      prisma.$executeRawUnsafe('TRUNCATE TABLE "security_audit_events"'),
      /append-only/i,
    );

    assert.equal(await prisma.securityAuditEvent.count({ where: { id: event.id } }), 1);
  });
});
