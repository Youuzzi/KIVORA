const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;

describe('Stage 2 organization invitation persistence', { skip: !databaseUrl }, () => {
  const prisma = new PrismaClient();

  before(async () => {
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  async function createUser(label = 'user', verified = false) {
    return prisma.user.create({
      data: {
        normalizedEmail: `${label}-${randomUUID()}@example.test`,
        emailVerifiedAt: verified ? new Date() : null,
      },
    });
  }

  async function createTenant() {
    const owner = await createUser('inviter', true);
    const organization = await prisma.$transaction(async (tx) => {
      const tenant = await tx.organization.create({
        data: { slug: `invite-${randomUUID()}`, displayName: 'Invitation Test Tenant' },
      });
      await tx.organizationMembership.create({
        data: { organizationId: tenant.id, userId: owner.id, role: 'OWNER' },
      });
      return tenant;
    });

    return { organization, owner };
  }

  function invitationData(organizationId, inviterUserId, overrides = {}) {
    return {
      organizationId,
      inviterUserId,
      normalizedRecipientEmail: `recipient-${randomUUID()}@example.test`,
      invitedRole: 'EDITOR',
      tokenDigest: randomUUID().replaceAll('-', '').padEnd(64, 'a').slice(0, 64),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      ...overrides,
    };
  }

  it('allows an invitation to exist before the recipient has a User', async () => {
    const { organization, owner } = await createTenant();
    const invitation = await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id),
    });

    assert.equal(invitation.acceptedAt, null);
    assert.equal(invitation.revokedAt, null);
    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });

  it('rejects OWNER as an ordinary invitation role', async () => {
    const { organization, owner } = await createTenant();
    await assert.rejects(
      prisma.organizationInvitation.create({
        data: invitationData(organization.id, owner.id, { invitedRole: 'OWNER' }),
      }),
      /organization_invitations_non_owner_role_check/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });

  it('requires a verified matching recipient membership when accepting', async () => {
    const { organization, owner } = await createTenant();
    const recipient = await createUser('unverified');
    const invitation = await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id, {
        normalizedRecipientEmail: recipient.normalizedEmail,
      }),
    });

    await assert.rejects(
      prisma.$transaction(async (tx) => {
        await tx.organizationMembership.create({
          data: { organizationId: organization.id, userId: recipient.id, role: 'EDITOR' },
        });
        await tx.organizationInvitation.update({
          where: { id: invitation.id },
          data: { acceptedAt: new Date() },
        });
      }),
      /Accepted invitation .* must match an active membership/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, recipient.id] } } });
  });

  it('accepts atomically with a verified email and matching membership role', async () => {
    const { organization, owner } = await createTenant();
    const recipient = await createUser('verified', true);
    const invitation = await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id, {
        normalizedRecipientEmail: recipient.normalizedEmail,
      }),
    });

    await prisma.$transaction(async (tx) => {
      await tx.organizationMembership.create({
        data: { organizationId: organization.id, userId: recipient.id, role: 'EDITOR' },
      });
      await tx.organizationInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date() },
      });
    });

    assert.equal(
      await prisma.organizationMembership.count({
        where: {
          organizationId: organization.id,
          userId: recipient.id,
          role: 'EDITOR',
          status: 'ACTIVE',
        },
      }),
      1,
    );
    await assert.rejects(
      prisma.organizationInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date(invitation.expiresAt.getTime() - 1000) },
      }),
      /Accepted invitation state is terminal/i,
    );
    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, recipient.id] } } });
  });

  it('rejects acceptance without creating a matching membership', async () => {
    const { organization, owner } = await createTenant();
    const recipient = await createUser('missingmembership', true);
    const invitation = await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id, {
        normalizedRecipientEmail: recipient.normalizedEmail,
      }),
    });

    await assert.rejects(
      prisma.organizationInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date() },
      }),
      /Accepted invitation .* must match an active membership/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, recipient.id] } } });
  });

  it('enforces unique token digests and one pending invitation per recipient', async () => {
    const { organization, owner } = await createTenant();
    const recipientEmail = `duplicate-${randomUUID()}@example.test`;
    const tokenDigest = randomUUID().replaceAll('-', '').padEnd(64, 'b').slice(0, 64);
    await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id, {
        normalizedRecipientEmail: recipientEmail,
        tokenDigest,
      }),
    });

    await assert.rejects(
      prisma.organizationInvitation.create({
        data: invitationData(organization.id, owner.id, {
          normalizedRecipientEmail: recipientEmail,
        }),
      }),
    );
    await assert.rejects(
      prisma.organizationInvitation.create({
        data: invitationData(organization.id, owner.id, {
          normalizedRecipientEmail: `another-${randomUUID()}@example.test`,
          tokenDigest,
        }),
      }),
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });

  it('allows a replacement invitation after the previous invitation is revoked', async () => {
    const { organization, owner } = await createTenant();
    const recipientEmail = `revoked-${randomUUID()}@example.test`;
    const invitation = await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id, {
        normalizedRecipientEmail: recipientEmail,
      }),
    });
    await prisma.organizationInvitation.update({
      where: { id: invitation.id },
      data: { revokedAt: new Date() },
    });

    const replacement = await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id, {
        normalizedRecipientEmail: recipientEmail,
      }),
    });
    assert.notEqual(replacement.id, invitation.id);

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });

  it('keeps invitation claims and terminal revocation immutable', async () => {
    const { organization, owner } = await createTenant();
    const invitation = await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id),
    });
    const revokedAt = new Date();
    await prisma.organizationInvitation.update({
      where: { id: invitation.id },
      data: { revokedAt },
    });

    await assert.rejects(
      prisma.organizationInvitation.update({
        where: { id: invitation.id },
        data: { revokedAt: new Date(revokedAt.getTime() + 1000) },
      }),
      /Revoked invitation state is terminal/i,
    );
    await assert.rejects(
      prisma.organizationInvitation.update({
        where: { id: invitation.id },
        data: { expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000) },
      }),
      /Invitation identity, recipient, role, token digest, and expiry are immutable/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });

  it('rejects invalid expiry and token digest formats', async () => {
    const { organization, owner } = await createTenant();
    await assert.rejects(
      prisma.organizationInvitation.create({
        data: invitationData(organization.id, owner.id, {
          expiresAt: new Date(Date.now() - 60 * 1000),
        }),
      }),
      /organization_invitations_expiry_check/i,
    );
    await assert.rejects(
      prisma.organizationInvitation.create({
        data: invitationData(organization.id, owner.id, { tokenDigest: 'not-a-digest' }),
      }),
      /organization_invitations_token_digest_check/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });

  it('serializes concurrent acceptance so the invitation is consumed once', async () => {
    const { organization, owner } = await createTenant();
    const recipient = await createUser('concurrent', true);
    const invitation = await prisma.organizationInvitation.create({
      data: invitationData(organization.id, owner.id, {
        normalizedRecipientEmail: recipient.normalizedEmail,
      }),
    });

    const accept = () =>
      prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw`
          SELECT "accepted_at", "revoked_at", "expires_at"
          FROM "organization_invitations"
          WHERE "id" = ${invitation.id}::uuid
          FOR UPDATE
        `;
        const current = rows[0];
        if (current.accepted_at || current.revoked_at || current.expires_at <= new Date()) {
          throw new Error('Invitation is no longer available.');
        }

        await tx.organizationMembership.create({
          data: { organizationId: organization.id, userId: recipient.id, role: 'EDITOR' },
        });
        await tx.organizationInvitation.update({
          where: { id: invitation.id },
          data: { acceptedAt: new Date() },
        });
      });

    const outcomes = await Promise.allSettled([accept(), accept()]);
    assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
    assert.equal(
      await prisma.organizationMembership.count({
        where: { organizationId: organization.id, userId: recipient.id },
      }),
      1,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, recipient.id] } } });
  });

  it('rejects invitations created by a suspended member', async () => {
    const { organization, owner } = await createTenant();
    const backupOwner = await createUser('backup-owner', true);
    await prisma.organizationMembership.create({
      data: { organizationId: organization.id, userId: backupOwner.id, role: 'OWNER' },
    });
    await prisma.organizationMembership.update({
      where: { organizationId_userId: { organizationId: organization.id, userId: owner.id } },
      data: { status: 'SUSPENDED' },
    });

    await assert.rejects(
      prisma.organizationInvitation.create({
        data: invitationData(organization.id, owner.id),
      }),
      /Invitation creator must be an active member of an active organization/i,
    );

    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, backupOwner.id] } } });
  });

  it('requires the inviter to be a member of the same organization', async () => {
    const first = await createTenant();
    const second = await createTenant();
    await assert.rejects(
      prisma.organizationInvitation.create({
        data: invitationData(first.organization.id, second.owner.id),
      }),
    );

    await prisma.organization.deleteMany({
      where: { id: { in: [first.organization.id, second.organization.id] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [first.owner.id, second.owner.id] } } });
  });
});
