CREATE TYPE "security_audit_actor_domain" AS ENUM (
  'CUSTOMER',
  'PLATFORM',
  'SYSTEM'
);

CREATE TYPE "security_audit_outcome" AS ENUM (
  'SUCCEEDED',
  'DENIED',
  'FAILED'
);

CREATE TABLE "security_audit_events" (
  "id" UUID NOT NULL,
  "actor_domain" "security_audit_actor_domain" NOT NULL,
  "actor_user_id" UUID,
  "actor_staff_identity_id" UUID,
  "organization_id" UUID,
  "session_id" UUID,
  "event_type" VARCHAR(128) NOT NULL,
  "target_type" VARCHAR(64),
  "target_id" VARCHAR(128),
  "outcome" "security_audit_outcome" NOT NULL,
  "reason_code" VARCHAR(64),
  "request_id" VARCHAR(128),
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "security_audit_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "security_audit_events_actor_domain_check"
    CHECK (
      ("actor_domain" = 'CUSTOMER' AND "actor_user_id" IS NOT NULL AND "actor_staff_identity_id" IS NULL)
      OR ("actor_domain" = 'PLATFORM' AND "actor_user_id" IS NOT NULL AND "actor_staff_identity_id" IS NOT NULL)
      OR ("actor_domain" = 'SYSTEM' AND "actor_user_id" IS NULL AND "actor_staff_identity_id" IS NULL)
    ),
  CONSTRAINT "security_audit_events_event_type_check"
    CHECK ("event_type" ~ '^[A-Z][A-Z0-9_]{1,63}(\.[A-Z][A-Z0-9_]{1,63})+$'),
  CONSTRAINT "security_audit_events_target_type_check"
    CHECK ("target_type" IS NULL OR "target_type" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  CONSTRAINT "security_audit_events_target_id_check"
    CHECK ("target_id" IS NULL OR "target_id" ~ '^[A-Za-z0-9:_-]{1,128}$'),
  CONSTRAINT "security_audit_events_reason_code_check"
    CHECK ("reason_code" IS NULL OR "reason_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  CONSTRAINT "security_audit_events_request_id_check"
    CHECK ("request_id" IS NULL OR "request_id" ~ '^[A-Za-z0-9._:-]{1,128}$'),
  CONSTRAINT "security_audit_events_metadata_check"
    CHECK (jsonb_typeof("metadata") = 'object' AND octet_length("metadata"::text) <= 4096)
);

CREATE INDEX "security_audit_events_org_occurred_idx"
  ON "security_audit_events" ("organization_id", "occurred_at" DESC);
CREATE INDEX "security_audit_events_user_occurred_idx"
  ON "security_audit_events" ("actor_user_id", "occurred_at" DESC);
CREATE INDEX "security_audit_events_staff_occurred_idx"
  ON "security_audit_events" ("actor_staff_identity_id", "occurred_at" DESC);
CREATE INDEX "security_audit_events_type_occurred_idx"
  ON "security_audit_events" ("event_type", "occurred_at" DESC);
CREATE INDEX "security_audit_events_request_idx"
  ON "security_audit_events" ("request_id");

CREATE FUNCTION "validate_security_audit_event"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."occurred_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Security audit event timestamp cannot be in the future';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_object_keys(NEW."metadata") AS keys(key)
    WHERE keys.key NOT IN (
      'previousRole',
      'newRole',
      'targetRole',
      'membershipStatus',
      'sessionRevokedCount',
      'supportGrantId',
      'supportGrantScope',
      'authMethod',
      'failureCategory',
      'tenantStatus',
      'entitlementKey',
      'changedFieldNames'
    )
  ) THEN
    RAISE EXCEPTION 'Security audit metadata contains an unsupported key';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_each(NEW."metadata") AS entry(key, value)
    WHERE jsonb_typeof(entry.value) NOT IN ('string', 'number', 'boolean', 'null')
  ) THEN
    RAISE EXCEPTION 'Security audit metadata values must be scalar';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_each_text(NEW."metadata") AS entry(key, value)
    WHERE char_length(entry.value) > 256
      OR entry.value ~* '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}'
  ) THEN
    RAISE EXCEPTION 'Security audit metadata contains an oversized or personal value';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "security_audit_events_validate_insert"
BEFORE INSERT ON "security_audit_events"
FOR EACH ROW
EXECUTE FUNCTION "validate_security_audit_event"();

CREATE FUNCTION "reject_security_audit_event_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Security audit events are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER "security_audit_events_append_only"
BEFORE UPDATE OR DELETE ON "security_audit_events"
FOR EACH ROW
EXECUTE FUNCTION "reject_security_audit_event_mutation"();

CREATE TRIGGER "security_audit_events_no_truncate"
BEFORE TRUNCATE ON "security_audit_events"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_security_audit_event_mutation"();
