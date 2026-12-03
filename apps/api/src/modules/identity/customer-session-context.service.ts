import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CustomerAuthorizationPrincipal } from './authorization-policy.service';

interface LockedCustomerSessionRow {
  database_now: Date;
}

@Injectable()
export class CustomerSessionContextService {
  async lockActiveCustomerSession(
    transaction: Prisma.TransactionClient,
    principal: CustomerAuthorizationPrincipal,
  ): Promise<{ databaseNow: Date }> {
    if (
      principal.domain !== 'CUSTOMER' ||
      principal.sessionPrincipalDomain !== 'CUSTOMER' ||
      principal.membershipStatus !== 'ACTIVE' ||
      !principal.sessionId ||
      !principal.userId ||
      !principal.organizationId ||
      !principal.membershipId
    ) {
      throw new UnauthorizedException('A current CUSTOMER session is required.');
    }

    const rows = await transaction.$queryRaw<LockedCustomerSessionRow[]>`
      SELECT clock_timestamp() AS "database_now"
        FROM "browser_sessions" AS session
        INNER JOIN "users" AS account
          ON account."id" = session."user_id"
        INNER JOIN "organizations" AS organization
          ON organization."id" = session."organization_id"
        INNER JOIN "organization_memberships" AS membership
          ON membership."organization_id" = organization."id"
          AND membership."user_id" = account."id"
       WHERE session."id" = ${principal.sessionId}::uuid
         AND session."user_id" = ${principal.userId}::uuid
         AND session."organization_id" = ${principal.organizationId}::uuid
         AND session."principal_domain" = 'CUSTOMER'
         AND session."platform_staff_identity_id" IS NULL
         AND session."revoked_at" IS NULL
         AND session."idle_expires_at" > clock_timestamp()
         AND session."absolute_expires_at" > clock_timestamp()
         AND account."status" = 'ACTIVE'
         AND organization."status" = 'ACTIVE'
         AND membership."id" = ${principal.membershipId}::uuid
         AND membership."status" = 'ACTIVE'
         AND membership."role" = ${principal.role}::membership_role
       FOR UPDATE OF session, account, organization, membership
    `;

    const row = rows[0];
    if (!row) {
      throw new UnauthorizedException('The CUSTOMER session or membership is no longer active.');
    }

    return { databaseNow: row.database_now };
  }
}
