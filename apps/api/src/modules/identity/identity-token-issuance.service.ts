import { Injectable } from '@nestjs/common';
import { isEmail, isUUID } from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { EmailOutboxService } from '../email/email-outbox.service';
import { AuthRateLimitService } from './auth-rate-limit.service';
import { SecurityAuditService } from '../audit/security-audit.service';

const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

interface IdentityTokenUserRecord {
  id: string;
  normalized_email: string;
  password_hash: string | null;
  email_verified_at: Date | null;
  status: string;
}

@Injectable()
export class IdentityTokenIssuanceService {
  private readonly publicWebBaseUrl: URL;

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailOutbox: EmailOutboxService,
    private readonly rateLimit: AuthRateLimitService,
    private readonly audit: SecurityAuditService,
    publicWebBaseUrl: string,
  ) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(publicWebBaseUrl);
    } catch {
      throw new Error('The public application URL is invalid.');
    }

    const isLocalHttp =
      parsedUrl.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsedUrl.hostname);
    if (
      (parsedUrl.protocol !== 'https:' && !isLocalHttp) ||
      parsedUrl.username ||
      parsedUrl.password ||
      parsedUrl.search ||
      parsedUrl.hash
    ) {
      throw new Error(
        'The public application URL must be HTTPS and contain no credentials or query.',
      );
    }
    this.publicWebBaseUrl = parsedUrl;
  }

  async issueEmailVerification(userId: string, networkIdentifier: string): Promise<void> {
    if (!isUUID(userId)) {
      await this.rateLimit.consume('EMAIL_VERIFICATION_ISSUE', null, networkIdentifier);
      return;
    }

    const rateLimit = await this.rateLimit.consume(
      'EMAIL_VERIFICATION_ISSUE',
      userId,
      networkIdentifier,
    );
    if (!rateLimit.allowed) {
      return;
    }

    await this.prisma.$transaction(async (transaction) => {
      const users = await transaction.$queryRawUnsafe<IdentityTokenUserRecord[]>(
        'SELECT "id", "normalized_email", "password_hash", "email_verified_at", "status" FROM "users" WHERE "id" = $1::uuid FOR UPDATE',
        userId,
      );
      const user = users[0];
      if (!user || user.status !== 'ACTIVE' || user.email_verified_at) {
        return;
      }

      const rawToken = randomBytes(32).toString('base64url');
      const tokenDigest = createHash('sha256').update(rawToken, 'utf8').digest('hex');
      const now = new Date();
      const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_TTL_MS);

      const token = await transaction.emailVerificationToken.create({
        data: {
          userId: user.id,
          normalizedEmail: user.normalized_email,
          tokenDigest,
          expiresAt,
          createdAt: now,
        },
      });

      await this.emailOutbox.enqueueInTransaction(transaction, {
        recipientEmail: user.normalized_email,
        templateKey: 'identity.email-verification',
        payload: {
          verificationUrl: this.actionUrl('/verify-email', rawToken),
          expiresAt: expiresAt.toISOString(),
        },
      });

      await this.audit.record(transaction, {
        actorDomain: 'CUSTOMER',
        actorUserId: user.id,
        eventType: 'IDENTITY.EMAIL_VERIFICATION_TOKEN_ISSUED',
        targetType: 'IDENTITY_TOKEN',
        targetId: token.id,
        outcome: 'SUCCEEDED',
      });
    });
  }

  async requestPasswordReset(email: string, networkIdentifier: string): Promise<void> {
    if (typeof email !== 'string') {
      await this.rateLimit.consume('PASSWORD_RESET_ISSUE', null, networkIdentifier);
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!isEmail(normalizedEmail)) {
      await this.rateLimit.consume('PASSWORD_RESET_ISSUE', null, networkIdentifier);
      return;
    }

    const rateLimit = await this.rateLimit.consume(
      'PASSWORD_RESET_ISSUE',
      normalizedEmail,
      networkIdentifier,
    );
    if (!rateLimit.allowed) {
      return;
    }

    await this.prisma.$transaction(async (transaction) => {
      const users = await transaction.$queryRawUnsafe<IdentityTokenUserRecord[]>(
        'SELECT "id", "normalized_email", "password_hash", "email_verified_at", "status" FROM "users" WHERE "normalized_email" = $1 FOR UPDATE',
        normalizedEmail,
      );
      const user = users[0];
      if (!user || user.status !== 'ACTIVE' || !user.password_hash) {
        return;
      }

      const rawToken = randomBytes(32).toString('base64url');
      const tokenDigest = createHash('sha256').update(rawToken, 'utf8').digest('hex');
      const now = new Date();
      const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);

      const token = await transaction.passwordResetToken.create({
        data: {
          userId: user.id,
          normalizedEmail: user.normalized_email,
          tokenDigest,
          expiresAt,
          createdAt: now,
        },
      });

      await this.emailOutbox.enqueueInTransaction(transaction, {
        recipientEmail: user.normalized_email,
        templateKey: 'identity.password-reset',
        payload: {
          resetUrl: this.actionUrl('/reset-password', rawToken),
          expiresAt: expiresAt.toISOString(),
        },
      });

      await this.audit.record(transaction, {
        actorDomain: 'CUSTOMER',
        actorUserId: user.id,
        eventType: 'IDENTITY.PASSWORD_RESET_TOKEN_ISSUED',
        targetType: 'IDENTITY_TOKEN',
        targetId: token.id,
        outcome: 'SUCCEEDED',
      });
    });
  }

  private actionUrl(path: string, rawToken: string): string {
    const url = new URL(path, this.publicWebBaseUrl);
    url.searchParams.set('token', rawToken);
    return url.toString();
  }
}
