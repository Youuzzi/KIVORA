import { Injectable, UnauthorizedException } from '@nestjs/common';
import type {
  MembershipRole,
  MembershipStatus,
  PlatformRole,
  PlatformStaffStatus,
  SessionPrincipalDomain,
} from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import type {
  CustomerAuthorizationPrincipal,
  PlatformAuthorizationPrincipal,
} from './authorization-policy.service';

interface SessionRecord {
  user_id: string;
  principal_domain: SessionPrincipalDomain;
  organization_id: string | null;
  platform_staff_identity_id: string | null;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  revoked_at: Date | null;
  user_status: string;
}

interface CustomerSessionRecord extends SessionRecord {
  id: string;
  last_seen_at: Date;
  membership_id: string;
  membership_role: MembershipRole;
  membership_status: MembershipStatus;
  organization_status: string;
}

interface PlatformSessionRecord extends SessionRecord {
  session_id: string;
  staff_status: PlatformStaffStatus;
  assurance_level: string;
  assurance_at: Date | null;
  platform_role: PlatformRole;
}

const INVALID_SESSION_MESSAGE = 'Session is invalid or no longer available.';

@Injectable()
export class SessionPrincipalResolver {
  constructor(private readonly prisma: PrismaService) {}

  async resolveCustomer(rawToken: string): Promise<CustomerAuthorizationPrincipal> {
    const tokenDigest = this.digestToken(rawToken);

    return this.prisma.$transaction(
      async (transaction) => {
        const rows = await transaction.$queryRawUnsafe<CustomerSessionRecord[]>(
          `SELECT
             session."id",
             session."user_id",
             session."principal_domain",
             session."organization_id",
             session."platform_staff_identity_id",
             session."idle_expires_at",
             session."absolute_expires_at",
             session."last_seen_at",
             session."revoked_at",
             account."status" AS "user_status",
             membership."id" AS "membership_id",
             membership."role" AS "membership_role",
             membership."status" AS "membership_status",
             organization."status" AS "organization_status"
           FROM "browser_sessions" AS session
           INNER JOIN "users" AS account ON account."id" = session."user_id"
           INNER JOIN "organizations" AS organization
             ON organization."id" = session."organization_id"
           INNER JOIN "organization_memberships" AS membership
             ON membership."organization_id" = organization."id"
             AND membership."user_id" = account."id"
           WHERE session."token_digest" = $1::char(64)
             AND session."principal_domain" = 'CUSTOMER'`,
          tokenDigest,
        );

        const session = rows[0];
        if (rows.length !== 1 || !session) {
          throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
        }

        const now = new Date();
        if (
          session.principal_domain !== 'CUSTOMER' ||
          !session.organization_id ||
          session.platform_staff_identity_id !== null ||
          session.revoked_at !== null ||
          session.idle_expires_at <= now ||
          session.absolute_expires_at <= now ||
          session.user_status !== 'ACTIVE' ||
          session.organization_status !== 'ACTIVE' ||
          session.membership_status !== 'ACTIVE'
        ) {
          throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
        }

        const idleRefreshDue = session.last_seen_at.getTime() <= now.getTime() - 5 * 60 * 1000;
        if (idleRefreshDue) {
          const updatedCount = await transaction.$executeRawUnsafe(
            `UPDATE "browser_sessions"
             SET
               "last_seen_at" = $2,
               "idle_expires_at" = LEAST(
                 $2::timestamptz + INTERVAL '30 minutes',
                 "absolute_expires_at"
               )
             WHERE "id" = $1::uuid
               AND "revoked_at" IS NULL
               AND "idle_expires_at" > $2
               AND "absolute_expires_at" > $2
               AND "last_seen_at" <= $2::timestamptz - INTERVAL '5 minutes'`,
            session.id,
            now,
          );

          if (updatedCount === 0) {
            const currentSessions = await transaction.$queryRawUnsafe<
              Array<{
                idle_expires_at: Date;
                absolute_expires_at: Date;
                revoked_at: Date | null;
              }>
            >(
              `SELECT "idle_expires_at", "absolute_expires_at", "revoked_at"
               FROM "browser_sessions"
               WHERE "id" = $1::uuid`,
              session.id,
            );
            const current = currentSessions[0];
            if (
              !current ||
              current.revoked_at !== null ||
              current.idle_expires_at <= now ||
              current.absolute_expires_at <= now
            ) {
              throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
            }
          }
        }

        return {
          domain: 'CUSTOMER',
          sessionPrincipalDomain: 'CUSTOMER' as SessionPrincipalDomain,
          userId: session.user_id,
          organizationId: session.organization_id,
          membershipId: session.membership_id,
          sessionId: session.id,
          role: session.membership_role,
          membershipStatus: session.membership_status,
        };
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  async resolvePlatform(rawToken: string): Promise<PlatformAuthorizationPrincipal> {
    const tokenDigest = this.digestToken(rawToken);
    const now = new Date();
    const rows = await this.prisma.$queryRawUnsafe<PlatformSessionRecord[]>(
      `SELECT
         session."id" AS "session_id",
         session."user_id",
         session."principal_domain",
         session."organization_id",
         session."platform_staff_identity_id",
         session."idle_expires_at",
         session."absolute_expires_at",
         session."revoked_at",
         session."assurance_level",
         session."assurance_at",
         account."status" AS "user_status",
         staff."status" AS "staff_status",
         assignment."role" AS "platform_role"
       FROM "browser_sessions" AS session
       INNER JOIN "users" AS account ON account."id" = session."user_id"
       INNER JOIN "platform_staff_identities" AS staff
         ON staff."id" = session."platform_staff_identity_id"
         AND staff."user_id" = account."id"
       INNER JOIN "platform_role_assignments" AS assignment
         ON assignment."staff_identity_id" = staff."id"
         AND assignment."revoked_at" IS NULL
         AND assignment."effective_at" <= $2
       WHERE session."token_digest" = $1::char(64)
         AND session."principal_domain" = 'PLATFORM'`,
      tokenDigest,
      now,
    );

    const session = rows[0];
    if (rows.length !== 1 || !session) {
      throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
    }
    if (
      session.principal_domain !== 'PLATFORM' ||
      session.organization_id !== null ||
      !session.platform_staff_identity_id ||
      session.revoked_at !== null ||
      session.idle_expires_at <= now ||
      session.absolute_expires_at <= now ||
      session.user_status !== 'ACTIVE' ||
      session.staff_status !== 'ACTIVE' ||
      session.assurance_level !== 'MFA_WEBAUTHN' ||
      !session.assurance_at ||
      session.assurance_at > now
    ) {
      throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
    }

    return {
      domain: 'PLATFORM',
      sessionPrincipalDomain: 'PLATFORM' as SessionPrincipalDomain,
      userId: session.user_id,
      staffIdentityId: session.platform_staff_identity_id,
      sessionId: session.session_id,
      role: session.platform_role,
      staffStatus: session.staff_status,
      mfaVerified: true,
    };
  }

  private digestToken(rawToken: string): string {
    if (
      typeof rawToken !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(rawToken) ||
      Buffer.from(rawToken, 'base64url').length !== 32 ||
      Buffer.from(rawToken, 'base64url').toString('base64url') !== rawToken
    ) {
      throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
    }

    return createHash('sha256').update(rawToken, 'utf8').digest('hex');
  }
}
