CREATE TABLE "auth_rate_limit_buckets" (
  "bucket_key_digest" CHAR(64) PRIMARY KEY,
  "key_version" VARCHAR(64) NOT NULL,
  "window_started_at" TIMESTAMPTZ(3) NOT NULL,
  "hit_count" INTEGER NOT NULL,
  "blocked_until" TIMESTAMPTZ(3),
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "auth_rate_limit_buckets_digest_format_check"
    CHECK ("bucket_key_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "auth_rate_limit_buckets_key_version_check"
    CHECK ("key_version" ~ '^[A-Za-z0-9._-]{1,64}$'),
  CONSTRAINT "auth_rate_limit_buckets_hit_count_check"
    CHECK ("hit_count" BETWEEN 1 AND 2147483647),
  CONSTRAINT "auth_rate_limit_buckets_expiry_check"
    CHECK ("expires_at" > "window_started_at"),
  CONSTRAINT "auth_rate_limit_buckets_block_check"
    CHECK ("blocked_until" IS NULL OR "blocked_until" > "window_started_at")
);

CREATE INDEX "auth_rate_limit_buckets_expiry_idx"
  ON "auth_rate_limit_buckets" ("expires_at");

CREATE FUNCTION "protect_auth_rate_limit_bucket"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."bucket_key_digest" IS DISTINCT FROM OLD."bucket_key_digest"
    OR NEW."key_version" IS DISTINCT FROM OLD."key_version"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'Authentication rate limit bucket identity is immutable';
  END IF;

  IF NEW."window_started_at" < OLD."window_started_at" THEN
    RAISE EXCEPTION 'Authentication rate limit window cannot move backwards';
  END IF;

  IF NEW."window_started_at" = OLD."window_started_at"
    AND NEW."hit_count" < OLD."hit_count" THEN
    RAISE EXCEPTION 'Authentication rate limit counter cannot decrease within a window';
  END IF;

  IF NEW."window_started_at" > OLD."window_started_at"
    AND NEW."hit_count" <> 1 THEN
    RAISE EXCEPTION 'A new authentication rate limit window must start at one hit';
  END IF;

  IF NEW."window_started_at" = OLD."window_started_at"
    AND OLD."blocked_until" IS NOT NULL
    AND (NEW."blocked_until" IS NULL OR NEW."blocked_until" < OLD."blocked_until") THEN
    RAISE EXCEPTION 'Authentication rate limit block cannot be shortened within a window';
  END IF;

  IF NEW."window_started_at" > OLD."window_started_at"
    AND OLD."blocked_until" > NEW."window_started_at"
    AND NEW."blocked_until" IS DISTINCT FROM OLD."blocked_until" THEN
    RAISE EXCEPTION 'An active authentication rate limit block cannot be cleared';
  END IF;

  IF NEW."expires_at" < OLD."expires_at" THEN
    RAISE EXCEPTION 'Authentication rate limit bucket expiry cannot move backwards';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "auth_rate_limit_buckets_protect_update"
BEFORE UPDATE ON "auth_rate_limit_buckets"
FOR EACH ROW
EXECUTE FUNCTION "protect_auth_rate_limit_bucket"();
