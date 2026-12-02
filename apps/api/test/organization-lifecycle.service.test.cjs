const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
require('reflect-metadata');
const { PrismaClient } = require('@prisma/client');
const {
  OrganizationLifecycleService,
} = require('../dist/modules/organizations/organization-lifecycle.service');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service');

const databaseUrl = process.env.DATABASE_URL;
const testCase = (name, fn) => it(name, { timeout: 15000 }, fn);

describe(
  'Organization lifecycle application service',
  { skip: !databaseUrl, timeout: 120000 },
  () => {
    const prisma = new PrismaClient();
    const service = new OrganizationLifecycleService(prisma, new SecurityAuditService());

    before(async () => {
      await prisma.$connect();
    });

    after(async () => {
      await prisma.$disconnect();
    });

    async function createUser(label, verified = true) {
      return prisma.user.create({
        data: {
          normalizedEmail: label + '-' + randomUUID() + '@example.test',
          emailVerifiedAt: verified ? new Date() : null,
        },
      });
    }

    async function createTenant() {
      const owner = await createUser('lifecycle-owner');
      const created = await service.createOrganizationWithOwner({
        ownerUserId: owner.id,
        slug: 'lifecycle-' + randomUUID(),
        displayName: 'Lifecycle Service Tenant',
      });
      return { owner, organizationId: created.organizationId };
    }

    async function createInvitation(organizationId, inviterUserId, recipientEmail, options = {}) {
      const token = randomBytes(32).toString('base64url');
      const tokenDigest = createHash('sha256').update(token).digest('hex');
      const invitation = await prisma.organizationInvitation.create({
        data: {
          organizationId,
          inviterUserId,
          normalizedRecipientEmail: recipientEmail,
          invitedRole: 'EDITOR',
          tokenDigest,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          ...options,
        },
      });
      return { invitation, token };
    }

    async function cleanupTenant(owner, organizationId, additionalUserIds = []) {
      await prisma.organization.delete({ where: { id: organizationId } });
      await prisma.user.deleteMany({
        where: { id: { in: [owner.id, ...additionalUserIds] } },
      });
    }

    testCase('bootstraps an organization and its first OWNER in one transaction', async () => {
      const owner = await createUser('bootstrap-owner');
      const slug = 'bootstrap-' + randomUUID();
      const created = await service.createOrganizationWithOwner({
        ownerUserId: owner.id,
        slug,
        displayName: 'Bootstrap Service Tenant',
      });

      const membership = await prisma.organizationMembership.findUniqueOrThrow({
        where: { id: created.membershipId },
      });
      assert.equal(membership.organizationId, created.organizationId);
      assert.equal(membership.userId, owner.id);
      assert.equal(membership.role, 'OWNER');
      assert.equal(membership.status, 'ACTIVE');
      const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
        where: { eventType: 'ORGANIZATION.CREATED', targetId: created.organizationId },
      });
      assert.equal(auditEvent.actorUserId, owner.id);
      assert.equal(auditEvent.organizationId, created.organizationId);
      assert.equal(auditEvent.metadata.newRole, 'OWNER');

      await cleanupTenant(owner, created.organizationId);
    });

    testCase('rolls back organization bootstrap when its audit write fails', async () => {
      const owner = await createUser('audit-failure-owner');
      const slug = 'audit-failure-' + randomUUID();
      const failingAudit = {
        record: async () => {
          throw new Error('audit persistence unavailable');
        },
      };
      const failingService = new OrganizationLifecycleService(prisma, failingAudit);

      await assert.rejects(
        failingService.createOrganizationWithOwner({
          ownerUserId: owner.id,
          slug,
          displayName: 'Must Roll Back',
        }),
        /audit persistence unavailable/,
      );

      assert.equal(await prisma.organization.findUnique({ where: { slug } }), null);
      assert.equal(
        await prisma.organizationMembership.count({ where: { userId: owner.id } }),
        0,
      );
      await prisma.user.delete({ where: { id: owner.id } });
    });

    testCase('rejects organization bootstrap for an unverified account', async () => {
      const user = await createUser('unverified-owner', false);
      const slug = 'unverified-' + randomUUID();

      await assert.rejects(
        service.createOrganizationWithOwner({
          ownerUserId: user.id,
          slug,
          displayName: 'Must Not Exist',
        }),
        /active, verified account is required/i,
      );

      assert.equal(await prisma.organization.findUnique({ where: { slug } }), null);
      await prisma.user.delete({ where: { id: user.id } });
    });

    testCase('accepts an invitation created before the recipient User existed', async () => {
      const { owner, organizationId } = await createTenant();
      const recipientEmail = 'new-recipient-' + randomUUID() + '@example.test';
      const { invitation, token } = await createInvitation(
        organizationId,
        owner.id,
        recipientEmail,
      );
      const recipient = await prisma.user.create({
        data: { normalizedEmail: recipientEmail, emailVerifiedAt: new Date() },
      });

      const accepted = await service.acceptInvitation({ userId: recipient.id, token });
      const storedInvitation = await prisma.organizationInvitation.findUniqueOrThrow({
        where: { id: invitation.id },
      });

      assert.equal(accepted.organizationId, organizationId);
      assert.equal(accepted.role, 'EDITOR');
      assert.ok(storedInvitation.acceptedAt);
      const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
        where: {
          eventType: 'ORGANIZATION.INVITATION_ACCEPTED',
          targetId: accepted.membershipId,
        },
      });
      assert.equal(auditEvent.actorUserId, recipient.id);
      assert.equal(auditEvent.organizationId, organizationId);
      assert.equal(auditEvent.metadata.newRole, 'EDITOR');
      assert.equal(auditEvent.metadata.membershipStatus, 'ACTIVE');
      assert.equal(
        await prisma.organizationMembership.count({
          where: { organizationId, userId: recipient.id, status: 'ACTIVE', role: 'EDITOR' },
        }),
        1,
      );

      await cleanupTenant(owner, organizationId, [recipient.id]);
    });

    testCase(
      'reactivates a REMOVED membership but does not override a SUSPENDED membership',
      async () => {
        const { owner, organizationId } = await createTenant();
        const recipient = await createUser('removed-recipient');
        const removedAt = new Date();
        const removed = await prisma.organizationMembership.create({
          data: {
            organizationId,
            userId: recipient.id,
            role: 'AUTHOR',
            status: 'REMOVED',
            activatedAt: new Date(removedAt.getTime() - 10000),
            removedAt,
          },
        });
        const { token } = await createInvitation(
          organizationId,
          owner.id,
          recipient.normalizedEmail,
        );

        const accepted = await service.acceptInvitation({ userId: recipient.id, token });
        const membership = await prisma.organizationMembership.findUniqueOrThrow({
          where: { id: removed.id },
        });
        assert.equal(accepted.membershipId, removed.id);
        assert.equal(membership.status, 'ACTIVE');
        assert.equal(membership.role, 'EDITOR');
        assert.equal(membership.removedAt, null);

        const suspended = await createUser('suspended-recipient');
        await prisma.organizationMembership.create({
          data: {
            organizationId,
            userId: suspended.id,
            role: 'AUTHOR',
            status: 'SUSPENDED',
          },
        });
        const suspendedInvite = await createInvitation(
          organizationId,
          owner.id,
          suspended.normalizedEmail,
        );

        await assert.rejects(
          service.acceptInvitation({ userId: suspended.id, token: suspendedInvite.token }),
          /existing active or suspended membership/i,
        );

        await cleanupTenant(owner, organizationId, [recipient.id, suspended.id]);
      },
    );

    testCase(
      'rejects invalid, revoked, expired, and recipient-mismatched invitations',
      async () => {
        const { owner, organizationId } = await createTenant();
        const recipient = await createUser('invite-recipient');
        await assert.rejects(
          service.acceptInvitation({
            userId: recipient.id,
            token: randomBytes(32).toString('base64url'),
          }),
          /invitation is invalid or no longer available/i,
        );

        const revoked = await createInvitation(organizationId, owner.id, recipient.normalizedEmail);
        await prisma.organizationInvitation.update({
          where: { id: revoked.invitation.id },
          data: { revokedAt: new Date() },
        });
        await assert.rejects(
          service.acceptInvitation({ userId: recipient.id, token: revoked.token }),
          /invitation is invalid or no longer available/i,
        );

        const expired = await createInvitation(
          organizationId,
          owner.id,
          recipient.normalizedEmail,
          { expiresAt: new Date(Date.now() + 1200) },
        );
        await new Promise((resolve) => setTimeout(resolve, 1300));
        await assert.rejects(
          service.acceptInvitation({ userId: recipient.id, token: expired.token }),
          /invitation is invalid or no longer available/i,
        );

        const otherRecipient = await createUser('other-recipient');
        const mismatch = await createInvitation(
          organizationId,
          owner.id,
          otherRecipient.normalizedEmail,
        );
        await assert.rejects(
          service.acceptInvitation({ userId: recipient.id, token: mismatch.token }),
          /invitation is invalid or no longer available/i,
        );

        await cleanupTenant(owner, organizationId, [recipient.id, otherRecipient.id]);
      },
    );

    testCase('requires a verified recipient and rejects an already active membership', async () => {
      const { owner, organizationId } = await createTenant();
      const unverified = await createUser('unverified-recipient', false);
      const unverifiedInvite = await createInvitation(
        organizationId,
        owner.id,
        unverified.normalizedEmail,
      );
      await assert.rejects(
        service.acceptInvitation({ userId: unverified.id, token: unverifiedInvite.token }),
        /invitation is invalid or no longer available/i,
      );

      const active = await createUser('active-recipient');
      await prisma.organizationMembership.create({
        data: { organizationId, userId: active.id, role: 'AUTHOR' },
      });
      const activeInvite = await createInvitation(
        organizationId,
        owner.id,
        active.normalizedEmail,
      );
      await assert.rejects(
        service.acceptInvitation({ userId: active.id, token: activeInvite.token }),
        /existing active or suspended membership/i,
      );

      await cleanupTenant(owner, organizationId, [unverified.id, active.id]);
    });

    testCase(
      'serializes concurrent invitation acceptance and consumes the token once',
      async () => {
        const { owner, organizationId } = await createTenant();
        const recipient = await createUser('concurrent-recipient');
        const { token } = await createInvitation(
          organizationId,
          owner.id,
          recipient.normalizedEmail,
        );

        const outcomes = await Promise.allSettled([
          service.acceptInvitation({ userId: recipient.id, token }),
          service.acceptInvitation({ userId: recipient.id, token }),
        ]);

        assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
        assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
        assert.equal(
          await prisma.organizationMembership.count({
            where: { organizationId, userId: recipient.id, status: 'ACTIVE' },
          }),
          1,
        );

        await cleanupTenant(owner, organizationId, [recipient.id]);
      },
    );
  },
);
