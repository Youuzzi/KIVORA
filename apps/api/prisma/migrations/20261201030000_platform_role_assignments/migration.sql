CREATE TYPE "platform_role" AS ENUM (
  'PLATFORM_OWNER',
  'PLATFORM_ADMIN',
  'PLATFORM_SUPPORT',
  'PLATFORM_BILLING_ADMIN',
  'PLATFORM_SECURITY_ADMIN',
  'PLATFORM_AUDITOR'
);

CREATE TABLE "platform_role_assignments" (
    "id" UUID NOT NULL,
    "staff_identity_id" UUID NOT NULL,
    "role" "platform_role" NOT NULL,
    "assigned_by_staff_identity_id" UUID NOT NULL,
    "assignment_reason" VARCHAR(500) NOT NULL,
    "assigned_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_by_staff_identity_id" UUID,
    "revoked_at" TIMESTAMPTZ(3),
    "revocation_reason" VARCHAR(500),
    CONSTRAINT "platform_role_assignments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_role_assignments_no_self_assignment_check"
      CHECK ("staff_identity_id" <> "assigned_by_staff_identity_id"),
    CONSTRAINT "platform_role_assignments_reason_check"
      CHECK (length(btrim("assignment_reason")) > 0),
    CONSTRAINT "platform_role_assignments_effective_time_check"
      CHECK ("effective_at" >= "assigned_at"),
    CONSTRAINT "platform_role_assignments_revocation_pair_check"
      CHECK (
        ("revoked_at" IS NULL AND "revoked_by_staff_identity_id" IS NULL AND "revocation_reason" IS NULL)
        OR
        ("revoked_at" IS NOT NULL AND "revoked_by_staff_identity_id" IS NOT NULL
          AND "revocation_reason" IS NOT NULL AND length(btrim("revocation_reason")) > 0 AND "revoked_at" >= "assigned_at")
      ),
    CONSTRAINT "platform_role_assignments_target_fkey"
      FOREIGN KEY ("staff_identity_id") REFERENCES "platform_staff_identities"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "platform_role_assignments_assigner_fkey"
      FOREIGN KEY ("assigned_by_staff_identity_id") REFERENCES "platform_staff_identities"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "platform_role_assignments_revoker_fkey"
      FOREIGN KEY ("revoked_by_staff_identity_id") REFERENCES "platform_staff_identities"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_role_assignments_one_active_per_staff_key"
  ON "platform_role_assignments"("staff_identity_id")
  WHERE "revoked_at" IS NULL;
CREATE INDEX "platform_role_assignments_staff_effective_idx"
  ON "platform_role_assignments"("staff_identity_id", "effective_at");
CREATE INDEX "platform_role_assignments_assigner_idx"
  ON "platform_role_assignments"("assigned_by_staff_identity_id", "assigned_at");

CREATE FUNCTION "validate_platform_role_assignment_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target_state "platform_staff_status";
  assigner_state "platform_staff_status";
BEGIN
  SELECT "status" INTO target_state
    FROM "platform_staff_identities"
   WHERE "id" = NEW."staff_identity_id";
  SELECT "status" INTO assigner_state
    FROM "platform_staff_identities"
   WHERE "id" = NEW."assigned_by_staff_identity_id";

  IF target_state <> 'ACTIVE' OR assigner_state <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Platform role assignment requires active target and assigning staff identities'
      USING ERRCODE = '23514',
            CONSTRAINT = 'platform_role_assignments_active_staff_required';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_role_assignments_insert_guard"
BEFORE INSERT ON "platform_role_assignments"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_role_assignment_insert"();

CREATE FUNCTION "protect_platform_role_assignment_history"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."role",
    NEW."assigned_by_staff_identity_id",
    NEW."assignment_reason",
    NEW."assigned_at",
    NEW."effective_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."role",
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

CREATE TRIGGER "platform_role_assignments_update_guard"
BEFORE UPDATE ON "platform_role_assignments"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_role_assignment_history"();

CREATE FUNCTION "require_active_platform_role_for_session"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."principal_domain" = 'PLATFORM'
     AND NOT EXISTS (
       SELECT 1
         FROM "platform_role_assignments"
        WHERE "staff_identity_id" = NEW."platform_staff_identity_id"
          AND "revoked_at" IS NULL
          AND "effective_at" <= NEW."created_at"
     ) THEN
    RAISE EXCEPTION 'Platform session requires an effective active platform role assignment'
      USING ERRCODE = '23514',
            CONSTRAINT = 'browser_sessions_active_platform_role_required';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "browser_sessions_active_platform_role_guard"
BEFORE INSERT ON "browser_sessions"
FOR EACH ROW
EXECUTE FUNCTION "require_active_platform_role_for_session"();

CREATE FUNCTION "revoke_platform_sessions_after_role_revocation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE "browser_sessions"
     SET "revoked_at" = clock_timestamp(),
         "revocation_reason" = 'SECURITY'
   WHERE "principal_domain" = 'PLATFORM'
     AND "platform_staff_identity_id" = NEW."staff_identity_id"
     AND "revoked_at" IS NULL;

  RETURN NULL;
END;
$$;

CREATE TRIGGER "platform_role_assignments_revoke_sessions"
AFTER UPDATE ON "platform_role_assignments"
FOR EACH ROW
WHEN (OLD."revoked_at" IS NULL AND NEW."revoked_at" IS NOT NULL)
EXECUTE FUNCTION "revoke_platform_sessions_after_role_revocation"();

CREATE FUNCTION "revoke_platform_sessions_after_staff_suspension"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE "browser_sessions"
     SET "revoked_at" = clock_timestamp(),
         "revocation_reason" = 'SECURITY'
   WHERE "principal_domain" = 'PLATFORM'
     AND "platform_staff_identity_id" = NEW."id"
     AND "revoked_at" IS NULL;

  RETURN NULL;
END;
$$;

CREATE TRIGGER "platform_staff_identities_revoke_sessions"
AFTER UPDATE OF "status" ON "platform_staff_identities"
FOR EACH ROW
WHEN (OLD."status" = 'ACTIVE' AND NEW."status" <> 'ACTIVE')
EXECUTE FUNCTION "revoke_platform_sessions_after_staff_suspension"();
