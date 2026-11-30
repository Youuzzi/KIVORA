const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;
describe('Stage 2 identity and tenant persistence', { skip: !databaseUrl }, () => {
  describe('PostgreSQL constraints and owner invariant', () => {
    const prisma = new PrismaClient();

    before(async () => {
      await prisma.$connect();
    });

    after(async () => {
      await prisma.$disconnect();
    });

    async function createUser(label = 'user') {
      return prisma.user.create({
        data: { normalizedEmail: `${label}-${randomUUID()}@example.test` },
      });
    }

    async function createOrganizationWithOwners(ownerCount = 1) {
      const users = await Promise.all(
        Array.from({ length: ownerCount }, (_, index) => createUser(`owner-${index}`)),
      );
      const organization = await prisma.$transaction(async (tx) => {
        const created = await tx.organization.create({
          data: {
            slug: `tenant-${randomUUID()}`,
            displayName: 'Persistence Test Tenant',
          },
        });

        await tx.organizationMembership.createMany({
          data: users.map((user) => ({
            organizationId: created.id,
            userId: user.id,
            role: 'OWNER',
          })),
        });

        return created;
      });

      return { organization, users };
    }

    it('creates an organization and its first OWNER atomically', async () => {
      const user = await createUser('bootstrap');
      const organization = await prisma.$transaction(async (tx) => {
        const tenant = await tx.organization.create({
          data: { slug: `bootstrap-${randomUUID()}`, displayName: 'Bootstrap Tenant' },
        });
        await tx.organizationMembership.create({
          data: { organizationId: tenant.id, userId: user.id, role: 'OWNER' },
        });
        return tenant;
      });

      assert.equal(
        await prisma.organizationMembership.count({
          where: { organizationId: organization.id, role: 'OWNER', status: 'ACTIVE' },
        }),
        1,
      );
      await prisma.organization.delete({ where: { id: organization.id } });
      await prisma.user.delete({ where: { id: user.id } });
    });

    it('rejects an active organization without an active OWNER at commit', async () => {
      await assert.rejects(
        prisma.organization.create({
          data: { slug: `ownerless-${randomUUID()}`, displayName: 'Ownerless Tenant' },
        }),
        /active OWNER|organizations_active_owner_required/i,
      );
    });

    it('rejects demotion of the final active OWNER', async () => {
      const { organization, users } = await createOrganizationWithOwners();
      const membership = await prisma.organizationMembership.findFirstOrThrow({
        where: { organizationId: organization.id, userId: users[0].id },
      });

      await assert.rejects(
        prisma.organizationMembership.update({
          where: { id: membership.id },
          data: { role: 'ADMIN' },
        }),
        /active OWNER|organizations_active_owner_required/i,
      );

      await prisma.organization.delete({ where: { id: organization.id } });
      await prisma.user.delete({ where: { id: users[0].id } });
    });

    it('allows archival and removal of the final OWNER in one transaction', async () => {
      const { organization, users } = await createOrganizationWithOwners();
      await prisma.$transaction(async (tx) => {
        await tx.organization.update({
          where: { id: organization.id },
          data: { status: 'ARCHIVED', archivedAt: new Date() },
        });
        await tx.organizationMembership.updateMany({
          where: { organizationId: organization.id },
          data: { status: 'REMOVED', removedAt: new Date() },
        });
      });

      await prisma.organization.delete({ where: { id: organization.id } });
      await prisma.user.delete({ where: { id: users[0].id } });
    });

    it('serializes competing owner demotions and preserves one active OWNER', async () => {
      const { organization, users } = await createOrganizationWithOwners(2);
      const memberships = await prisma.organizationMembership.findMany({
        where: { organizationId: organization.id, role: 'OWNER', status: 'ACTIVE' },
        orderBy: { userId: 'asc' },
      });

      const demote = (membershipId) =>
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT "id"
            FROM "organizations"
            WHERE "id" = ${organization.id}::uuid
            FOR UPDATE
          `;
          await tx.organizationMembership.update({
            where: { id: membershipId },
            data: { role: 'ADMIN' },
          });
        });

      const outcomes = await Promise.allSettled(memberships.map(({ id }) => demote(id)));
      assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
      assert.equal(
        await prisma.organizationMembership.count({
          where: { organizationId: organization.id, role: 'OWNER', status: 'ACTIVE' },
        }),
        1,
      );

      await prisma.organization.delete({ where: { id: organization.id } });
      await prisma.user.deleteMany({ where: { id: { in: users.map(({ id }) => id) } } });
    });

    it('rejects non-canonical identity email and organization slug values', async () => {
      await assert.rejects(
        prisma.user.create({ data: { normalizedEmail: `Upper-${randomUUID()}@example.test` } }),
        /users_normalized_email_canonical_check/i,
      );
      await assert.rejects(
        prisma.organization.create({
          data: { slug: `Upper-${randomUUID()}`, displayName: 'Invalid Slug Tenant' },
        }),
        /organizations_slug_format_check|active OWNER/i,
      );
    });

    it('requires removed membership state and timestamp to agree', async () => {
      const { organization, users } = await createOrganizationWithOwners();
      const membership = await prisma.organizationMembership.findFirstOrThrow({
        where: { organizationId: organization.id, userId: users[0].id },
      });

      await assert.rejects(
        prisma.organizationMembership.update({
          where: { id: membership.id },
          data: { status: 'REMOVED' },
        }),
        /organization_memberships_removed_state_check/i,
      );

      await prisma.organization.delete({ where: { id: organization.id } });
      await prisma.user.delete({ where: { id: users[0].id } });
    });

    it('enforces unique membership per organization and user', async () => {
      const { organization, users } = await createOrganizationWithOwners();
      await assert.rejects(
        prisma.organizationMembership.create({
          data: { organizationId: organization.id, userId: users[0].id, role: 'ADMIN' },
        }),
      );

      await prisma.organization.delete({ where: { id: organization.id } });
      await prisma.user.delete({ where: { id: users[0].id } });
    });
  });
});
