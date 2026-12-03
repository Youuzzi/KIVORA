CREATE TYPE "platform_bootstrap_status" AS ENUM ('UNINITIALIZED', 'COMPLETED', 'RECOVERY_REQUIRED');

CREATE TABLE "platform_bootstrap_state" (
  "singleton_key" SMALLINT NOT NULL DEFAULT 1,
  "status" "platform_bootstrap_status" NOT NULL DEFAULT 'UNINITIALIZED',
  "completed_at" TIMESTAMPTZ(3),
  "owner_staff_identity_id" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_bootstrap_state_pkey" PRIMARY KEY ("singleton_key"),
  CONSTRAINT "platform_bootstrap_state_singleton_check" CHECK ("singleton_key" = 1),
  CONSTRAINT "platform_bootstrap_state_completion_check" CHECK (
    ("status" = 'UNINITIALIZED' AND "completed_at" IS NULL AND "owner_staff_identity_id" IS NULL)
    OR ("status" = 'RECOVERY_REQUIRED' AND "completed_at" IS NULL)
    OR ("status" = 'COMPLETED' AND "completed_at" IS NOT NULL AND "owner_staff_identity_id" IS NOT NULL)
  ),
  CONSTRAINT "platform_bootstrap_state_owner_fkey"
    FOREIGN KEY ("owner_staff_identity_id") REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "platform_bootstrap_state" ("singleton_key", "status")
VALUES (1, 'UNINITIALIZED');

CREATE FUNCTION "protect_platform_bootstrap_state"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."singleton_key" IS DISTINCT FROM OLD."singleton_key" THEN
    RAISE EXCEPTION 'Platform bootstrap singleton identity is immutable';
  END IF;

  IF OLD."status" = 'COMPLETED' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Completed platform bootstrap state is terminal';
  END IF;

  IF OLD."status" = 'UNINITIALIZED'
     AND NEW."status" NOT IN ('UNINITIALIZED', 'COMPLETED', 'RECOVERY_REQUIRED') THEN
    RAISE EXCEPTION 'Invalid platform bootstrap state transition';
  END IF;

  IF NEW."status" = 'COMPLETED' AND (
    NEW."completed_at" IS NULL OR NEW."owner_staff_identity_id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Completed bootstrap requires owner identity and timestamp';
  END IF;

  IF NEW."updated_at" < OLD."updated_at" THEN
    RAISE EXCEPTION 'Bootstrap state timestamp cannot move backwards';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_bootstrap_state_update_guard"
BEFORE UPDATE ON "platform_bootstrap_state"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_bootstrap_state"();

CREATE TABLE "platform_bootstrap_challenges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "attempt_id" UUID NOT NULL,
  "candidate_user_id" UUID NOT NULL,
  "staff_identity_id" UUID NOT NULL,
  "challenge_digest" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_bootstrap_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_bootstrap_challenges_digest_check"
    CHECK ("challenge_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_bootstrap_challenges_expiry_check"
    CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + INTERVAL '5 minutes'),
  CONSTRAINT "platform_bootstrap_challenges_consumed_check"
    CHECK ("consumed_at" IS NULL OR ("consumed_at" >= "created_at" AND "consumed_at" <= "expires_at")),
  CONSTRAINT "platform_bootstrap_challenges_candidate_fkey"
    FOREIGN KEY ("candidate_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_bootstrap_challenges_staff_fkey"
    FOREIGN KEY ("staff_identity_id") REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_bootstrap_challenges_attempt_id_key"
  ON "platform_bootstrap_challenges"("attempt_id");
CREATE UNIQUE INDEX "platform_bootstrap_challenges_digest_key"
  ON "platform_bootstrap_challenges"("challenge_digest");
CREATE INDEX "platform_bootstrap_challenges_candidate_expiry_idx"
  ON "platform_bootstrap_challenges"("candidate_user_id", "expires_at");
CREATE INDEX "platform_bootstrap_challenges_staff_expiry_idx"
  ON "platform_bootstrap_challenges"("staff_identity_id", "expires_at");

CREATE FUNCTION "validate_platform_bootstrap_challenge_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  user_state "user_status";
  verified_at TIMESTAMPTZ(3);
  staff_user_id UUID;
  staff_state "platform_staff_status";
BEGIN
  PERFORM 1 FROM "platform_bootstrap_state"
   WHERE "singleton_key" = 1 AND "status" = 'UNINITIALIZED'
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform bootstrap is not available';
  END IF;

  SELECT "status", "email_verified_at"
    INTO user_state, verified_at
    FROM "users" WHERE "id" = NEW."candidate_user_id"
    FOR UPDATE;

  SELECT "user_id", "status"
    INTO staff_user_id, staff_state
    FROM "platform_staff_identities" WHERE "id" = NEW."staff_identity_id"
    FOR UPDATE;

  IF user_state IS DISTINCT FROM 'ACTIVE'
     OR verified_at IS NULL
     OR staff_user_id IS DISTINCT FROM NEW."candidate_user_id"
     OR staff_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Bootstrap challenge requires an active verified candidate and active matching staff identity';
  END IF;

  IF NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'Bootstrap challenge must expire within five minutes';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_bootstrap_challenges_insert_guard"
BEFORE INSERT ON "platform_bootstrap_challenges"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_bootstrap_challenge_insert"();

CREATE FUNCTION "protect_platform_bootstrap_challenge_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."attempt_id", NEW."candidate_user_id", NEW."staff_identity_id",
    NEW."challenge_digest", NEW."expires_at", NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."attempt_id", OLD."candidate_user_id", OLD."staff_identity_id",
    OLD."challenge_digest", OLD."expires_at", OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Platform bootstrap challenge claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < OLD."created_at"
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Platform bootstrap challenge may only be consumed once while valid';
  END IF;

  PERFORM 1 FROM "platform_bootstrap_state"
   WHERE "singleton_key" = 1 AND "status" = 'UNINITIALIZED'
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform bootstrap is no longer available';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_bootstrap_challenges_update_guard"
BEFORE UPDATE ON "platform_bootstrap_challenges"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_bootstrap_challenge_update"();

CREATE FUNCTION "reject_platform_bootstrap_challenge_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Platform bootstrap challenge history is append-only';
END;
$$;

CREATE TRIGGER "platform_bootstrap_challenges_delete_guard"
BEFORE DELETE ON "platform_bootstrap_challenges"
FOR EACH ROW
EXECUTE FUNCTION "reject_platform_bootstrap_challenge_delete"();
