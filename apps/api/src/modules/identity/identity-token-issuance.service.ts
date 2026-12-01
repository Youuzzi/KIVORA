import { Injectable } from '@nestjs/common';
import { isEmail, isUUID } from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { EmailOutboxService } from '../email/email-outbox.service';

const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

@Injectable()
export class IdentityTokenIssuanceService {
  private readonly publicWebBaseUrl: URL;

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailOutbox: EmailOutboxService,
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

  async issueEmailVerification(userId: string): Promise<void> {
    if (!isUUID(userId)) {
      return;
    }

    await this.prisma.$transaction(async (transaction) => {
      const user = await transaction.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          normalizedEmail: true,
          emailVerifiedAt: true,
          status: true,
        },
      });
      if (!user || user.status !== 'ACTIVE' || user.emailVerifiedAt) {
        return;
      }

      const rawToken = randomBytes(32).toString('base64url');
      const tokenDigest = createHash('sha256').update(rawToken, 'utf8').digest('hex');
      const now = new Date();
      const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_TTL_MS);

      await transaction.emailVerificationToken.create({
        data: {
          userId: user.id,
          normalizedEmail: user.normalizedEmail,
          tokenDigest,
          expiresAt,
          createdAt: now,
        },
      });

      await this.emailOutbox.enqueueInTransaction(transaction, {
        recipientEmail: user.normalizedEmail,
        templateKey: 'identity.email-verification',
        payload: {
          verificationUrl: this.actionUrl('/verify-email', rawToken),
          expiresAt: expiresAt.toISOString(),
        },
      });
    });
  }

  async requestPasswordReset(email: string): Promise<void> {
    if (typeof email !== 'string') {
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!isEmail(normalizedEmail)) {
      return;
    }

    await this.prisma.$transaction(async (transaction) => {
      const user = await transaction.user.findUnique({
        where: { normalizedEmail },
        select: {
          id: true,
          normalizedEmail: true,
          passwordHash: true,
          status: true,
        },
      });
      if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
        return;
      }

      const rawToken = randomBytes(32).toString('base64url');
      const tokenDigest = createHash('sha256').update(rawToken, 'utf8').digest('hex');
      const now = new Date();
      const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);

      await transaction.passwordResetToken.create({
        data: {
          userId: user.id,
          normalizedEmail: user.normalizedEmail,
          tokenDigest,
          expiresAt,
          createdAt: now,
        },
      });

      await this.emailOutbox.enqueueInTransaction(transaction, {
        recipientEmail: user.normalizedEmail,
        templateKey: 'identity.password-reset',
        payload: {
          resetUrl: this.actionUrl('/reset-password', rawToken),
          expiresAt: expiresAt.toISOString(),
        },
      });
    });
  }

  private actionUrl(path: string, rawToken: string): string {
    const url = new URL(path, this.publicWebBaseUrl);
    url.searchParams.set('token', rawToken);
    return url.toString();
  }
}
