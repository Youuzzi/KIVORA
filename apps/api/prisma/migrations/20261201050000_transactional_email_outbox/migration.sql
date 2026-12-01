CREATE TYPE "email_outbox_status" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'DEAD');

CREATE TABLE "email_outbox_messages" (
  "id" UUID NOT NULL,
  "recipient_email" VARCHAR(320) NOT NULL,
  "template_key" VARCHAR(100) NOT NULL,
  "payload_ciphertext" BYTEA NOT NULL,
  "encryption_key_version" VARCHAR(64) NOT NULL,
  "status" "email_outbox_status" NOT NULL DEFAULT 'PENDING',
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 8,
  "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMPTZ(3),
  "lock_token" UUID,
  "sent_at" TIMESTAMPTZ(3),
  "provider_message_id" VARCHAR(255),
  "last_error_code" VARCHAR(100),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_outbox_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_outbox_recipient_canonical_check"
    CHECK ("recipient_email" = lower(btrim("recipient_email")) AND position(' ' in "recipient_email") = 0),
  CONSTRAINT "email_outbox_template_key_check"
    CHECK ("template_key" ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  CONSTRAINT "email_outbox_ciphertext_check"
    CHECK (octet_length("payload_ciphertext") >= 29),
  CONSTRAINT "email_outbox_key_version_check"
    CHECK (length(btrim("encryption_key_version")) > 0),
  CONSTRAINT "email_outbox_attempts_check"
    CHECK ("attempt_count" >= 0 AND "max_attempts" BETWEEN 1 AND 20 AND "attempt_count" <= "max_attempts"),
  CONSTRAINT "email_outbox_lease_check"
    CHECK (
      ("status" = 'PROCESSING' AND "locked_at" IS NOT NULL AND "lock_token" IS NOT NULL)
      OR ("status" <> 'PROCESSING' AND "locked_at" IS NULL AND "lock_token" IS NULL)
    ),
  CONSTRAINT "email_outbox_sent_check"
    CHECK (
      ("status" = 'SENT' AND "sent_at" IS NOT NULL)
      OR ("status" <> 'SENT' AND "sent_at" IS NULL)
    ),
  CONSTRAINT "email_outbox_dead_check"
    CHECK ("status" <> 'DEAD' OR "attempt_count" = "max_attempts")
);

CREATE INDEX "email_outbox_claim_idx"
  ON "email_outbox_messages"("status", "available_at", "created_at");
CREATE INDEX "email_outbox_lease_idx"
  ON "email_outbox_messages"("status", "locked_at");

CREATE FUNCTION "protect_email_outbox_message"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(NEW."recipient_email", NEW."template_key", NEW."payload_ciphertext",
         NEW."encryption_key_version", NEW."max_attempts", NEW."created_at")
     IS DISTINCT FROM
     ROW(OLD."recipient_email", OLD."template_key", OLD."payload_ciphertext",
         OLD."encryption_key_version", OLD."max_attempts", OLD."created_at") THEN
    RAISE EXCEPTION 'Email outbox message content and identity are immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'email_outbox_immutable_claims';
  END IF;

  IF OLD."status" IN ('SENT', 'DEAD') THEN
    RAISE EXCEPTION 'Terminal email outbox state cannot be changed'
      USING ERRCODE = '23514', CONSTRAINT = 'email_outbox_terminal_state';
  END IF;

  IF NEW."attempt_count" < OLD."attempt_count" OR NEW."attempt_count" > OLD."attempt_count" + 1 THEN
    RAISE EXCEPTION 'Email outbox attempt count must increase monotonically by at most one'
      USING ERRCODE = '23514', CONSTRAINT = 'email_outbox_attempt_monotonic';
  END IF;

  IF NEW."status" <> OLD."status" AND NOT (
    (OLD."status" = 'PENDING' AND NEW."status" = 'PROCESSING') OR
    (OLD."status" = 'PROCESSING' AND NEW."status" IN ('PENDING', 'SENT', 'DEAD'))
  ) THEN
    RAISE EXCEPTION 'Invalid email outbox state transition'
      USING ERRCODE = '23514', CONSTRAINT = 'email_outbox_transition';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "email_outbox_messages_update_guard"
BEFORE UPDATE ON "email_outbox_messages"
FOR EACH ROW EXECUTE FUNCTION "protect_email_outbox_message"();
