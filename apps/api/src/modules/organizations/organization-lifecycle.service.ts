import { createHash } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  MembershipRole,
  OrganizationMembership,
  OrganizationStatus,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';

interface UserRecord {
  id: string;
  normalized_email: string;
  status: UserStatus;
  email_verified_at: Date | null;
}

interface OrganizationRecord {
  id: string;
  status: OrganizationStatus;
}

interface InvitationRecord {
  id: string;
  organization_id: string;
  normalized_recipient_email: string;
  invited_role: MembershipRole;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
}

export interface CreateOrganizationWithOwnerInput {
  ownerUserId: string;
  slug: string;
  displayName: string;
}

export interface AcceptOrganizationInvitationInput {
  userId: string;
  token: string;
}

@Injectable()
export class OrganizationLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly securityAudit: SecurityAuditService,
  ) {}

  async createOrganizationWithOwner(
    input: CreateOrganizationWithOwnerInput,
  ): Promise<{ organizationId: string; membershipId: string }> {
    if (!this.isUuid(input.ownerUserId)) {
      throw new ForbiddenException(
        'An active, verified account is required to create an organization.',
      );
    }

    return this.prisma.$transaction(
      async (transaction) => {
        const users = await transaction.$queryRawUnsafe<UserRecord[]>(
          'SELECT "id", "normalized_email", "status", "email_verified_at" FROM "users" WHERE "id" = $1::uuid FOR UPDATE',
          input.ownerUserId,
        );
        const owner = users[0];

        if (!owner || owner.status !== 'ACTIVE' || !owner.email_verified_at) {
          throw new ForbiddenException(
            'An active, verified account is required to create an organization.',
          );
        }

        const organization = await transaction.organization.create({
          data: {
            slug: input.slug,
            displayName: input.displayName,
          },
        });
        const membership = await transaction.organizationMembership.create({
          data: {
            organizationId: organization.id,
            userId: owner.id,
            role: 'OWNER',
            status: 'ACTIVE',
          },
        });
        await this.securityAudit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: owner.id,
          organizationId: organization.id,
          eventType: 'ORGANIZATION.CREATED',
          targetType: 'ORGANIZATION',
          targetId: organization.id,
          outcome: 'SUCCEEDED',
          metadata: { newRole: 'OWNER' },
        });

        return { organizationId: organization.id, membershipId: membership.id };
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  async acceptInvitation(
    input: AcceptOrganizationInvitationInput,
  ): Promise<{ organizationId: string; membershipId: string; role: MembershipRole }> {
    if (
      !this.isUuid(input.userId) ||
      typeof input.token !== 'string' ||
      input.token.length < 32 ||
      input.token.length > 1024
    ) {
      throw new UnauthorizedException('Invitation is invalid or no longer available.');
    }

    const tokenDigest = createHash('sha256').update(input.token, 'utf8').digest('hex');

    return this.prisma.$transaction(
      async (transaction) => {
        const invitations = await transaction.$queryRawUnsafe<InvitationRecord[]>(
          'SELECT "id", "organization_id", "normalized_recipient_email", "invited_role", "expires_at", "accepted_at", "revoked_at" FROM "organization_invitations" WHERE "token_digest" = $1::char(64) FOR UPDATE',
          tokenDigest,
        );
        const invitation = invitations[0];
        const now = new Date();

        if (
          !invitation ||
          invitation.accepted_at ||
          invitation.revoked_at ||
          invitation.expires_at <= now
        ) {
          throw new UnauthorizedException('Invitation is invalid or no longer available.');
        }

        const organizations = await transaction.$queryRawUnsafe<OrganizationRecord[]>(
          'SELECT "id", "status" FROM "organizations" WHERE "id" = $1::uuid FOR UPDATE',
          invitation.organization_id,
        );
        if (!organizations[0] || organizations[0].status !== 'ACTIVE') {
          throw new UnauthorizedException('Invitation is invalid or no longer available.');
        }

        const users = await transaction.$queryRawUnsafe<UserRecord[]>(
          'SELECT "id", "normalized_email", "status", "email_verified_at" FROM "users" WHERE "id" = $1::uuid FOR UPDATE',
          input.userId,
        );
        const recipient = users[0];

        if (
          !recipient ||
          recipient.status !== 'ACTIVE' ||
          !recipient.email_verified_at ||
          recipient.normalized_email !== invitation.normalized_recipient_email
        ) {
          throw new UnauthorizedException('Invitation is invalid or no longer available.');
        }

        const existingMembership = await transaction.organizationMembership.findUnique({
          where: {
            organizationId_userId: {
              organizationId: invitation.organization_id,
              userId: recipient.id,
            },
          },
        });

        let membership: OrganizationMembership;
        if (existingMembership?.status === 'REMOVED') {
          membership = await transaction.organizationMembership.update({
            where: { id: existingMembership.id },
            data: {
              role: invitation.invited_role,
              status: 'ACTIVE',
              activatedAt: now,
              removedAt: null,
            },
          });
        } else if (existingMembership) {
          throw new ConflictException(
            'An existing active or suspended membership cannot be replaced by an invitation.',
          );
        } else {
          membership = await transaction.organizationMembership.create({
            data: {
              organizationId: invitation.organization_id,
              userId: recipient.id,
              role: invitation.invited_role,
              status: 'ACTIVE',
              activatedAt: now,
            },
          });
        }

        await transaction.organizationInvitation.update({
          where: { id: invitation.id },
          data: { acceptedAt: now },
        });
        await this.securityAudit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: recipient.id,
          organizationId: invitation.organization_id,
          eventType: 'ORGANIZATION.INVITATION_ACCEPTED',
          targetType: 'MEMBERSHIP',
          targetId: membership.id,
          outcome: 'SUCCEEDED',
          metadata: {
            newRole: membership.role,
            membershipStatus: membership.status,
          },
        });

        return {
          organizationId: invitation.organization_id,
          membershipId: membership.id,
          role: membership.role,
        };
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  private isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  }
}
