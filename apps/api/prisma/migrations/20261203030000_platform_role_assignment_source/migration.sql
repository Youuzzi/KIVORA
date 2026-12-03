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
    RAISE EXCEPTION 'Platform role assignment requires an active target staff identity'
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
      RAISE EXCEPTION 'Platform role assignment requires an active assigning staff identity'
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
