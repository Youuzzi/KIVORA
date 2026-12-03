import { Injectable, Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AuthRateLimitKeyProvider } from './auth-rate-limit-key-provider';

export type AuthRateLimitAction =
  | 'EMAIL_VERIFICATION_ISSUE'
  | 'PASSWORD_RESET_ISSUE'
  | 'EMAIL_VERIFICATION_CONSUME'
  | 'PASSWORD_RESET_CONSUME'
  | 'CUSTOMER_LOGIN';

interface DimensionPolicy {
  maxAttempts: number;
  windowMs: number;
  blockMs: number;
}

interface ActionPolicy {
  account: DimensionPolicy;
  network: DimensionPolicy;
}

interface BucketResult {
  blocked_until: Date | null;
}

interface BucketUpdate {
  digest: string;
  keyVersion: string;
  policy: DimensionPolicy;
}

export interface AuthRateLimitDecision {
  allowed: boolean;
  retryAfterMs: number;
}

const HOUR_MS = 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const BUCKET_RETENTION_MS = 24 * HOUR_MS;

const RATE_LIMIT_POLICIES: Record<AuthRateLimitAction, ActionPolicy> = {
  EMAIL_VERIFICATION_ISSUE: {
    account: { maxAttempts: 3, windowMs: HOUR_MS, blockMs: HOUR_MS },
    network: { maxAttempts: 20, windowMs: HOUR_MS, blockMs: HOUR_MS },
  },
  PASSWORD_RESET_ISSUE: {
    account: { maxAttempts: 3, windowMs: HOUR_MS, blockMs: HOUR_MS },
    network: { maxAttempts: 20, windowMs: HOUR_MS, blockMs: HOUR_MS },
  },
  EMAIL_VERIFICATION_CONSUME: {
    account: { maxAttempts: 5, windowMs: FIFTEEN_MINUTES_MS, blockMs: FIFTEEN_MINUTES_MS },
    network: { maxAttempts: 30, windowMs: FIFTEEN_MINUTES_MS, blockMs: FIFTEEN_MINUTES_MS },
  },
  PASSWORD_RESET_CONSUME: {
    account: { maxAttempts: 5, windowMs: FIFTEEN_MINUTES_MS, blockMs: FIFTEEN_MINUTES_MS },
    network: { maxAttempts: 30, windowMs: FIFTEEN_MINUTES_MS, blockMs: FIFTEEN_MINUTES_MS },
  },
  CUSTOMER_LOGIN: {
    account: { maxAttempts: 5, windowMs: FIFTEEN_MINUTES_MS, blockMs: FIFTEEN_MINUTES_MS },
    network: { maxAttempts: 30, windowMs: FIFTEEN_MINUTES_MS, blockMs: FIFTEEN_MINUTES_MS },
  },
};

const UPSERT_BUCKET_SQL = `
  INSERT INTO "auth_rate_limit_buckets" (
    "bucket_key_digest",
    "key_version",
    "window_started_at",
    "hit_count",
    "blocked_until",
    "expires_at",
    "created_at",
    "updated_at"
  )
  VALUES (
    $1::char(64),
    $2,
    $3,
    1,
    NULL,
    $3 + make_interval(secs => ($4::double precision + $5::double precision + $6::double precision) / 1000.0),
    $3,
    $3
  )
  ON CONFLICT ("bucket_key_digest") DO UPDATE
  SET
    "window_started_at" = CASE
      WHEN "auth_rate_limit_buckets"."window_started_at"
        + make_interval(secs => $4::double precision / 1000.0) <= $3
      THEN $3
      ELSE "auth_rate_limit_buckets"."window_started_at"
    END,
    "hit_count" = CASE
      WHEN "auth_rate_limit_buckets"."window_started_at"
        + make_interval(secs => $4::double precision / 1000.0) <= $3
      THEN 1
      ELSE LEAST("auth_rate_limit_buckets"."hit_count"::bigint + 1, 2147483647)::integer
    END,
    "blocked_until" = CASE
      WHEN "auth_rate_limit_buckets"."blocked_until" > $3
      THEN "auth_rate_limit_buckets"."blocked_until"
      WHEN "auth_rate_limit_buckets"."window_started_at"
        + make_interval(secs => $4::double precision / 1000.0) <= $3
      THEN NULL
      WHEN "auth_rate_limit_buckets"."hit_count" + 1 > $7::integer
      THEN $3 + make_interval(secs => $5::double precision / 1000.0)
      ELSE "auth_rate_limit_buckets"."blocked_until"
    END,
    "expires_at" = CASE
      WHEN "auth_rate_limit_buckets"."window_started_at"
        + make_interval(secs => $4::double precision / 1000.0) <= $3
      THEN $3 + (make_interval(secs => ($4::double precision + $5::double precision + $6::double precision) / 1000.0))
      ELSE "auth_rate_limit_buckets"."expires_at"
    END,
    "updated_at" = $3
  RETURNING "blocked_until"
`;

