CREATE TABLE "email_verification_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "normalized_email" VARCHAR(320) NOT NULL,
    "token_digest" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_verification_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "email_verification_tokens_email_canonical_check"
      CHECK ("normalized_email" = lower(btrim("normalized_email")) AND position(' ' in "normalized_email") = 0),
    CONSTRAINT "email_verification_tokens_digest_check"
      CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "email_verification_tokens_expiry_check"
      CHECK ("expires_at" > "created_at"),
    CONSTRAINT "email_verification_tokens_consumed_check"
      CHECK ("consumed_at" IS NULL OR "consumed_at" >= "created_at"),
    CONSTRAINT "email_verification_tokens_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "email_verification_tokens_token_digest_key"
  ON "email_verification_tokens"("token_digest");
CREATE INDEX "email_verification_tokens_user_expiry_idx"
  ON "email_verification_tokens"("user_id", "expires_at");

CREATE TABLE "password_reset_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "normalized_email" VARCHAR(320) NOT NULL,
    "token_digest" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "password_reset_tokens_email_canonical_check"
      CHECK ("normalized_email" = lower(btrim("normalized_email")) AND position(' ' in "normalized_email") = 0),
    CONSTRAINT "password_reset_tokens_digest_check"
      CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "password_reset_tokens_expiry_check"
      CHECK ("expires_at" > "created_at"),
    CONSTRAINT "password_reset_tokens_consumed_check"
      CHECK ("consumed_at" IS NULL OR "consumed_at" >= "created_at"),
    CONSTRAINT "password_reset_tokens_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "password_reset_tokens_token_digest_key"
  ON "password_reset_tokens"("token_digest");
CREATE INDEX "password_reset_tokens_user_expiry_idx"
  ON "password_reset_tokens"("user_id", "expires_at");

CREATE FUNCTION "protect_single_use_auth_token"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(NEW."user_id", NEW."normalized_email", NEW."token_digest", NEW."expires_at", NEW."created_at")
     IS DISTINCT FROM
     ROW(OLD."user_id", OLD."normalized_email", OLD."token_digest", OLD."expires_at", OLD."created_at") THEN
    RAISE EXCEPTION 'Authentication token identity, email, digest, and expiry are immutable'
      USING ERRCODE = '23514',
            CONSTRAINT = TG_TABLE_NAME || '_immutable_claims';
  END IF;

  IF OLD."consumed_at" IS NOT NULL AND NEW."consumed_at" IS DISTINCT FROM OLD."consumed_at" THEN
    RAISE EXCEPTION 'Consumed authentication token state is terminal'
      USING ERRCODE = '23514',
            CONSTRAINT = TG_TABLE_NAME || '_consumed_terminal';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "email_verification_tokens_update_guard"
BEFORE UPDATE ON "email_verification_tokens"
FOR EACH ROW EXECUTE FUNCTION "protect_single_use_auth_token"();

CREATE TRIGGER "password_reset_tokens_update_guard"
BEFORE UPDATE ON "password_reset_tokens"
FOR EACH ROW EXECUTE FUNCTION "protect_single_use_auth_token"();
