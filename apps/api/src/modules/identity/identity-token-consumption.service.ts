import { HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { PasswordHasher } from './password-hasher';
import { AuthRateLimitService, AuthRateLimitAction } from './auth-rate-limit.service';
import { SecurityAuditService } from '../audit/security-audit.service';

interface TokenOwnerRecord {
  user_id: string;
}

interface UserRecord {
  id: string;
  normalized_email: string;
  status: string;
  email_verified_at: Date | null;
}

interface SingleUseTokenRecord {
  id: string;
  normalized_email: string;
  expires_at: Date;
  consumed_at: Date | null;
}

const INVALID_TOKEN_MESSAGE = 'Token is invalid or no longer available.';
const MAX_PASSWORD_BYTES = 128;
const MIN_PASSWORD_BYTES = 12;

@Injectable()
export class IdentityTokenConsumptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordHasher: PasswordHasher,
    private readonly rateLimit: AuthRateLimitService,
    private readonly audit: SecurityAuditService,
  ) {}

  async consumeEmailVerification(rawToken: string, networkIdentifier: string): Promise<void> {
    const tokenDigest = await this.digestTokenWithRateLimit(
      rawToken,
      'EMAIL_VERIFICATION_CONSUME',
      networkIdentifier,
    );
    const owner = await this.findTokenOwner('email_verification_tokens', tokenDigest);
    await this.enforceRateLimit(
      'EMAIL_VERIFICATION_CONSUME',
      owner?.user_id ?? null,
      networkIdentifier,
    );
    if (!owner) {
      throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
    }

    await this.prisma.$transaction(
      async (transaction) => {
        const users = await transaction.$queryRawUnsafe<UserRecord[]>(
          'SELECT "id", "normalized_email", "status", "email_verified_at" FROM "users" WHERE "id" = $1::uuid FOR UPDATE',
          owner.user_id,
        );
        const user = users[0];
        const tokens = await transaction.$queryRawUnsafe<SingleUseTokenRecord[]>(
          'SELECT "id", "normalized_email", "expires_at", "consumed_at" FROM "email_verification_tokens" WHERE "token_digest" = $1::char(64) FOR UPDATE',
          tokenDigest,
        );
        const token = tokens[0];
        const now = new Date();

        if (
          !user ||
          user.status !== 'ACTIVE' ||
          user.email_verified_at ||
          !token ||
          token.consumed_at ||
          token.expires_at <= now ||
          token.normalized_email !== user.normalized_email
        ) {
          throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
        }

        await transaction.user.update({
          where: { id: user.id },
          data: { emailVerifiedAt: now },
        });
        await transaction.emailVerificationToken.updateMany({
          where: { userId: user.id, consumedAt: null },
          data: { consumedAt: now },
        });

        await this.audit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: user.id,
          eventType: 'IDENTITY.EMAIL_VERIFICATION_COMPLETED',
          targetType: 'IDENTITY_TOKEN',
          targetId: token.id,
          outcome: 'SUCCEEDED',
        });
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  async consumePasswordReset(
    rawToken: string,
    newPassword: string,
    networkIdentifier: string,
  ): Promise<{ revokedSessionCount: number }> {
    const tokenDigest = await this.digestTokenWithRateLimit(
      rawToken,
      'PASSWORD_RESET_CONSUME',
      networkIdentifier,
    );
    const owner = await this.findTokenOwner('password_reset_tokens', tokenDigest);
    await this.enforceRateLimit(
      'PASSWORD_RESET_CONSUME',
      owner?.user_id ?? null,
      networkIdentifier,
    );
    if (!owner) {
      throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
    }
    if (
      typeof newPassword !== 'string' ||
      Buffer.byteLength(newPassword, 'utf8') < MIN_PASSWORD_BYTES ||
      Buffer.byteLength(newPassword, 'utf8') > MAX_PASSWORD_BYTES
    ) {
      throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
    }

    const passwordHash = await this.passwordHasher.hash(newPassword);
    if (
      typeof passwordHash !== 'string' ||
      !passwordHash.startsWith('$argon2id$') ||
      passwordHash.length > 255
    ) {
      throw new Error('PasswordHasher must return a valid Argon2id encoded hash.');
    }

    return this.prisma.$transaction(
      async (transaction) => {
        const users = await transaction.$queryRawUnsafe<UserRecord[]>(
          'SELECT "id", "normalized_email", "status", "email_verified_at" FROM "users" WHERE "id" = $1::uuid FOR UPDATE',
          owner.user_id,
        );
        const user = users[0];
        const tokens = await transaction.$queryRawUnsafe<SingleUseTokenRecord[]>(
          'SELECT "id", "normalized_email", "expires_at", "consumed_at" FROM "password_reset_tokens" WHERE "token_digest" = $1::char(64) FOR UPDATE',
          tokenDigest,
        );
        const token = tokens[0];
        const now = new Date();

        if (
          !user ||
          user.status !== 'ACTIVE' ||
          !token ||
          token.consumed_at ||
          token.expires_at <= now ||
          token.normalized_email !== user.normalized_email
        ) {
          throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
        }

        await transaction.user.update({
          where: { id: user.id },
          data: { passwordHash },
        });
        const revokedSessions = await transaction.browserSession.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: {
            revokedAt: now,
            revocationReason: 'CREDENTIAL_RESET',
          },
        });
        await transaction.passwordResetToken.updateMany({
          where: { userId: user.id, consumedAt: null },
          data: { consumedAt: now },
        });

        await this.audit.record(transaction, {
          actorDomain: 'CUSTOMER',
          actorUserId: user.id,
          eventType: 'IDENTITY.PASSWORD_RESET_COMPLETED',
          targetType: 'IDENTITY_TOKEN',
          targetId: token.id,
          outcome: 'SUCCEEDED',
          metadata: { sessionRevokedCount: revokedSessions.count },
        });

        return { revokedSessionCount: revokedSessions.count };
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  private async findTokenOwner(
    table: 'email_verification_tokens' | 'password_reset_tokens',
    tokenDigest: string,
  ): Promise<TokenOwnerRecord | undefined> {
    const rows = await this.prisma.$queryRawUnsafe<TokenOwnerRecord[]>(
      `SELECT "user_id" FROM "${table}" WHERE "token_digest" = $1::char(64)`,
      tokenDigest,
    );
    return rows[0];
  }

  private async digestTokenWithRateLimit(
    rawToken: string,
    action: AuthRateLimitAction,
    networkIdentifier: string,
  ): Promise<string> {
    try {
      return this.digestToken(rawToken);
    } catch {
      await this.enforceRateLimit(action, null, networkIdentifier);
      throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
    }
  }

  private async enforceRateLimit(
    action: AuthRateLimitAction,
    accountIdentifier: string | null,
    networkIdentifier: string,
  ): Promise<void> {
    const decision = await this.rateLimit.consume(action, accountIdentifier, networkIdentifier);
    if (!decision.allowed) {
      throw new HttpException('Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private digestToken(rawToken: string): string {
    if (
      typeof rawToken !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(rawToken) ||
      Buffer.from(rawToken, 'base64url').length !== 32 ||
      Buffer.from(rawToken, 'base64url').toString('base64url') !== rawToken
    ) {
      throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
    }

    return createHash('sha256').update(rawToken, 'utf8').digest('hex');
  }
}
