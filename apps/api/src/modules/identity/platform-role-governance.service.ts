import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import type { PlatformRole, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';
import { AuthorizationDecisionService } from './authorization-decision.service';
import type { PlatformAuthorizationPrincipal } from './authorization-policy.service';

interface LockedStaffIdentity {
  id: string;
  user_id: string;
  staff_status: string;
  user_status: string;
}

interface ActiveRoleAssignment {
  id: string;
  role: PlatformRole;
}

interface ActiveOwnerAssignment {
  id: string;
}

@Injectable()
export class PlatformRoleGovernanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationDecisionService,
    private readonly audit: SecurityAuditService,
  ) {}

  async assignRole(
    principal: PlatformAuthorizationPrincipal,
    targetStaffIdentityId: string,
    role: PlatformRole,
    reason: string,
  ): Promise<{ assignmentId: string }> {
    await this.authorization.authorizePlatform(principal, 'platform.staff.roles.assign');
    const assignmentReason = this.validateReason(reason);
    this.assertDifferentActorAndTarget(principal.staffIdentityId, targetStaffIdentityId);

    try {
      return await this.prisma.$transaction(async (transaction) => {
        const identities = await this.lockStaffIdentities(
          transaction,
          principal.staffIdentityId,
          targetStaffIdentityId,
        );
        const actor = identities.find(({ id }) => id === principal.staffIdentityId);
        const target = identities.find(({ id }) => id === targetStaffIdentityId);

        this.assertActiveIdentity(actor, principal.userId);
        this.assertActiveIdentity(target);
        await this.assertCurrentPlatformOwner(transaction, principal.staffIdentityId);

        const existingAssignment = await transaction.platformRoleAssignment.findFirst({
          where: { staffIdentityId: targetStaffIdentityId, revokedAt: null },
          select: { id: true },
        });
        if (existingAssignment) {
          throw new ConflictException(
            'The target staff identity already has an active platform role.',
          );
        }

        const assignment = await transaction.platformRoleAssignment.create({
          data: {
            staffIdentityId: targetStaffIdentityId,
            role,
            assignedByStaffIdentityId: principal.staffIdentityId,
            assignmentReason,
          },
          select: { id: true },
        });

        await this.audit.record(transaction, {
          actorDomain: 'PLATFORM',
          actorUserId: principal.userId,
          actorStaffIdentityId: principal.staffIdentityId,
          eventType: 'PLATFORM.STAFF_ROLE_ASSIGNED',
          targetType: 'PLATFORM_STAFF_IDENTITY',
          targetId: targetStaffIdentityId,
          outcome: 'SUCCEEDED',
          reasonCode: 'PLATFORM_ROLE_ASSIGNED',
          metadata: { newRole: role },
        });

        return { assignmentId: assignment.id };
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'The target staff identity already has an active platform role.',
        );
      }
      throw error;
    }
  }

  async revokeRole(
    principal: PlatformAuthorizationPrincipal,
    targetStaffIdentityId: string,
    reason: string,
  ): Promise<void> {
    await this.authorization.authorizePlatform(principal, 'platform.staff.roles.revoke');
    const revocationReason = this.validateReason(reason);
    this.assertDifferentActorAndTarget(principal.staffIdentityId, targetStaffIdentityId);

    await this.prisma.$transaction(async (transaction) => {
      const identities = await this.lockStaffIdentities(
        transaction,
        principal.staffIdentityId,
        targetStaffIdentityId,
      );
      const actor = identities.find(({ id }) => id === principal.staffIdentityId);
      const target = identities.find(({ id }) => id === targetStaffIdentityId);

      this.assertActiveIdentity(actor, principal.userId);
      this.assertActiveIdentity(target);
      await this.assertCurrentPlatformOwner(transaction, principal.staffIdentityId);

      const assignment = (await transaction.platformRoleAssignment.findFirst({
        where: { staffIdentityId: targetStaffIdentityId, revokedAt: null },
        select: { id: true, role: true },
      })) as ActiveRoleAssignment | null;
      if (!assignment) {
        throw new ConflictException('The target staff identity has no active platform role.');
      }

      if (assignment.role === 'PLATFORM_OWNER') {
        const activeOwners = await transaction.$queryRawUnsafe<ActiveOwnerAssignment[]>(
          `SELECT "id"
             FROM "platform_role_assignments"
            WHERE "role" = 'PLATFORM_OWNER'
              AND "revoked_at" IS NULL
              AND "effective_at" <= NOW()
            ORDER BY "id"
            FOR UPDATE`,
        );
        if (activeOwners.length <= 1) {
          throw new ConflictException('The last active PLATFORM_OWNER cannot be revoked.');
        }
      }

      await transaction.platformRoleAssignment.update({
        where: { id: assignment.id },
        data: {
          revokedAt: new Date(),
          revokedByStaffIdentityId: principal.staffIdentityId,
          revocationReason,
        },
      });

      await this.audit.record(transaction, {
        actorDomain: 'PLATFORM',
        actorUserId: principal.userId,
        actorStaffIdentityId: principal.staffIdentityId,
        eventType: 'PLATFORM.STAFF_ROLE_REVOKED',
        targetType: 'PLATFORM_STAFF_IDENTITY',
        targetId: targetStaffIdentityId,
        outcome: 'SUCCEEDED',
        reasonCode: 'PLATFORM_ROLE_REVOKED',
        metadata: { previousRole: assignment.role },
      });
    });
  }

  private async lockStaffIdentities(
    transaction: Prisma.TransactionClient,
    actorStaffIdentityId: string,
    targetStaffIdentityId: string,
  ): Promise<LockedStaffIdentity[]> {
    return transaction.$queryRawUnsafe<LockedStaffIdentity[]>(
      `SELECT staff."id",
              staff."user_id",
              staff."status" AS "staff_status",
              account."status" AS "user_status"
         FROM "platform_staff_identities" AS staff
         INNER JOIN "users" AS account ON account."id" = staff."user_id"
        WHERE staff."id" IN ($1::uuid, $2::uuid)
        ORDER BY staff."id"
        FOR UPDATE OF staff, account`,
      actorStaffIdentityId,
      targetStaffIdentityId,
    );
  }

  private assertActiveIdentity(
    identity: LockedStaffIdentity | undefined,
    expectedUserId?: string,
  ): asserts identity is LockedStaffIdentity {
    if (
      !identity ||
      identity.staff_status !== 'ACTIVE' ||
      identity.user_status !== 'ACTIVE' ||
      (expectedUserId !== undefined && identity.user_id !== expectedUserId)
    ) {
      throw new ForbiddenException('An active platform staff identity is required.');
    }
  }

  private async assertCurrentPlatformOwner(
    transaction: Prisma.TransactionClient,
    staffIdentityId: string,
  ): Promise<void> {
    const assignments = await transaction.$queryRawUnsafe<ActiveRoleAssignment[]>(
      `SELECT "id", "role"
         FROM "platform_role_assignments"
        WHERE "staff_identity_id" = $1::uuid
          AND "revoked_at" IS NULL
          AND "effective_at" <= NOW()
        FOR UPDATE`,
      staffIdentityId,
    );

    if (assignments.length !== 1 || assignments[0]?.role !== 'PLATFORM_OWNER') {
      throw new ForbiddenException('Only an active PLATFORM_OWNER may govern platform roles.');
    }
  }

  private assertDifferentActorAndTarget(actorId: string, targetId: string): void {
    if (!targetId || actorId === targetId) {
      throw new ForbiddenException('Platform staff cannot assign or revoke their own role.');
    }
  }

  private validateReason(reason: string): string {
    const normalized = typeof reason === 'string' ? reason.trim() : '';
    if (normalized.length === 0 || normalized.length > 500) {
      throw new ForbiddenException(
        'A platform role change reason of 1 to 500 characters is required.',
      );
    }
    return normalized;
  }
}
