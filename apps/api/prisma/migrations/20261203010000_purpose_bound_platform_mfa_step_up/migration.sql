CREATE TYPE "platform_mfa_step_up_purpose" AS ENUM (
  'SUPPORT_GRANT_REQUEST',
  'SUPPORT_GRANT_APPROVE',
  'SUPPORT_GRANT_REJECT',
  'SUPPORT_GRANT_CANCEL',
  'SUPPORT_GRANT_REVOKE',
  'SUPPORT_GRANT_METADATA_READ'
);

-- Generic authentication challenges issued before this migration are not purpose-bound.
-- Invalidate them so they cannot be completed under the new authorization contract.
DELETE FROM "platform_webauthn_challenges"
WHERE "ceremony" = 'AUTHENTICATION';

ALTER TABLE "platform_webauthn_challenges"
  ADD COLUMN "purpose" "platform_mfa_step_up_purpose",
  ADD COLUMN "action_digest" CHAR(64);

ALTER TABLE "platform_webauthn_challenges"
  ADD CONSTRAINT "platform_webauthn_challenges_purpose_binding_check"
  CHECK (
    (
      "ceremony" = 'REGISTRATION'
      AND "purpose" IS NULL
      AND "action_digest" IS NULL
    )
    OR (
      "ceremony" = 'AUTHENTICATION'
      AND "purpose" IS NOT NULL
      AND "action_digest" IS NOT NULL
      AND char_length("action_digest") = 64
      AND "action_digest" !~ '[^0-9a-f]'
    )
  );

CREATE OR REPLACE FUNCTION "protect_platform_webauthn_challenge_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  session_staff_id UUID;
  session_domain "session_principal_domain";
  session_revoked_at TIMESTAMPTZ(3);
  session_idle_expiry TIMESTAMPTZ(3);
  session_absolute_expiry TIMESTAMPTZ(3);
  staff_state "platform_staff_status";
  user_state "user_status";
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."browser_session_id",
    NEW."principal_domain",
    NEW."ceremony",
    NEW."purpose",
    NEW."action_digest",
    NEW."challenge_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."principal_domain",
    OLD."ceremony",
    OLD."purpose",
    OLD."action_digest",
    OLD."challenge_digest",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'WebAuthn challenge claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL THEN
    RAISE EXCEPTION 'WebAuthn challenge consumption is terminal';
  END IF;

  IF NEW."consumed_at" IS NULL OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'WebAuthn challenge may only be consumed once while valid';
  END IF;

  SELECT session."platform_staff_identity_id", session."principal_domain",
         session."revoked_at", session."idle_expires_at", session."absolute_expires_at"
    INTO session_staff_id, session_domain, session_revoked_at,
         session_idle_expiry, session_absolute_expiry
    FROM "browser_sessions" AS session
   WHERE session."id" = NEW."browser_session_id"
   FOR UPDATE;

  SELECT staff."status", account."status"
    INTO staff_state, user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."staff_identity_id"
   FOR UPDATE OF staff, account;

  IF session_staff_id IS DISTINCT FROM NEW."staff_identity_id"
     OR session_domain IS DISTINCT FROM 'PLATFORM'
     OR session_revoked_at IS NOT NULL
     OR session_idle_expiry IS NULL
     OR session_absolute_expiry IS NULL
     OR session_idle_expiry <= clock_timestamp()
     OR session_absolute_expiry <= clock_timestamp()
     OR staff_state IS DISTINCT FROM 'ACTIVE'
     OR user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'WebAuthn challenge cannot be consumed by an inactive or revoked principal';
  END IF;

  RETURN NEW;
END;
$$;

CREATE UNIQUE INDEX "browser_sessions_id_platform_staff_identity_key"
  ON "browser_sessions"("id", "platform_staff_identity_id");

