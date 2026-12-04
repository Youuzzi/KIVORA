import { Injectable, NotFoundException } from '@nestjs/common';
import type { MembershipRole, MembershipStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AuthorizationDecisionService } from '../identity/authorization-decision.service';
import type { CustomerAuthorizationPrincipal } from '../identity/authorization-policy.service';

export interface CurrentOrganizationSummary {
  id: string;
  slug: string;
  displayName: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CurrentOrganizationMember {
  membershipId: string;
  userId: string;
  email: string;
  role: MembershipRole;
  status: MembershipStatus;
  emailVerified: boolean;
  joinedAt: Date;
}

@Injectable()
export class CustomerOrganizationQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationDecisionService,
  ) {}

  async getCurrentOrganizationContext(
    principal: CustomerAuthorizationPrincipal,
  ): Promise<Pick<CurrentOrganizationSummary, 'id' | 'slug' | 'displayName' | 'status'>> {
    await this.authorization.authorizeCustomer(
      principal,
      'organization.context.read',
      { organizationId: principal.organizationId },
      { requestId: randomUUID() },
    );

    const organization = await this.prisma.organization.findFirst({
      where: {
        id: principal.organizationId,
        status: 'ACTIVE',
      },
      select: {
        id: true,
        slug: true,
        displayName: true,
        status: true,
      },
    });

    if (!organization) {
      throw new NotFoundException('Organization is not available.');
    }

    return organization;
  }

  async getCurrentOrganization(
    principal: CustomerAuthorizationPrincipal,
  ): Promise<CurrentOrganizationSummary> {
    await this.authorization.authorizeCustomer(
      principal,
      'organization.read',
      { organizationId: principal.organizationId },
      { requestId: randomUUID() },
    );

    const organization = await this.prisma.organization.findFirst({
      where: {
        id: principal.organizationId,
        status: 'ACTIVE',
      },
      select: {
        id: true,
        slug: true,
        displayName: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!organization) {
      throw new NotFoundException('Organization is not available.');
    }

    return organization;
  }

  async listCurrentOrganizationMembers(
    principal: CustomerAuthorizationPrincipal,
    query: { limit?: number; cursor?: string } = {},
  ): Promise<{
    items: CurrentOrganizationMember[];
    page: { limit: number; hasNextPage: boolean; nextCursor: string | null };
  }> {
    await this.authorization.authorizeCustomer(
      principal,
      'member.read',
      {
        organizationId: principal.organizationId,
        resourceOrganizationId: principal.organizationId,
      },
      { requestId: randomUUID() },
    );

    const limit = query.limit ?? 50;
    if (query.cursor) {
      const cursorMembership = await this.prisma.organizationMembership.findUnique({
        where: {
          organizationId_id: {
            organizationId: principal.organizationId,
            id: query.cursor,
          },
        },
        select: { id: true, status: true },
      });
      if (
        !cursorMembership ||
        (cursorMembership.status !== 'ACTIVE' && cursorMembership.status !== 'SUSPENDED')
      ) {
        throw new NotFoundException('Member cursor is not available.');
      }
    }

    const memberships = await this.prisma.organizationMembership.findMany({
      where: {
        organizationId: principal.organizationId,
        status: { in: ['ACTIVE', 'SUSPENDED'] },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      ...(query.cursor
        ? {
            cursor: {
              organizationId_id: {
                organizationId: principal.organizationId,
                id: query.cursor,
              },
            },
            skip: 1,
          }
        : {}),
      select: {
        id: true,
        userId: true,
        role: true,
        status: true,
        activatedAt: true,
        user: {
          select: {
            normalizedEmail: true,
            emailVerifiedAt: true,
          },
        },
      },
    });

    const hasNextPage = memberships.length > limit;
    const pageMemberships = memberships.slice(0, limit);
    const nextCursor = hasNextPage
      ? (pageMemberships[pageMemberships.length - 1]?.id ?? null)
      : null;
    return {
      items: pageMemberships.map((membership) => ({
        membershipId: membership.id,
        userId: membership.userId,
        email: membership.user.normalizedEmail,
        role: membership.role,
        status: membership.status,
        emailVerified: membership.user.emailVerifiedAt !== null,
        joinedAt: membership.activatedAt,
      })),
      page: {
        limit,
        hasNextPage,
        nextCursor,
      },
    };
  }
}
