CREATE TYPE "platform_role_assignment_source" AS ENUM (
  'STAFF_GOVERNANCE',
  'TRUST_ROOT_BOOTSTRAP'
);

ALTER TABLE "platform_role_assignments"
  ADD COLUMN "assignment_source" "platform_role_assignment_source" NOT NULL DEFAULT 'STAFF_GOVERNANCE',
  ALTER COLUMN "assigned_by_staff_identity_id" DROP NOT NULL,
  DROP CONSTRAINT "platform_role_assignments_no_self_assignment_check";

ALTER TABLE "platform_role_assignments"
  ADD CONSTRAINT "platform_role_assignments_source_actor_check"
  CHECK (
    (
      "assignment_source" = 'STAFF_GOVERNANCE'
      AND "assigned_by_staff_identity_id" IS NOT NULL
      AND "staff_identity_id" <> "assigned_by_staff_identity_id"
    )
    OR
    (
      "assignment_source" = 'TRUST_ROOT_BOOTSTRAP'
      AND "assigned_by_staff_identity_id" IS NULL
      AND "role" = 'PLATFORM_OWNER'
    )
  );

CREATE UNIQUE INDEX "platform_role_assignments_single_bootstrap_key"
  ON "platform_role_assignments" ("assignment_source")
  WHERE "assignment_source" = 'TRUST_ROOT_BOOTSTRAP';

CREATE OR REPLACE FUNCTION "validate_platform_role_assignment_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target_state "platform_staff_status";
  target_user_id UUID;
  target_user_state "user_status";
  target_email_verified_at TIMESTAMPTZ(3);
  assigner_state "platform_staff_status";