CREATE TABLE "platform_mfa_step_up_evidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "staff_identity_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "challenge_id" UUID NOT NULL,
  "purpose" "platform_mfa_step_up_purpose" NOT NULL,
  "action_digest" CHAR(64) NOT NULL,
  "token_digest" CHAR(64) NOT NULL,
  "verified_at" TIMESTAMPTZ(3) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_mfa_step_up_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_mfa_step_up_evidence_action_digest_check"
    CHECK ("action_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_mfa_step_up_evidence_token_digest_check"
    CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_mfa_step_up_evidence_expiry_check"
    CHECK (
      "expires_at" > "verified_at"
      AND "expires_at" <= "verified_at" + INTERVAL '2 minutes'
    ),
  CONSTRAINT "platform_mfa_step_up_evidence_consumption_check"
    CHECK (
      "consumed_at" IS NULL
      OR ("consumed_at" >= "verified_at" AND "consumed_at" <= "expires_at")
    ),
  CONSTRAINT "platform_mfa_step_up_evidence_staff_fkey"
    FOREIGN KEY ("staff_identity_id")
    REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_session_fkey"
    FOREIGN KEY ("browser_session_id")
    REFERENCES "browser_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_challenge_fkey"
    FOREIGN KEY ("challenge_id")
    REFERENCES "platform_webauthn_challenges"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_session_staff_fkey"
    FOREIGN KEY ("browser_session_id", "staff_identity_id")
    REFERENCES "browser_sessions"("id", "platform_staff_identity_id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_mfa_step_up_evidence_token_digest_key"
  ON "platform_mfa_step_up_evidence"("token_digest");
CREATE UNIQUE INDEX "platform_mfa_step_up_evidence_challenge_id_key"
  ON "platform_mfa_step_up_evidence"("challenge_id");
CREATE INDEX "platform_mfa_step_up_evidence_staff_expiry_idx"
  ON "platform_mfa_step_up_evidence"("staff_identity_id", "expires_at");
CREATE INDEX "platform_mfa_step_up_evidence_session_expiry_idx"
  ON "platform_mfa_step_up_evidence"("browser_session_id", "expires_at");

CREATE FUNCTION "assert_active_platform_mfa_step_up_context"(
  target_staff_identity_id UUID,
  target_browser_session_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1
    FROM "browser_sessions" AS session
    INNER JOIN "users" AS account ON account."id" = session."user_id"
    INNER JOIN "platform_staff_identities" AS staff
      ON staff."id" = session."platform_staff_identity_id"
      AND staff."user_id" = account."id"
   WHERE session."id" = target_browser_session_id
     AND session."platform_staff_identity_id" = target_staff_identity_id
     AND session."principal_domain" = 'PLATFORM'
     AND session."organization_id" IS NULL
     AND session."assurance_level" = 'MFA_WEBAUTHN'
     AND session."assurance_at" IS NOT NULL
     AND session."assurance_at" <= clock_timestamp()
     AND session."revoked_at" IS NULL
     AND session."idle_expires_at" > clock_timestamp()
     AND session."absolute_expires_at" > clock_timestamp()
     AND account."status" = 'ACTIVE'
     AND staff."status" = 'ACTIVE'
   FOR UPDATE OF session, account, staff;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA step-up evidence requires the exact active platform session and staff identity';
  END IF;

  PERFORM 1
    FROM "platform_role_assignments" AS assignment
   WHERE assignment."staff_identity_id" = target_staff_identity_id
     AND assignment."revoked_at" IS NULL
     AND assignment."effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA step-up evidence requires an active platform role';
  END IF;
END;
$$;

CREATE FUNCTION "validate_platform_mfa_step_up_evidence_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  challenge_staff_identity_id UUID;
  challenge_browser_session_id UUID;
  challenge_domain "session_principal_domain";
  challenge_ceremony "platform_webauthn_ceremony";
  challenge_purpose "platform_mfa_step_up_purpose";
  challenge_action_digest CHAR(64);
  challenge_expires_at TIMESTAMPTZ(3);
  challenge_consumed_at TIMESTAMPTZ(3);
BEGIN
  SELECT challenge."staff_identity_id",
         challenge."browser_session_id",
         challenge."principal_domain",
         challenge."ceremony",
         challenge."purpose",
         challenge."action_digest",
         challenge."expires_at",
         challenge."consumed_at"
    INTO challenge_staff_identity_id,
         challenge_browser_session_id,
         challenge_domain,
         challenge_ceremony,
         challenge_purpose,
         challenge_action_digest,
         challenge_expires_at,
         challenge_consumed_at
    FROM "platform_webauthn_challenges" AS challenge
   WHERE challenge."id" = NEW."challenge_id"
   FOR UPDATE;

  IF NOT FOUND
     OR challenge_staff_identity_id IS DISTINCT FROM NEW."staff_identity_id"
     OR challenge_browser_session_id IS DISTINCT FROM NEW."browser_session_id"
     OR challenge_domain IS DISTINCT FROM 'PLATFORM'
     OR challenge_ceremony IS DISTINCT FROM 'AUTHENTICATION'
     OR challenge_purpose IS DISTINCT FROM NEW."purpose"
     OR challenge_action_digest IS DISTINCT FROM NEW."action_digest"
     OR challenge_consumed_at IS NULL
     OR challenge_consumed_at > NEW."verified_at"
     OR NEW."verified_at" > challenge_expires_at THEN
    RAISE EXCEPTION 'MFA step-up evidence must reference its exact consumed WebAuthn authentication challenge';
  END IF;

  IF NEW."verified_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '2 minutes' THEN
    RAISE EXCEPTION 'MFA step-up evidence must be fresh and short-lived';
  END IF;

  PERFORM "assert_active_platform_mfa_step_up_context"(
    NEW."staff_identity_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_insert_guard"
BEFORE INSERT ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_mfa_step_up_evidence_insert"();

CREATE FUNCTION "protect_platform_mfa_step_up_evidence_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."browser_session_id",
    NEW."challenge_id",
    NEW."purpose",
    NEW."action_digest",
    NEW."token_digest",
    NEW."verified_at",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."challenge_id",
    OLD."purpose",
    OLD."action_digest",
    OLD."token_digest",
    OLD."verified_at",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'MFA step-up evidence claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL
     OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < OLD."verified_at"
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'MFA step-up evidence may only be consumed once while valid';
  END IF;

  PERFORM "assert_active_platform_mfa_step_up_context"(
    NEW."staff_identity_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_update_guard"
BEFORE UPDATE ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_mfa_step_up_evidence_update"();

CREATE FUNCTION "reject_platform_mfa_step_up_evidence_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'MFA step-up evidence is append-only';
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_delete_guard"
BEFORE DELETE ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "reject_platform_mfa_step_up_evidence_delete"();

CREATE OR REPLACE FUNCTION "validate_security_audit_event"()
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
      'mfaPurpose',
      'tenantStatus',
      'entitlementKey',
      'changedFieldNames'
    )
  ) THEN
    RAISE EXCEPTION 'Security audit metadata contains an unsupported key';
  END IF;

  IF NEW."metadata" ? 'mfaPurpose'
     AND (
       jsonb_typeof(NEW."metadata"->'mfaPurpose') <> 'string'
       OR NEW."metadata"->>'mfaPurpose' NOT IN (
       'SUPPORT_GRANT_REQUEST',
       'SUPPORT_GRANT_APPROVE',
       'SUPPORT_GRANT_REJECT',
       'SUPPORT_GRANT_CANCEL',
       'SUPPORT_GRANT_REVOKE',
       'SUPPORT_GRANT_METADATA_READ'
       )
     ) THEN
    RAISE EXCEPTION 'Security audit MFA purpose is unsupported';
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

    )
  );

CREATE OR REPLACE FUNCTION "protect_platform_webauthn_challenge_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  session_staff_id UUID;
  session_domain "session_principal_domain";
  session_revoked_at TIMESTAMPTZ(3);
  session_idle_expiry TIMESTAMPTZ(3);
  session_absolute_expiry TIMESTAMPTZ(3);
  staff_state "platform_staff_status";
  user_state "user_status";
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."browser_session_id",
    NEW."principal_domain",
    NEW."ceremony",
    NEW."purpose",
    NEW."action_digest",
    NEW."challenge_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."principal_domain",
    OLD."ceremony",
    OLD."purpose",
    OLD."action_digest",
    OLD."challenge_digest",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'WebAuthn challenge claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL THEN
    RAISE EXCEPTION 'WebAuthn challenge consumption is terminal';
  END IF;

  IF NEW."consumed_at" IS NULL OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'WebAuthn challenge may only be consumed once while valid';
  END IF;

  SELECT session."platform_staff_identity_id", session."principal_domain",
         session."revoked_at", session."idle_expires_at", session."absolute_expires_at"
    INTO session_staff_id, session_domain, session_revoked_at,
         session_idle_expiry, session_absolute_expiry
    FROM "browser_sessions" AS session
   WHERE session."id" = NEW."browser_session_id"
   FOR UPDATE;

  SELECT staff."status", account."status"
    INTO staff_state, user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."staff_identity_id"
   FOR UPDATE OF staff, account;

  IF session_staff_id IS DISTINCT FROM NEW."staff_identity_id"
     OR session_domain IS DISTINCT FROM 'PLATFORM'
     OR session_revoked_at IS NOT NULL
     OR session_idle_expiry IS NULL
     OR session_absolute_expiry IS NULL
     OR session_idle_expiry <= clock_timestamp()
     OR session_absolute_expiry <= clock_timestamp()
     OR staff_state IS DISTINCT FROM 'ACTIVE'
     OR user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'WebAuthn challenge cannot be consumed by an inactive or revoked principal';
  END IF;

  RETURN NEW;
END;
$$;

CREATE UNIQUE INDEX "browser_sessions_id_platform_staff_identity_key"
  ON "browser_sessions"("id", "platform_staff_identity_id");

CREATE TABLE "platform_mfa_step_up_evidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "staff_identity_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "challenge_id" UUID NOT NULL,
  "purpose" "platform_mfa_step_up_purpose" NOT NULL,
  "action_digest" CHAR(64) NOT NULL,
  "token_digest" CHAR(64) NOT NULL,
  "verified_at" TIMESTAMPTZ(3) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_mfa_step_up_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_mfa_step_up_evidence_action_digest_check"
    CHECK ("action_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_mfa_step_up_evidence_token_digest_check"
    CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_mfa_step_up_evidence_expiry_check"
    CHECK (
      "expires_at" > "verified_at"
      AND "expires_at" <= "verified_at" + INTERVAL '2 minutes'
    ),
  CONSTRAINT "platform_mfa_step_up_evidence_consumption_check"
    CHECK (
      "consumed_at" IS NULL
      OR ("consumed_at" >= "verified_at" AND "consumed_at" <= "expires_at")
    ),
  CONSTRAINT "platform_mfa_step_up_evidence_staff_fkey"
    FOREIGN KEY ("staff_identity_id")
    REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_session_fkey"
    FOREIGN KEY ("browser_session_id")
    REFERENCES "browser_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_challenge_fkey"
    FOREIGN KEY ("challenge_id")
    REFERENCES "platform_webauthn_challenges"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_session_staff_fkey"
    FOREIGN KEY ("browser_session_id", "staff_identity_id")
    REFERENCES "browser_sessions"("id", "platform_staff_identity_id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_mfa_step_up_evidence_token_digest_key"
  ON "platform_mfa_step_up_evidence"("token_digest");
CREATE UNIQUE INDEX "platform_mfa_step_up_evidence_challenge_id_key"
  ON "platform_mfa_step_up_evidence"("challenge_id");
CREATE INDEX "platform_mfa_step_up_evidence_staff_expiry_idx"
  ON "platform_mfa_step_up_evidence"("staff_identity_id", "expires_at");
CREATE INDEX "platform_mfa_step_up_evidence_session_expiry_idx"
  ON "platform_mfa_step_up_evidence"("browser_session_id", "expires_at");

CREATE FUNCTION "assert_active_platform_mfa_step_up_context"(
  target_staff_identity_id UUID,
  target_browser_session_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1
    FROM "browser_sessions" AS session
    INNER JOIN "users" AS account ON account."id" = session."user_id"
    INNER JOIN "platform_staff_identities" AS staff
      ON staff."id" = session."platform_staff_identity_id"
      AND staff."user_id" = account."id"
   WHERE session."id" = target_browser_session_id
     AND session."platform_staff_identity_id" = target_staff_identity_id
     AND session."principal_domain" = 'PLATFORM'
     AND session."organization_id" IS NULL
     AND session."assurance_level" = 'MFA_WEBAUTHN'
     AND session."assurance_at" IS NOT NULL
     AND session."assurance_at" <= clock_timestamp()
     AND session."revoked_at" IS NULL
     AND session."idle_expires_at" > clock_timestamp()
     AND session."absolute_expires_at" > clock_timestamp()
     AND account."status" = 'ACTIVE'
     AND staff."status" = 'ACTIVE'
   FOR UPDATE OF session, account, staff;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA step-up evidence requires the exact active platform session and staff identity';
  END IF;

  PERFORM 1
    FROM "platform_role_assignments" AS assignment
   WHERE assignment."staff_identity_id" = target_staff_identity_id
     AND assignment."revoked_at" IS NULL
     AND assignment."effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA step-up evidence requires an active platform role';
  END IF;
END;
$$;

CREATE FUNCTION "validate_platform_mfa_step_up_evidence_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  challenge_staff_identity_id UUID;
  challenge_browser_session_id UUID;
  challenge_domain "session_principal_domain";
  challenge_ceremony "platform_webauthn_ceremony";
  challenge_purpose "platform_mfa_step_up_purpose";
  challenge_action_digest CHAR(64);
  challenge_expires_at TIMESTAMPTZ(3);
  challenge_consumed_at TIMESTAMPTZ(3);
BEGIN
  SELECT challenge."staff_identity_id",
         challenge."browser_session_id",
         challenge."principal_domain",
         challenge."ceremony",
         challenge."purpose",
         challenge."action_digest",
         challenge."expires_at",
         challenge."consumed_at"
    INTO challenge_staff_identity_id,
         challenge_browser_session_id,
         challenge_domain,
         challenge_ceremony,
         challenge_purpose,
         challenge_action_digest,
         challenge_expires_at,
         challenge_consumed_at
    FROM "platform_webauthn_challenges" AS challenge
   WHERE challenge."id" = NEW."challenge_id"
   FOR UPDATE;

  IF NOT FOUND
     OR challenge_staff_identity_id IS DISTINCT FROM NEW."staff_identity_id"
     OR challenge_browser_session_id IS DISTINCT FROM NEW."browser_session_id"
     OR challenge_domain IS DISTINCT FROM 'PLATFORM'
     OR challenge_ceremony IS DISTINCT FROM 'AUTHENTICATION'
     OR challenge_purpose IS DISTINCT FROM NEW."purpose"
     OR challenge_action_digest IS DISTINCT FROM NEW."action_digest"
     OR challenge_consumed_at IS NULL
     OR challenge_consumed_at > NEW."verified_at"
     OR NEW."verified_at" > challenge_expires_at THEN
    RAISE EXCEPTION 'MFA step-up evidence must reference its exact consumed WebAuthn authentication challenge';
  END IF;

  IF NEW."verified_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '2 minutes' THEN
    RAISE EXCEPTION 'MFA step-up evidence must be fresh and short-lived';
  END IF;

  PERFORM "assert_active_platform_mfa_step_up_context"(
    NEW."staff_identity_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_insert_guard"
BEFORE INSERT ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_mfa_step_up_evidence_insert"();

CREATE FUNCTION "protect_platform_mfa_step_up_evidence_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."browser_session_id",
    NEW."challenge_id",
    NEW."purpose",
    NEW."action_digest",
    NEW."token_digest",
    NEW."verified_at",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."challenge_id",
    OLD."purpose",
    OLD."action_digest",
    OLD."token_digest",
    OLD."verified_at",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'MFA step-up evidence claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL
     OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < OLD."verified_at"
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'MFA step-up evidence may only be consumed once while valid';
  END IF;

  PERFORM "assert_active_platform_mfa_step_up_context"(
    NEW."staff_identity_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_update_guard"
BEFORE UPDATE ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_mfa_step_up_evidence_update"();

CREATE FUNCTION "reject_platform_mfa_step_up_evidence_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'MFA step-up evidence is append-only';
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_delete_guard"
BEFORE DELETE ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "reject_platform_mfa_step_up_evidence_delete"();

CREATE OR REPLACE FUNCTION "validate_security_audit_event"()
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
      'mfaPurpose',
      'tenantStatus',
      'entitlementKey',
      'changedFieldNames'
    )
  ) THEN
    RAISE EXCEPTION 'Security audit metadata contains an unsupported key';
  END IF;

  IF NEW."metadata" ? 'mfaPurpose'
     AND (
       jsonb_typeof(NEW."metadata"->'mfaPurpose') <> 'string'
       OR NEW."metadata"->>'mfaPurpose' NOT IN (
       'SUPPORT_GRANT_REQUEST',
       'SUPPORT_GRANT_APPROVE',
       'SUPPORT_GRANT_REJECT',
       'SUPPORT_GRANT_CANCEL',
       'SUPPORT_GRANT_REVOKE',
       'SUPPORT_GRANT_METADATA_READ'
       )
     ) THEN
    RAISE EXCEPTION 'Security audit MFA purpose is unsupported';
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

    )
  );

CREATE OR REPLACE FUNCTION "protect_platform_webauthn_challenge_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  session_staff_id UUID;
  session_domain "session_principal_domain";
  session_revoked_at TIMESTAMPTZ(3);
  session_idle_expiry TIMESTAMPTZ(3);
  session_absolute_expiry TIMESTAMPTZ(3);
  staff_state "platform_staff_status";
  user_state "user_status";
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."browser_session_id",
    NEW."principal_domain",
    NEW."ceremony",
    NEW."purpose",
    NEW."action_digest",
    NEW."challenge_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."principal_domain",
    OLD."ceremony",
    OLD."purpose",
    OLD."action_digest",
    OLD."challenge_digest",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'WebAuthn challenge claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL THEN
    RAISE EXCEPTION 'WebAuthn challenge consumption is terminal';
  END IF;

  IF NEW."consumed_at" IS NULL OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'WebAuthn challenge may only be consumed once while valid';
  END IF;

  SELECT session."platform_staff_identity_id", session."principal_domain",
         session."revoked_at", session."idle_expires_at", session."absolute_expires_at"
    INTO session_staff_id, session_domain, session_revoked_at,
         session_idle_expiry, session_absolute_expiry
    FROM "browser_sessions" AS session
   WHERE session."id" = NEW."browser_session_id"
   FOR UPDATE;

  SELECT staff."status", account."status"
    INTO staff_state, user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."staff_identity_id"
   FOR UPDATE OF staff, account;

  IF session_staff_id IS DISTINCT FROM NEW."staff_identity_id"
     OR session_domain IS DISTINCT FROM 'PLATFORM'
     OR session_revoked_at IS NOT NULL
     OR session_idle_expiry IS NULL
     OR session_absolute_expiry IS NULL
     OR session_idle_expiry <= clock_timestamp()
     OR session_absolute_expiry <= clock_timestamp()
     OR staff_state IS DISTINCT FROM 'ACTIVE'
     OR user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'WebAuthn challenge cannot be consumed by an inactive or revoked principal';
  END IF;

  RETURN NEW;
END;
$$;

CREATE UNIQUE INDEX "browser_sessions_id_platform_staff_identity_key"
  ON "browser_sessions"("id", "platform_staff_identity_id");

CREATE TABLE "platform_mfa_step_up_evidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "staff_identity_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "challenge_id" UUID NOT NULL,
  "purpose" "platform_mfa_step_up_purpose" NOT NULL,
  "action_digest" CHAR(64) NOT NULL,
  "token_digest" CHAR(64) NOT NULL,
  "verified_at" TIMESTAMPTZ(3) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_mfa_step_up_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_mfa_step_up_evidence_action_digest_check"
    CHECK ("action_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_mfa_step_up_evidence_token_digest_check"
    CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_mfa_step_up_evidence_expiry_check"
    CHECK (
      "expires_at" > "verified_at"
      AND "expires_at" <= "verified_at" + INTERVAL '2 minutes'
    ),
  CONSTRAINT "platform_mfa_step_up_evidence_consumption_check"
    CHECK (
      "consumed_at" IS NULL
      OR ("consumed_at" >= "verified_at" AND "consumed_at" <= "expires_at")
    ),
  CONSTRAINT "platform_mfa_step_up_evidence_staff_fkey"
    FOREIGN KEY ("staff_identity_id")
    REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_session_fkey"
    FOREIGN KEY ("browser_session_id")
    REFERENCES "browser_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_challenge_fkey"
    FOREIGN KEY ("challenge_id")
    REFERENCES "platform_webauthn_challenges"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_session_staff_fkey"
    FOREIGN KEY ("browser_session_id", "staff_identity_id")
    REFERENCES "browser_sessions"("id", "platform_staff_identity_id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_mfa_step_up_evidence_token_digest_key"
  ON "platform_mfa_step_up_evidence"("token_digest");
CREATE UNIQUE INDEX "platform_mfa_step_up_evidence_challenge_id_key"
  ON "platform_mfa_step_up_evidence"("challenge_id");
CREATE INDEX "platform_mfa_step_up_evidence_staff_expiry_idx"
  ON "platform_mfa_step_up_evidence"("staff_identity_id", "expires_at");
CREATE INDEX "platform_mfa_step_up_evidence_session_expiry_idx"
  ON "platform_mfa_step_up_evidence"("browser_session_id", "expires_at");

CREATE FUNCTION "assert_active_platform_mfa_step_up_context"(
  target_staff_identity_id UUID,
  target_browser_session_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1
    FROM "browser_sessions" AS session
    INNER JOIN "users" AS account ON account."id" = session."user_id"
    INNER JOIN "platform_staff_identities" AS staff
      ON staff."id" = session."platform_staff_identity_id"
      AND staff."user_id" = account."id"
   WHERE session."id" = target_browser_session_id
     AND session."platform_staff_identity_id" = target_staff_identity_id
     AND session."principal_domain" = 'PLATFORM'
     AND session."organization_id" IS NULL
     AND session."assurance_level" = 'MFA_WEBAUTHN'
     AND session."assurance_at" IS NOT NULL
     AND session."assurance_at" <= clock_timestamp()
     AND session."revoked_at" IS NULL
     AND session."idle_expires_at" > clock_timestamp()
     AND session."absolute_expires_at" > clock_timestamp()
     AND account."status" = 'ACTIVE'
     AND staff."status" = 'ACTIVE'
   FOR UPDATE OF session, account, staff;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA step-up evidence requires the exact active platform session and staff identity';
  END IF;

  PERFORM 1
    FROM "platform_role_assignments" AS assignment
   WHERE assignment."staff_identity_id" = target_staff_identity_id
     AND assignment."revoked_at" IS NULL
     AND assignment."effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA step-up evidence requires an active platform role';
  END IF;
END;
$$;

CREATE FUNCTION "validate_platform_mfa_step_up_evidence_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  challenge_staff_identity_id UUID;
  challenge_browser_session_id UUID;
  challenge_domain "session_principal_domain";
  challenge_ceremony "platform_webauthn_ceremony";
  challenge_purpose "platform_mfa_step_up_purpose";
  challenge_action_digest CHAR(64);
  challenge_expires_at TIMESTAMPTZ(3);
  challenge_consumed_at TIMESTAMPTZ(3);
BEGIN
  SELECT challenge."staff_identity_id",
         challenge."browser_session_id",
         challenge."principal_domain",
         challenge."ceremony",
         challenge."purpose",
         challenge."action_digest",
         challenge."expires_at",
         challenge."consumed_at"
    INTO challenge_staff_identity_id,
         challenge_browser_session_id,
         challenge_domain,
         challenge_ceremony,
         challenge_purpose,
         challenge_action_digest,
         challenge_expires_at,
         challenge_consumed_at
    FROM "platform_webauthn_challenges" AS challenge
   WHERE challenge."id" = NEW."challenge_id"
   FOR UPDATE;

  IF NOT FOUND
     OR challenge_staff_identity_id IS DISTINCT FROM NEW."staff_identity_id"
     OR challenge_browser_session_id IS DISTINCT FROM NEW."browser_session_id"
     OR challenge_domain IS DISTINCT FROM 'PLATFORM'
     OR challenge_ceremony IS DISTINCT FROM 'AUTHENTICATION'
     OR challenge_purpose IS DISTINCT FROM NEW."purpose"
     OR challenge_action_digest IS DISTINCT FROM NEW."action_digest"
     OR challenge_consumed_at IS NULL
     OR challenge_consumed_at > NEW."verified_at"
     OR NEW."verified_at" > challenge_expires_at THEN
    RAISE EXCEPTION 'MFA step-up evidence must reference its exact consumed WebAuthn authentication challenge';
  END IF;

  IF NEW."verified_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '2 minutes' THEN
    RAISE EXCEPTION 'MFA step-up evidence must be fresh and short-lived';
  END IF;

  PERFORM "assert_active_platform_mfa_step_up_context"(
    NEW."staff_identity_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_insert_guard"
BEFORE INSERT ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_mfa_step_up_evidence_insert"();

CREATE FUNCTION "protect_platform_mfa_step_up_evidence_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."browser_session_id",
    NEW."challenge_id",
    NEW."purpose",
    NEW."action_digest",
    NEW."token_digest",
    NEW."verified_at",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."challenge_id",
    OLD."purpose",
    OLD."action_digest",
    OLD."token_digest",
    OLD."verified_at",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'MFA step-up evidence claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL
     OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < OLD."verified_at"
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'MFA step-up evidence may only be consumed once while valid';
  END IF;

  PERFORM "assert_active_platform_mfa_step_up_context"(
    NEW."staff_identity_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_update_guard"
BEFORE UPDATE ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_mfa_step_up_evidence_update"();

CREATE FUNCTION "reject_platform_mfa_step_up_evidence_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'MFA step-up evidence is append-only';
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_delete_guard"
BEFORE DELETE ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "reject_platform_mfa_step_up_evidence_delete"();

CREATE OR REPLACE FUNCTION "validate_security_audit_event"()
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
      'mfaPurpose',
      'tenantStatus',
      'entitlementKey',
      'changedFieldNames'
    )
  ) THEN
    RAISE EXCEPTION 'Security audit metadata contains an unsupported key';
  END IF;

  IF NEW."metadata" ? 'mfaPurpose'
     AND (
       jsonb_typeof(NEW."metadata"->'mfaPurpose') <> 'string'
       OR NEW."metadata"->>'mfaPurpose' NOT IN (
       'SUPPORT_GRANT_REQUEST',
       'SUPPORT_GRANT_APPROVE',
       'SUPPORT_GRANT_REJECT',
       'SUPPORT_GRANT_CANCEL',
       'SUPPORT_GRANT_REVOKE',
       'SUPPORT_GRANT_METADATA_READ'
       )
     ) THEN
    RAISE EXCEPTION 'Security audit MFA purpose is unsupported';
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

    )
  );

CREATE OR REPLACE FUNCTION "protect_platform_webauthn_challenge_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  session_staff_id UUID;
  session_domain "session_principal_domain";
  session_revoked_at TIMESTAMPTZ(3);
  session_idle_expiry TIMESTAMPTZ(3);
  session_absolute_expiry TIMESTAMPTZ(3);
  staff_state "platform_staff_status";
  user_state "user_status";
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."browser_session_id",
    NEW."principal_domain",
    NEW."ceremony",
    NEW."purpose",
    NEW."action_digest",
    NEW."challenge_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."principal_domain",
    OLD."ceremony",
    OLD."purpose",
    OLD."action_digest",
    OLD."challenge_digest",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'WebAuthn challenge claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL THEN
    RAISE EXCEPTION 'WebAuthn challenge consumption is terminal';
  END IF;

  IF NEW."consumed_at" IS NULL OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'WebAuthn challenge may only be consumed once while valid';
  END IF;

  SELECT session."platform_staff_identity_id", session."principal_domain",
         session."revoked_at", session."idle_expires_at", session."absolute_expires_at"
    INTO session_staff_id, session_domain, session_revoked_at,
         session_idle_expiry, session_absolute_expiry
    FROM "browser_sessions" AS session
   WHERE session."id" = NEW."browser_session_id"
   FOR UPDATE;

  SELECT staff."status", account."status"
    INTO staff_state, user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."staff_identity_id"
   FOR UPDATE OF staff, account;

  IF session_staff_id IS DISTINCT FROM NEW."staff_identity_id"
     OR session_domain IS DISTINCT FROM 'PLATFORM'
     OR session_revoked_at IS NOT NULL
     OR session_idle_expiry IS NULL
     OR session_absolute_expiry IS NULL
     OR session_idle_expiry <= clock_timestamp()
     OR session_absolute_expiry <= clock_timestamp()
     OR staff_state IS DISTINCT FROM 'ACTIVE'
     OR user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'WebAuthn challenge cannot be consumed by an inactive or revoked principal';
  END IF;

  RETURN NEW;
END;
$$;

CREATE UNIQUE INDEX "browser_sessions_id_platform_staff_identity_key"
  ON "browser_sessions"("id", "platform_staff_identity_id");

CREATE TABLE "platform_mfa_step_up_evidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "staff_identity_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "challenge_id" UUID NOT NULL,
  "purpose" "platform_mfa_step_up_purpose" NOT NULL,
  "action_digest" CHAR(64) NOT NULL,
  "token_digest" CHAR(64) NOT NULL,
  "verified_at" TIMESTAMPTZ(3) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_mfa_step_up_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_mfa_step_up_evidence_action_digest_check"
    CHECK ("action_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_mfa_step_up_evidence_token_digest_check"
    CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_mfa_step_up_evidence_expiry_check"
    CHECK (
      "expires_at" > "verified_at"
      AND "expires_at" <= "verified_at" + INTERVAL '2 minutes'
    ),
  CONSTRAINT "platform_mfa_step_up_evidence_consumption_check"
    CHECK (
      "consumed_at" IS NULL
      OR ("consumed_at" >= "verified_at" AND "consumed_at" <= "expires_at")
    ),
  CONSTRAINT "platform_mfa_step_up_evidence_staff_fkey"
    FOREIGN KEY ("staff_identity_id")
    REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_session_fkey"
    FOREIGN KEY ("browser_session_id")
    REFERENCES "browser_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_challenge_fkey"
    FOREIGN KEY ("challenge_id")
    REFERENCES "platform_webauthn_challenges"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_mfa_step_up_evidence_session_staff_fkey"
    FOREIGN KEY ("browser_session_id", "staff_identity_id")
    REFERENCES "browser_sessions"("id", "platform_staff_identity_id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_mfa_step_up_evidence_token_digest_key"
  ON "platform_mfa_step_up_evidence"("token_digest");
CREATE UNIQUE INDEX "platform_mfa_step_up_evidence_challenge_id_key"
  ON "platform_mfa_step_up_evidence"("challenge_id");
CREATE INDEX "platform_mfa_step_up_evidence_staff_expiry_idx"
  ON "platform_mfa_step_up_evidence"("staff_identity_id", "expires_at");
CREATE INDEX "platform_mfa_step_up_evidence_session_expiry_idx"
  ON "platform_mfa_step_up_evidence"("browser_session_id", "expires_at");

CREATE FUNCTION "assert_active_platform_mfa_step_up_context"(
  target_staff_identity_id UUID,
  target_browser_session_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1
    FROM "browser_sessions" AS session
    INNER JOIN "users" AS account ON account."id" = session."user_id"
    INNER JOIN "platform_staff_identities" AS staff
      ON staff."id" = session."platform_staff_identity_id"
      AND staff."user_id" = account."id"
   WHERE session."id" = target_browser_session_id
     AND session."platform_staff_identity_id" = target_staff_identity_id
     AND session."principal_domain" = 'PLATFORM'
     AND session."organization_id" IS NULL
     AND session."assurance_level" = 'MFA_WEBAUTHN'
     AND session."assurance_at" IS NOT NULL
     AND session."assurance_at" <= clock_timestamp()
     AND session."revoked_at" IS NULL
     AND session."idle_expires_at" > clock_timestamp()
     AND session."absolute_expires_at" > clock_timestamp()
     AND account."status" = 'ACTIVE'
     AND staff."status" = 'ACTIVE'
   FOR UPDATE OF session, account, staff;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA step-up evidence requires the exact active platform session and staff identity';
  END IF;

  PERFORM 1
    FROM "platform_role_assignments" AS assignment
   WHERE assignment."staff_identity_id" = target_staff_identity_id
     AND assignment."revoked_at" IS NULL
     AND assignment."effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA step-up evidence requires an active platform role';
  END IF;
END;
$$;

CREATE FUNCTION "validate_platform_mfa_step_up_evidence_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  challenge_staff_identity_id UUID;
  challenge_browser_session_id UUID;
  challenge_domain "session_principal_domain";
  challenge_ceremony "platform_webauthn_ceremony";
  challenge_purpose "platform_mfa_step_up_purpose";
  challenge_action_digest CHAR(64);
  challenge_expires_at TIMESTAMPTZ(3);
  challenge_consumed_at TIMESTAMPTZ(3);
BEGIN
  SELECT challenge."staff_identity_id",
         challenge."browser_session_id",
         challenge."principal_domain",
         challenge."ceremony",
         challenge."purpose",
         challenge."action_digest",
         challenge."expires_at",
         challenge."consumed_at"
    INTO challenge_staff_identity_id,
         challenge_browser_session_id,
         challenge_domain,
         challenge_ceremony,
         challenge_purpose,
         challenge_action_digest,
         challenge_expires_at,
         challenge_consumed_at
    FROM "platform_webauthn_challenges" AS challenge
   WHERE challenge."id" = NEW."challenge_id"
   FOR UPDATE;

  IF NOT FOUND
     OR challenge_staff_identity_id IS DISTINCT FROM NEW."staff_identity_id"
     OR challenge_browser_session_id IS DISTINCT FROM NEW."browser_session_id"
     OR challenge_domain IS DISTINCT FROM 'PLATFORM'
     OR challenge_ceremony IS DISTINCT FROM 'AUTHENTICATION'
     OR challenge_purpose IS DISTINCT FROM NEW."purpose"
     OR challenge_action_digest IS DISTINCT FROM NEW."action_digest"
     OR challenge_consumed_at IS NULL
     OR challenge_consumed_at > NEW."verified_at"
     OR NEW."verified_at" > challenge_expires_at THEN
    RAISE EXCEPTION 'MFA step-up evidence must reference its exact consumed WebAuthn authentication challenge';
  END IF;

  IF NEW."verified_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '2 minutes' THEN
    RAISE EXCEPTION 'MFA step-up evidence must be fresh and short-lived';
  END IF;

  PERFORM "assert_active_platform_mfa_step_up_context"(
    NEW."staff_identity_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_insert_guard"
BEFORE INSERT ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_mfa_step_up_evidence_insert"();

CREATE FUNCTION "protect_platform_mfa_step_up_evidence_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."browser_session_id",
    NEW."challenge_id",
    NEW."purpose",
    NEW."action_digest",
    NEW."token_digest",
    NEW."verified_at",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."challenge_id",
    OLD."purpose",
    OLD."action_digest",
    OLD."token_digest",
    OLD."verified_at",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'MFA step-up evidence claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL
     OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < OLD."verified_at"
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'MFA step-up evidence may only be consumed once while valid';
  END IF;

  PERFORM "assert_active_platform_mfa_step_up_context"(
    NEW."staff_identity_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_update_guard"
BEFORE UPDATE ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_mfa_step_up_evidence_update"();

CREATE FUNCTION "reject_platform_mfa_step_up_evidence_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'MFA step-up evidence is append-only';
END;
$$;

CREATE TRIGGER "platform_mfa_step_up_evidence_delete_guard"
BEFORE DELETE ON "platform_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "reject_platform_mfa_step_up_evidence_delete"();

CREATE OR REPLACE FUNCTION "validate_security_audit_event"()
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
      'mfaPurpose',
      'tenantStatus',
      'entitlementKey',
      'changedFieldNames'
    )
  ) THEN
    RAISE EXCEPTION 'Security audit metadata contains an unsupported key';
  END IF;

  IF NEW."metadata" ? 'mfaPurpose'
     AND (
       jsonb_typeof(NEW."metadata"->'mfaPurpose') <> 'string'
       OR NEW."metadata"->>'mfaPurpose' NOT IN (
       'SUPPORT_GRANT_REQUEST',
       'SUPPORT_GRANT_APPROVE',
       'SUPPORT_GRANT_REJECT',
       'SUPPORT_GRANT_CANCEL',
       'SUPPORT_GRANT_REVOKE',
       'SUPPORT_GRANT_METADATA_READ'
       )
     ) THEN
    RAISE EXCEPTION 'Security audit MFA purpose is unsupported';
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
