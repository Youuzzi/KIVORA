import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';

const CUSTOMER_IDLE_TTL_MS = 30 * 60 * 1000;
const INVALID_SESSION_MESSAGE = 'Customer session is invalid or no longer available.';

interface LockedCustomerSession {
  id: string;
  user_id: string;
  organization_id: string;
  token_digest: string;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  revoked_at: Date | null;
  assurance_level: 'PASSWORD' | 'MFA_WEBAUTHN';
  assurance_at: Date | null;
  user_status: string;
  organization_status: string;
  membership_status: string;
}

export interface RotatedCustomerSession {
  sessionId: string;
  rawToken: string;
  expiresAt: Date;
}

@Injectable()
export class CustomerSessionLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: SecurityAuditService,
  ) {}

  async rotate(rawToken: string, requestId?: string): Promise<RotatedCustomerSession> {
    const tokenDigest = this.digestToken(rawToken);

    const rotated = await this.prisma.$transaction(
      async (transaction) => {
        const rows = await transaction.$queryRawUnsafe<LockedCustomerSession[]>(
          `SELECT
             session."id",
             session."user_id",
             session."organization_id",
             session."token_digest",
             session."idle_expires_at",
             session."absolute_expires_at",
             session."revoked_at",
             session."assurance_level",
             session."assurance_at",
             account."status" AS "user_status",
             organization."status" AS "organization_status",
             membership."status" AS "membership_status"
           FROM "browser_sessions" AS session
           INNER JOIN "users" AS account ON account."id" = session."user_id"
           INNER JOIN "organizations" AS organization
             ON organization."id" = session."organization_id"
           INNER JOIN "organization_memberships" AS membership
             ON membership."organization_id" = organization."id"
             AND membership."user_id" = account."id"
           WHERE session."token_digest" = $1::char(64)
             AND session."principal_domain" = 'CUSTOMER'
           FOR UPDATE OF session, account, organization, membership`,
          tokenDigest,
        );
        const current = rows[0];
        const now = new Date();

        if (
          rows.length !== 1 ||
          !current ||
          current.revoked_at !== null ||
          current.idle_expires_at <= now ||
          current.absolute_expires_at <= now ||
          current.user_status !== 'ACTIVE' ||
          current.organization_status !== 'ACTIVE' ||
          current.membership_status !== 'ACTIVE'
        ) {
          throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
        }

        const rawSuccessorToken = randomBytes(32).toString('base64url');
        const successorDigest = createHash('sha256')
          .update(rawSuccessorToken, 'utf8')
          .digest('hex');
        const idleExpiresAt = new Date(
          Math.min(now.getTime() + CUSTOMER_IDLE_TTL_MS, current.absolute_expires_at.getTime()),
        );

        await transaction.browserSession.update({
          where: { id: current.id },
          data: { revokedAt: now, revocationReason: 'ROTATED' },
        });

        const successor = await transaction.browserSession.create({
          data: {
            userId: current.user_id,
            principalDomain: 'CUSTOMER',
            organizationId: current.organization_id,
            tokenDigest: successorDigest,
            idleExpiresAt,
            absoluteExpiresAt: current.absolute_expires_at,
            lastSeenAt: now,
            assuranceLevel: current.assurance_level,
            assuranceAt: current.assurance_at,
            rotatedFromSessionId: current.id,
            createdAt: now,
          },
        });

        await this.audit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: current.user_id,
          organizationId: current.organization_id,
          sessionId: successor.id,
          eventType: 'AUTHENTICATION.CUSTOMER_SESSION_ROTATED',
          targetType: 'BROWSER_SESSION',
          targetId: successor.id,
          outcome: 'SUCCEEDED',
          requestId,
          metadata: { authMethod: current.assurance_level },
        });

        return {
          sessionId: successor.id,
          rawToken: rawSuccessorToken,
          expiresAt: current.absolute_expires_at,
        };
      },
      { maxWait: 5000, timeout: 10000 },
    );

    return rotated;
  }

  async logout(rawToken: string, requestId?: string): Promise<{ revoked: boolean }> {
    const tokenDigest = this.digestToken(rawToken);

    return this.prisma.$transaction(
      async (transaction) => {
        const rows = await transaction.$queryRawUnsafe<LockedCustomerSession[]>(
          `SELECT
             session."id",
             session."user_id",
             session."organization_id",
             session."token_digest",
             session."idle_expires_at",
             session."absolute_expires_at",
             session."revoked_at",
             session."assurance_level",
             session."assurance_at",
             account."status" AS "user_status",
             organization."status" AS "organization_status",
             membership."status" AS "membership_status"
           FROM "browser_sessions" AS session
           INNER JOIN "users" AS account ON account."id" = session."user_id"
           INNER JOIN "organizations" AS organization
             ON organization."id" = session."organization_id"
           INNER JOIN "organization_memberships" AS membership
             ON membership."organization_id" = organization."id"
             AND membership."user_id" = account."id"
           WHERE session."token_digest" = $1::char(64)
             AND session."principal_domain" = 'CUSTOMER'
           FOR UPDATE OF session`,
          tokenDigest,
        );
        const current = rows[0];

        if (rows.length !== 1 || !current || current.revoked_at !== null) {
          return { revoked: false };
        }

        const now = new Date();
        await transaction.browserSession.update({
          where: { id: current.id },
          data: { revokedAt: now, revocationReason: 'LOGOUT' },
        });

        await this.audit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: current.user_id,
          organizationId: current.organization_id,
          sessionId: current.id,
          eventType: 'AUTHENTICATION.CUSTOMER_SESSION_REVOKED',
          targetType: 'BROWSER_SESSION',
          targetId: current.id,
          outcome: 'SUCCEEDED',
          requestId,
          metadata: { authMethod: current.assurance_level },
        });

        return { revoked: true };
      },
      { maxWait: 5000, timeout: 10000 },
    );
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