BEGIN
  SELECT "status", "user_id"
    INTO target_state, target_user_id
    FROM "platform_staff_identities"
   WHERE "id" = NEW."staff_identity_id"
   FOR UPDATE;

  IF target_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Platform role assignment requires active target and assigning staff identities'
      USING ERRCODE = '23514',
            CONSTRAINT = 'platform_role_assignments_active_staff_required';
  END IF;

  IF NEW."assignment_source" = 'STAFF_GOVERNANCE' THEN
    IF NEW."assigned_by_staff_identity_id" IS NULL
       OR NEW."staff_identity_id" = NEW."assigned_by_staff_identity_id" THEN
      RAISE EXCEPTION 'Staff governance role assignment requires a distinct active assigning identity'
        USING ERRCODE = '23514',
              CONSTRAINT = 'platform_role_assignments_source_actor_check';
    END IF;

    SELECT "status" INTO assigner_state
      FROM "platform_staff_identities"
     WHERE "id" = NEW."assigned_by_staff_identity_id"
     FOR UPDATE;

    IF assigner_state IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'Platform role assignment requires active target and assigning staff identities'
        USING ERRCODE = '23514',
              CONSTRAINT = 'platform_role_assignments_active_staff_required';
    END IF;
  ELSIF NEW."assignment_source" = 'TRUST_ROOT_BOOTSTRAP' THEN
    IF NEW."role" <> 'PLATFORM_OWNER'
       OR NEW."assigned_by_staff_identity_id" IS NOT NULL THEN
      RAISE EXCEPTION 'Trust-root bootstrap may create only an unattributed first PLATFORM_OWNER assignment'
        USING ERRCODE = '23514',
              CONSTRAINT = 'platform_role_assignments_source_actor_check';
    END IF;

    SELECT "status", "email_verified_at"
      INTO target_user_state, target_email_verified_at
      FROM "users"
     WHERE "id" = target_user_id
     FOR UPDATE;

    IF target_user_state IS DISTINCT FROM 'ACTIVE' OR target_email_verified_at IS NULL THEN
      RAISE EXCEPTION 'Trust-root bootstrap requires an active email-verified global user'
        USING ERRCODE = '23514',
              CONSTRAINT = 'platform_role_assignments_bootstrap_candidate_check';
    END IF;

    PERFORM 1
      FROM "platform_bootstrap_state"
     WHERE "singleton_key" = 1
       AND "status" = 'UNINITIALIZED'
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Trust-root bootstrap is closed'
        USING ERRCODE = '23514',
              CONSTRAINT = 'platform_role_assignments_bootstrap_state_check';
    END IF;

    PERFORM 1
      FROM "platform_bootstrap_challenges"
     WHERE "staff_identity_id" = NEW."staff_identity_id"
       AND "candidate_user_id" = target_user_id
       AND "consumed_at" IS NOT NULL
       AND "expires_at" > clock_timestamp()
       AND "expires_at" >= "consumed_at"
       AND "consumed_at" >= clock_timestamp() - INTERVAL '5 minutes'
     ORDER BY "created_at" DESC
     LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Trust-root bootstrap requires a consumed candidate-bound WebAuthn challenge'
        USING ERRCODE = '23514',
              CONSTRAINT = 'platform_role_assignments_bootstrap_challenge_check';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported platform role assignment source'
      USING ERRCODE = '23514',
            CONSTRAINT = 'platform_role_assignments_source_actor_check';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "protect_platform_role_assignment_history"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."role",
    NEW."assignment_source",
    NEW."assigned_by_staff_identity_id",
    NEW."assignment_reason",
    NEW."assigned_at",
    NEW."effective_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."role",
    OLD."assignment_source",
    OLD."assigned_by_staff_identity_id",
    OLD."assignment_reason",
    OLD."assigned_at",
    OLD."effective_at"
  ) THEN
    RAISE EXCEPTION 'Platform role assignment history is immutable; revoke and create a new assignment'
      USING ERRCODE = '23514',
            CONSTRAINT = 'platform_role_assignments_immutable_history';
  END IF;

  IF OLD."revoked_at" IS NOT NULL
     AND ROW(NEW."revoked_by_staff_identity_id", NEW."revoked_at", NEW."revocation_reason")
       IS DISTINCT FROM ROW(OLD."revoked_by_staff_identity_id", OLD."revoked_at", OLD."revocation_reason") THEN
    RAISE EXCEPTION 'Platform role revocation is terminal'
      USING ERRCODE = '23514',
            CONSTRAINT = 'platform_role_assignments_revocation_terminal';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "protect_platform_bootstrap_state"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  owner_user_id UUID;
  owner_user_state "user_status";
  owner_email_verified_at TIMESTAMPTZ(3);
  bootstrap_attempt_id UUID;
  challenge_consumed_at TIMESTAMPTZ(3);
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

  IF NEW."status" = 'COMPLETED' THEN
    IF NEW."completed_at" IS NULL
       OR NEW."owner_staff_identity_id" IS NULL
       OR NEW."completed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
      RAISE EXCEPTION 'Completed bootstrap requires a valid owner identity and timestamp';
    END IF;

    SELECT staff."user_id", account."status", account."email_verified_at"
      INTO owner_user_id, owner_user_state, owner_email_verified_at
      FROM "platform_staff_identities" AS staff
      INNER JOIN "users" AS account ON account."id" = staff."user_id"
     WHERE staff."id" = NEW."owner_staff_identity_id"
       AND staff."status" = 'ACTIVE'
     FOR UPDATE OF staff, account;

    IF NOT FOUND
       OR owner_user_state IS DISTINCT FROM 'ACTIVE'
       OR owner_email_verified_at IS NULL THEN
      RAISE EXCEPTION 'Bootstrap completion requires an active email-verified owner identity';
    END IF;

    SELECT challenge."attempt_id", challenge."consumed_at"
      INTO bootstrap_attempt_id, challenge_consumed_at
      FROM "platform_bootstrap_challenges" AS challenge
     WHERE challenge."staff_identity_id" = NEW."owner_staff_identity_id"
       AND challenge."candidate_user_id" = owner_user_id
       AND challenge."consumed_at" IS NOT NULL
       AND challenge."expires_at" > clock_timestamp()
       AND challenge."expires_at" >= challenge."consumed_at"
       AND challenge."consumed_at" >= clock_timestamp() - INTERVAL '5 minutes'
     ORDER BY challenge."consumed_at" DESC
     LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bootstrap completion requires a fresh consumed candidate-bound WebAuthn challenge';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM "platform_role_assignments" AS assignment
       WHERE assignment."staff_identity_id" = NEW."owner_staff_identity_id"
         AND assignment."role" = 'PLATFORM_OWNER'
         AND assignment."assignment_source" = 'TRUST_ROOT_BOOTSTRAP'
         AND assignment."assigned_by_staff_identity_id" IS NULL
         AND assignment."revoked_at" IS NULL
         AND assignment."assigned_at" >= challenge_consumed_at
    ) THEN
      RAISE EXCEPTION 'Bootstrap completion requires the matching first PLATFORM_OWNER assignment';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM "platform_webauthn_credentials" AS credential
       WHERE credential."staff_identity_id" = NEW."owner_staff_identity_id"
         AND credential."revoked_at" IS NULL
         AND credential."created_at" >= challenge_consumed_at
    ) THEN
      RAISE EXCEPTION 'Bootstrap completion requires a non-revoked WebAuthn credential';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM "security_audit_events" AS event
       WHERE event."actor_domain" = 'SYSTEM'
         AND event."event_type" = 'PLATFORM.BOOTSTRAP_OWNER_ASSIGNED'
         AND event."target_type" = 'PLATFORM_STAFF_IDENTITY'
         AND event."target_id" = NEW."owner_staff_identity_id"::text
         AND event."request_id" = bootstrap_attempt_id::text
         AND event."outcome" = 'SUCCEEDED'
         AND event."occurred_at" >= challenge_consumed_at
    ) THEN
      RAISE EXCEPTION 'Bootstrap completion requires the matching system audit event';
    END IF;

    IF NEW."completed_at" < challenge_consumed_at THEN
      RAISE EXCEPTION 'Bootstrap completion cannot precede challenge consumption';
    END IF;
  END IF;

  IF NEW."updated_at" < OLD."updated_at" THEN
    RAISE EXCEPTION 'Bootstrap state timestamp cannot move backwards';
  END IF;

  RETURN NEW;
END;
$$;
