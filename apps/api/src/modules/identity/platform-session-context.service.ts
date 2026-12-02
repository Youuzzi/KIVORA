import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { PlatformRole, Prisma } from '@prisma/client';
import type { PlatformAuthorizationPrincipal } from './authorization-policy.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface LockedPlatformSessionContext {
  session_id: string;
  user_id: string;
  staff_identity_id: string;
  principal_domain: string;
  assurance_level: string;
  assurance_at: Date | null;
  session_revoked_at: Date | null;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  user_status: string;
  staff_status: string;
  platform_role: PlatformRole;
  database_now: Date;
}

@Injectable()
export class PlatformSessionContextService {
  async lockActivePlatformSession(
    transaction: Prisma.TransactionClient,
    principal: PlatformAuthorizationPrincipal,
  ): Promise<LockedPlatformSessionContext> {
    if (
      principal.domain !== 'PLATFORM' ||
      principal.sessionPrincipalDomain !== 'PLATFORM' ||
      principal.staffStatus !== 'ACTIVE' ||
      principal.mfaVerified !== true ||
      !principal.sessionId ||
      !UUID_PATTERN.test(principal.sessionId)
    ) {
      throw new UnauthorizedException('Platform session is invalid or no longer available.');
    }

    const rows = await transaction.$queryRaw<LockedPlatformSessionContext[]>`
      SELECT
        session."id"::text AS "session_id",
        session."user_id"::text AS "user_id",
        session."platform_staff_identity_id"::text AS "staff_identity_id",
        session."principal_domain"::text AS "principal_domain",
        session."assurance_level"::text AS "assurance_level",
        session."assurance_at",
        session."revoked_at" AS "session_revoked_at",
        session."idle_expires_at",
        session."absolute_expires_at",
        account."status"::text AS "user_status",
        staff."status"::text AS "staff_status",
        assignment."role"::text AS "platform_role",
        clock_timestamp() AS "database_now"
      FROM "browser_sessions" AS session
      INNER JOIN "users" AS account ON account."id" = session."user_id"
      INNER JOIN "platform_staff_identities" AS staff
        ON staff."id" = session."platform_staff_identity_id"
        AND staff."user_id" = account."id"
      INNER JOIN "platform_role_assignments" AS assignment
        ON assignment."staff_identity_id" = staff."id"
        AND assignment."revoked_at" IS NULL
        AND assignment."effective_at" <= clock_timestamp()
      WHERE session."id" = ${principal.sessionId}::uuid
        AND session."user_id" = ${principal.userId}::uuid
        AND session."platform_staff_identity_id" = ${principal.staffIdentityId}::uuid
        AND session."principal_domain" = 'PLATFORM'
        AND session."organization_id" IS NULL
      FOR UPDATE OF session, account, staff, assignment
    `;

    const context = rows[0];
    if (
      rows.length !== 1 ||
      !context ||
      context.session_id !== principal.sessionId ||
      context.user_id !== principal.userId ||
      context.staff_identity_id !== principal.staffIdentityId ||
      context.principal_domain !== 'PLATFORM' ||
      context.assurance_level !== 'MFA_WEBAUTHN' ||
      !context.assurance_at ||
      context.assurance_at > context.database_now ||
      context.session_revoked_at !== null ||
      context.idle_expires_at <= context.database_now ||
      context.absolute_expires_at <= context.database_now ||
      context.user_status !== 'ACTIVE' ||
      context.staff_status !== 'ACTIVE' ||
      context.platform_role !== principal.role
    ) {
      throw new UnauthorizedException('Platform session is invalid or no longer available.');
    }

    return context;
  }
}
