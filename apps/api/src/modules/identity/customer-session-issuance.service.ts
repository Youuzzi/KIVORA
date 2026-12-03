import {
  HttpException,
  HttpStatus,
  Injectable,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { isEmail } from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';
import { AuthRateLimitService } from './auth-rate-limit.service';
import { PasswordHasher } from './password-hasher';

const CUSTOMER_IDLE_TTL_MS = 30 * 60 * 1000;
const CUSTOMER_ABSOLUTE_TTL_MS = 8 * 60 * 60 * 1000;
const INVALID_LOGIN_MESSAGE = 'Email, password, or workspace is incorrect.';
const ORGANIZATION_SLUG_PATTERN = /^(?:[a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/;

interface LoginUserRecord {
  id: string;
  normalizedEmail: string;
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
  status: string;
}

interface LockedLoginRecord {
  user_id: string;
  password_hash: string | null;
  email_verified_at: Date | null;
  user_status: string;
  organization_id: string;
  organization_status: string;
  membership_id: string;
  membership_status: string;
}

export interface CustomerLoginInput {
  email: string;
  password: string;
  organizationSlug: string;
  networkIdentifier: string;
  requestId?: string;
}

export interface IssuedCustomerSession {
  sessionId: string;
  rawToken: string;
  expiresAt: Date;
}

@Injectable()
export class CustomerSessionIssuanceService implements OnModuleInit {
  private dummyPasswordHash: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordHasher: PasswordHasher,
    private readonly rateLimit: AuthRateLimitService,
    private readonly audit: SecurityAuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    const dummyPassword = randomBytes(32).toString('base64url');
    this.dummyPasswordHash = await this.passwordHasher.hash(dummyPassword);
  }

  async login(input: CustomerLoginInput): Promise<IssuedCustomerSession> {
    const normalizedEmail =
      typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const validEmail =
      normalizedEmail.length <= 320 && isEmail(normalizedEmail, { allow_utf8_local_part: false });
    const organizationSlug =
      typeof input?.organizationSlug === 'string' ? input.organizationSlug.trim() : '';
    const validOrganizationSlug =
      organizationSlug.length <= 63 && ORGANIZATION_SLUG_PATTERN.test(organizationSlug);
    const password =
      typeof input?.password === 'string' &&
      Buffer.byteLength(input.password, 'utf8') >= 1 &&
      Buffer.byteLength(input.password, 'utf8') <= 128
        ? input.password
        : null;

    const rateLimit = await this.rateLimit.consume(
      'CUSTOMER_LOGIN',
      validEmail ? normalizedEmail : null,
      input?.networkIdentifier,
    );
    if (!rateLimit.allowed) {
      await this.recordDeniedLogin('RATE_LIMITED', input?.requestId);
      throw new HttpException('Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const dummyHash = this.requireDummyPasswordHash();
    if (!validEmail || !validOrganizationSlug || password === null) {
      await this.passwordHasher.verify(
        password ?? randomBytes(32).toString('base64url'),
        dummyHash,
      );
      await this.recordDeniedLogin('INVALID_CREDENTIALS', input?.requestId);
      throw new UnauthorizedException(INVALID_LOGIN_MESSAGE);
    }

    const user = await this.prisma.user.findUnique({
      where: { normalizedEmail },
      select: {
        id: true,
        normalizedEmail: true,
        passwordHash: true,
        emailVerifiedAt: true,
        status: true,
      },
    });

    const hashToVerify = user?.passwordHash ?? dummyHash;
    const passwordMatches = await this.passwordHasher.verify(password, hashToVerify);
    if (
      !user ||
      !user.passwordHash ||
      !passwordMatches ||
      user.status !== 'ACTIVE' ||
      !user.emailVerifiedAt
    ) {
      await this.recordDeniedLogin('INVALID_CREDENTIALS', input.requestId);
      throw new UnauthorizedException(INVALID_LOGIN_MESSAGE);
    }

    const issued = await this.prisma.$transaction(
      async (transaction) => {
        const rows = await transaction.$queryRawUnsafe<LockedLoginRecord[]>(
          `SELECT
             account."id" AS "user_id",
             account."password_hash",
             account."email_verified_at",
             account."status" AS "user_status",
             organization."id" AS "organization_id",
             organization."status" AS "organization_status",
             membership."id" AS "membership_id",
             membership."status" AS "membership_status"
           FROM "users" AS account
           INNER JOIN "organization_memberships" AS membership
             ON membership."user_id" = account."id"
           INNER JOIN "organizations" AS organization
             ON organization."id" = membership."organization_id"
           WHERE account."id" = $1::uuid
             AND organization."slug" = $2
           FOR UPDATE OF account, organization, membership`,
          user.id,
          organizationSlug,
        );
        const current = rows[0];

        if (
          rows.length !== 1 ||
          !current ||
          current.user_status !== 'ACTIVE' ||
          !current.email_verified_at ||
          current.membership_status !== 'ACTIVE' ||
          current.organization_status !== 'ACTIVE' ||
          current.password_hash !== user.passwordHash
        ) {
          return null;
        }

        const now = new Date();
        const expiresAt = new Date(now.getTime() + CUSTOMER_ABSOLUTE_TTL_MS);
        const rawToken = randomBytes(32).toString('base64url');
        const tokenDigest = createHash('sha256').update(rawToken, 'utf8').digest('hex');
        const idleExpiresAt = new Date(now.getTime() + CUSTOMER_IDLE_TTL_MS);

        const session = await transaction.browserSession.create({
          data: {
            userId: user.id,
            principalDomain: 'CUSTOMER',
            organizationId: current.organization_id,
            tokenDigest,
            idleExpiresAt,
            absoluteExpiresAt: expiresAt,
            lastSeenAt: now,
            assuranceLevel: 'PASSWORD',
            assuranceAt: null,
            createdAt: now,
          },
        });

        await this.audit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: user.id,
          organizationId: current.organization_id,
          sessionId: session.id,
          eventType: 'AUTHENTICATION.CUSTOMER_SESSION_ISSUED',
          targetType: 'BROWSER_SESSION',
          targetId: session.id,
          outcome: 'SUCCEEDED',
          requestId: input.requestId,
          metadata: { authMethod: 'PASSWORD' },
        });

        return { sessionId: session.id, rawToken, expiresAt };
      },
      { maxWait: 5000, timeout: 10000 },
    );

    if (!issued) {
      await this.recordDeniedLogin('INVALID_CREDENTIALS', input.requestId);
      throw new UnauthorizedException(INVALID_LOGIN_MESSAGE);
    }

    return issued;
  }

  private requireDummyPasswordHash(): string {
    if (!this.dummyPasswordHash) {
      throw new Error('Customer session issuance has not completed initialization.');
    }
    return this.dummyPasswordHash;
  }

  private async recordDeniedLogin(failureCategory: string, requestId?: string): Promise<void> {
    await this.prisma.$transaction((transaction) =>
      this.audit.record(transaction, {
        actorDomain: 'SYSTEM',
        eventType: 'AUTHENTICATION.CUSTOMER_LOGIN_DENIED',
        targetType: 'IDENTITY',
        outcome: 'DENIED',
        reasonCode: failureCategory,
        requestId,
        metadata: {
          authMethod: 'PASSWORD',
          failureCategory,
        },
      }),
    );
  }
}