@Injectable()
export class AuthRateLimitService {
  private readonly logger = new Logger(AuthRateLimitService.name);
  private cleanupCounter = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly keyProvider: AuthRateLimitKeyProvider,
  ) {}

  async consume(
    action: AuthRateLimitAction,
    accountIdentifier: string | null,
    networkIdentifier: string,
  ): Promise<AuthRateLimitDecision> {
    this.assertIdentifier(networkIdentifier, 'network');
    if (accountIdentifier !== null) {
      this.assertIdentifier(accountIdentifier, 'account');
    }

    const policy = RATE_LIMIT_POLICIES[action];
    const dimensions: Array<{
      scope: 'account' | 'network';
      identifier: string;
      policy: DimensionPolicy;
    }> = [
      {
        scope: 'network',
        identifier: networkIdentifier,
        policy: policy.network,
      },
    ];

    if (accountIdentifier !== null) {
      dimensions.push({
        scope: 'account',
        identifier: accountIdentifier,
        policy: policy.account,
      });
    }

    const updates: BucketUpdate[] = [];
    for (const dimension of dimensions) {
      for (const key of this.keyProvider.getKeys()) {
        const digest = createHmac('sha256', key.secret)
          .update(
            `${key.version}\u0000${action}\u0000${dimension.scope}\u0000${dimension.identifier}`,
            'utf8',
          )
          .digest('hex');
        updates.push({
          digest,
          keyVersion: key.version,
          policy: dimension.policy,
        });
      }
    }
    updates.sort((left, right) => left.digest.localeCompare(right.digest));

    const now = new Date();
    let retryAfterMs = 0;
    await this.prisma.$transaction(
      async (transaction) => {
        for (const update of updates) {
          const rows = await transaction.$queryRawUnsafe<BucketResult[]>(
            UPSERT_BUCKET_SQL,
            update.digest,
            update.keyVersion,
            now,
            update.policy.windowMs,
            update.policy.blockMs,
            BUCKET_RETENTION_MS,
            update.policy.maxAttempts,
          );
          const blockedUntil = rows[0]?.blocked_until;
          if (blockedUntil && blockedUntil.getTime() > now.getTime()) {
            retryAfterMs = Math.max(retryAfterMs, blockedUntil.getTime() - now.getTime());
          }
        }
      },
      { maxWait: 5000, timeout: 10000 },
    );

    this.cleanupCounter += 1;
    if (this.cleanupCounter >= 100) {
      this.cleanupCounter = 0;
      try {
        await this.cleanupExpiredBuckets();
      } catch {
        this.logger.warn('Unable to clean expired authentication rate-limit buckets.');
      }
    }

    return { allowed: retryAfterMs === 0, retryAfterMs };
  }

  async cleanupExpiredBuckets(batchSize = 1000): Promise<number> {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
      throw new Error('Rate-limit cleanup batch size must be between 1 and 1000.');
    }

    return this.prisma.$executeRawUnsafe(
      `DELETE FROM "auth_rate_limit_buckets"
       WHERE "bucket_key_digest" IN (
         SELECT "bucket_key_digest"
         FROM "auth_rate_limit_buckets"
         WHERE "expires_at" <= $1
         ORDER BY "expires_at"
         LIMIT $2::integer
         FOR UPDATE SKIP LOCKED
       )`,
      new Date(),
      batchSize,
    );
  }

  private assertIdentifier(value: string, dimension: string): void {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value !== value.trim() ||
      Buffer.byteLength(value, 'utf8') > 512 ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      throw new Error(`Authentication rate limit ${dimension} identifier is invalid.`);
    }
  }
}
