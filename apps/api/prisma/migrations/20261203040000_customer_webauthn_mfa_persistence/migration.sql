CREATE TYPE "customer_webauthn_ceremony" AS ENUM ('REGISTRATION', 'AUTHENTICATION');

CREATE TYPE "customer_mfa_step_up_purpose" AS ENUM (
  'ORGANIZATION_OWNERSHIP_TRANSFER',
  'MEMBER_SUSPEND',
  'MEMBER_REMOVE',
  'ROLE_ASSIGN',
  'CREDENTIAL_CREATE',
  'CREDENTIAL_ROTATE',
  'CREDENTIAL_REVOKE'
);

CREATE TABLE "customer_webauthn_credentials" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "credential_id" VARCHAR(1024) NOT NULL,
  "public_key" BYTEA NOT NULL,
  "sign_count" BIGINT NOT NULL DEFAULT 0,
  "aaguid" UUID,
  "credential_device_type" VARCHAR(32) NOT NULL,
  "backed_up" BOOLEAN NOT NULL DEFAULT FALSE,
  "transports" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_used_at" TIMESTAMPTZ(3),
  "revoked_at" TIMESTAMPTZ(3),
  CONSTRAINT "customer_webauthn_credentials_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customer_webauthn_credentials_id_format_check"
    CHECK (
      char_length("credential_id") BETWEEN 1 AND 1024
      AND "credential_id" ~ '^[A-Za-z0-9_-]+$'
    ),
  CONSTRAINT "customer_webauthn_credentials_public_key_size_check"
    CHECK (octet_length("public_key") BETWEEN 1 AND 4096),
  CONSTRAINT "customer_webauthn_credentials_sign_count_check"
    CHECK ("sign_count" >= 0),
  CONSTRAINT "customer_webauthn_credentials_device_type_check"
    CHECK ("credential_device_type" IN ('singleDevice', 'multiDevice')),
  CONSTRAINT "customer_webauthn_credentials_transports_check"
    CHECK ("transports" <@ ARRAY['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card']::TEXT[]),
  CONSTRAINT "customer_webauthn_credentials_last_used_check"
    CHECK ("last_used_at" IS NULL OR "last_used_at" >= "created_at"),
  CONSTRAINT "customer_webauthn_credentials_revoked_check"
    CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at"),
  CONSTRAINT "customer_webauthn_credentials_user_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "customer_webauthn_credentials_credential_id_key"
  ON "customer_webauthn_credentials"("credential_id");
CREATE INDEX "customer_webauthn_credentials_user_revoked_idx"
  ON "customer_webauthn_credentials"("user_id", "revoked_at");

CREATE TABLE "customer_webauthn_challenges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "membership_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "principal_domain" "session_principal_domain" NOT NULL DEFAULT 'CUSTOMER',
  "ceremony" "customer_webauthn_ceremony" NOT NULL,
  "purpose" "customer_mfa_step_up_purpose",
  "action_digest" CHAR(64),
  "challenge_digest" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_webauthn_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customer_webauthn_challenges_domain_check"
    CHECK ("principal_domain" = 'CUSTOMER'),
  CONSTRAINT "customer_webauthn_challenges_digest_check"
    CHECK ("challenge_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "customer_webauthn_challenges_expiry_check"
    CHECK (
      "expires_at" > "created_at"
      AND "expires_at" <= "created_at" + INTERVAL '5 minutes'
    ),
  CONSTRAINT "customer_webauthn_challenges_consumed_check"
    CHECK (
      "consumed_at" IS NULL
      OR ("consumed_at" >= "created_at" AND "consumed_at" <= "expires_at")
    ),
  CONSTRAINT "customer_webauthn_challenges_purpose_binding_check"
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
        AND "action_digest" ~ '^[0-9a-f]{64}
      )
    ),
  CONSTRAINT "customer_webauthn_challenges_user_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_webauthn_challenges_membership_fkey"
    FOREIGN KEY ("organization_id", "membership_id")
    REFERENCES "organization_memberships"("organization_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_webauthn_challenges_session_fkey"
    FOREIGN KEY ("browser_session_id") REFERENCES "browser_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "customer_webauthn_challenges_digest_key"
  ON "customer_webauthn_challenges"("challenge_digest");
CREATE INDEX "customer_webauthn_challenges_user_expiry_idx"
  ON "customer_webauthn_challenges"("user_id", "expires_at");
CREATE INDEX "customer_webauthn_challenges_membership_expiry_idx"
  ON "customer_webauthn_challenges"("organization_id", "membership_id", "expires_at");
CREATE INDEX "customer_webauthn_challenges_session_expiry_idx"
  ON "customer_webauthn_challenges"("browser_session_id", "expires_at");

CREATE TABLE "customer_mfa_step_up_evidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "membership_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "challenge_id" UUID NOT NULL,
  "purpose" "customer_mfa_step_up_purpose" NOT NULL,
  "action_digest" CHAR(64) NOT NULL,
  "token_digest" CHAR(64) NOT NULL,
  "verified_at" TIMESTAMPTZ(3) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_mfa_step_up_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customer_mfa_step_up_evidence_action_digest_check"
    CHECK ("action_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "customer_mfa_step_up_evidence_token_digest_check"
    CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "customer_mfa_step_up_evidence_expiry_check"
    CHECK (
      "expires_at" > "verified_at"
      AND "expires_at" <= "verified_at" + INTERVAL '2 minutes'
    ),
  CONSTRAINT "customer_mfa_step_up_evidence_consumption_check"
    CHECK (
      "consumed_at" IS NULL
      OR ("consumed_at" >= "verified_at" AND "consumed_at" <= "expires_at")
    ),
  CONSTRAINT "customer_mfa_step_up_evidence_user_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_mfa_step_up_evidence_membership_fkey"
    FOREIGN KEY ("organization_id", "membership_id")
    REFERENCES "organization_memberships"("organization_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_mfa_step_up_evidence_session_fkey"
    FOREIGN KEY ("browser_session_id") REFERENCES "browser_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_mfa_step_up_evidence_challenge_fkey"
    FOREIGN KEY ("challenge_id") REFERENCES "customer_webauthn_challenges"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "customer_mfa_step_up_evidence_challenge_id_key"
  ON "customer_mfa_step_up_evidence"("challenge_id");
CREATE UNIQUE INDEX "customer_mfa_step_up_evidence_token_digest_key"
  ON "customer_mfa_step_up_evidence"("token_digest");
CREATE INDEX "customer_mfa_step_up_evidence_user_expiry_idx"
  ON "customer_mfa_step_up_evidence"("user_id", "expires_at");
CREATE INDEX "customer_mfa_step_up_evidence_membership_expiry_idx"
  ON "customer_mfa_step_up_evidence"("organization_id", "membership_id", "expires_at");
CREATE INDEX "customer_mfa_step_up_evidence_session_expiry_idx"
  ON "customer_mfa_step_up_evidence"("browser_session_id", "expires_at");

CREATE FUNCTION "assert_active_customer_mfa_context"(
  target_user_id UUID,
  target_organization_id UUID,
  target_membership_id UUID,
  target_browser_session_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1
    FROM "browser_sessions" AS session
    INNER JOIN "users" AS account ON account."id" = session."user_id"
    INNER JOIN "organizations" AS organization
      ON organization."id" = session."organization_id"
    INNER JOIN "organization_memberships" AS membership
      ON membership."organization_id" = organization."id"
      AND membership."user_id" = account."id"
   WHERE session."id" = target_browser_session_id
     AND session."user_id" = target_user_id
     AND session."organization_id" = target_organization_id
     AND session."principal_domain" = 'CUSTOMER'
     AND session."platform_staff_identity_id" IS NULL
     AND session."revoked_at" IS NULL
     AND session."idle_expires_at" > clock_timestamp()
     AND session."absolute_expires_at" > clock_timestamp()
     AND account."status" = 'ACTIVE'
     AND organization."status" = 'ACTIVE'
     AND membership."id" = target_membership_id
     AND membership."status" = 'ACTIVE'
   FOR UPDATE OF session, account, organization, membership;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer MFA requires the exact active customer session and membership';
  END IF;
END;
$$;

CREATE FUNCTION "validate_customer_webauthn_credential_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  user_state "user_status";
BEGIN
  SELECT "status"
    INTO user_state
    FROM "users"
   WHERE "id" = NEW."user_id"
   FOR UPDATE;

  IF user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'A customer WebAuthn credential requires an active user';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_webauthn_credentials_insert_guard"
BEFORE INSERT ON "customer_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "validate_customer_webauthn_credential_insert"();

CREATE FUNCTION "protect_customer_webauthn_credential_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."user_id",
    NEW."credential_id",
    NEW."public_key",
    NEW."aaguid",
    NEW."credential_device_type",
    NEW."transports",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."user_id",
    OLD."credential_id",
    OLD."public_key",
    OLD."aaguid",
    OLD."credential_device_type",
    OLD."transports",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Customer WebAuthn credential identity and public-key claims are immutable';
  END IF;

  IF NEW."sign_count" < OLD."sign_count" THEN
    RAISE EXCEPTION 'Customer WebAuthn signature counter cannot decrease';
  END IF;

  IF OLD."last_used_at" IS NOT NULL
     AND (NEW."last_used_at" IS NULL OR NEW."last_used_at" < OLD."last_used_at") THEN
    RAISE EXCEPTION 'Customer WebAuthn last-used timestamp must be monotonic';
  END IF;

  IF NEW."last_used_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."revoked_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Customer WebAuthn credential timestamps cannot be in the future';
  END IF;

  IF OLD."revoked_at" IS NOT NULL
     AND ROW(NEW."sign_count", NEW."backed_up", NEW."last_used_at")
       IS DISTINCT FROM ROW(OLD."sign_count", OLD."backed_up", OLD."last_used_at") THEN
    RAISE EXCEPTION 'A revoked customer WebAuthn credential cannot be used or modified';
  END IF;

  IF OLD."revoked_at" IS NOT NULL
     AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
    RAISE EXCEPTION 'Customer WebAuthn credential revocation is terminal';
  END IF;

  IF NEW."revoked_at" IS NOT NULL
     AND OLD."revoked_at" IS NULL
     AND NEW."revoked_at" < OLD."created_at" THEN
    RAISE EXCEPTION 'Customer WebAuthn credential cannot be revoked before creation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_webauthn_credentials_update_guard"
BEFORE UPDATE ON "customer_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "protect_customer_webauthn_credential_update"();

CREATE FUNCTION "reject_customer_webauthn_credential_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Customer WebAuthn credentials are append-only; revoke instead of deleting';
END;
$$;

CREATE TRIGGER "customer_webauthn_credentials_delete_guard"
BEFORE DELETE ON "customer_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "reject_customer_webauthn_credential_delete"();

CREATE FUNCTION "validate_customer_webauthn_challenge_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."principal_domain" IS DISTINCT FROM 'CUSTOMER' THEN
    RAISE EXCEPTION 'Customer WebAuthn challenges must use the CUSTOMER principal domain';
  END IF;

  IF NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'A customer WebAuthn challenge must expire within five minutes';
  END IF;

  PERFORM "assert_active_customer_mfa_context"(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_webauthn_challenges_insert_guard"
BEFORE INSERT ON "customer_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "validate_customer_webauthn_challenge_insert"();

CREATE FUNCTION "protect_customer_webauthn_challenge_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id",
    NEW."principal_domain",
    NEW."ceremony",
    NEW."purpose",
    NEW."action_digest",
    NEW."challenge_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."user_id",
    OLD."organization_id",
    OLD."membership_id",
    OLD."browser_session_id",
    OLD."principal_domain",
    OLD."ceremony",
    OLD."purpose",
    OLD."action_digest",
    OLD."challenge_digest",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Customer WebAuthn challenge claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL
     OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Customer WebAuthn challenge may only be consumed once while valid';
  END IF;

  PERFORM "assert_active_customer_mfa_context"(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_webauthn_challenges_update_guard"
BEFORE UPDATE ON "customer_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "protect_customer_webauthn_challenge_update"();

CREATE FUNCTION "reject_customer_webauthn_challenge_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Customer WebAuthn challenges are append-only';
END;
$$;

CREATE TRIGGER "customer_webauthn_challenges_delete_guard"
BEFORE DELETE ON "customer_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "reject_customer_webauthn_challenge_delete"();

CREATE FUNCTION "validate_customer_mfa_step_up_evidence_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  challenge_user_id UUID;
  challenge_organization_id UUID;
  challenge_membership_id UUID;
  challenge_browser_session_id UUID;
  challenge_domain "session_principal_domain";
  challenge_ceremony "customer_webauthn_ceremony";
  challenge_purpose "customer_mfa_step_up_purpose";
  challenge_action_digest CHAR(64);
  challenge_expires_at TIMESTAMPTZ(3);
  challenge_consumed_at TIMESTAMPTZ(3);
BEGIN
  SELECT challenge."user_id",
         challenge."organization_id",
         challenge."membership_id",
         challenge."browser_session_id",
         challenge."principal_domain",
         challenge."ceremony",
         challenge."purpose",
         challenge."action_digest",
         challenge."expires_at",
         challenge."consumed_at"
    INTO challenge_user_id,
         challenge_organization_id,
         challenge_membership_id,
         challenge_browser_session_id,
         challenge_domain,
         challenge_ceremony,
         challenge_purpose,
         challenge_action_digest,
         challenge_expires_at,
         challenge_consumed_at
    FROM "customer_webauthn_challenges" AS challenge
   WHERE challenge."id" = NEW."challenge_id"
   FOR UPDATE;

  IF NOT FOUND
     OR challenge_user_id IS DISTINCT FROM NEW."user_id"
     OR challenge_organization_id IS DISTINCT FROM NEW."organization_id"
     OR challenge_membership_id IS DISTINCT FROM NEW."membership_id"
     OR challenge_browser_session_id IS DISTINCT FROM NEW."browser_session_id"
     OR challenge_domain IS DISTINCT FROM 'CUSTOMER'
     OR challenge_ceremony IS DISTINCT FROM 'AUTHENTICATION'
     OR challenge_purpose IS DISTINCT FROM NEW."purpose"
     OR challenge_action_digest IS DISTINCT FROM NEW."action_digest"
     OR challenge_consumed_at IS NULL
     OR challenge_consumed_at > NEW."verified_at"
     OR NEW."verified_at" > challenge_expires_at THEN
    RAISE EXCEPTION 'Customer MFA evidence must reference its exact consumed WebAuthn authentication challenge';
  END IF;

  IF NEW."verified_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > NEW."verified_at" + INTERVAL '2 minutes' THEN
    RAISE EXCEPTION 'Customer MFA evidence must be fresh and short-lived';
  END IF;

  PERFORM "assert_active_customer_mfa_context"(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_mfa_step_up_evidence_insert_guard"
BEFORE INSERT ON "customer_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "validate_customer_mfa_step_up_evidence_insert"();

CREATE FUNCTION "protect_customer_mfa_step_up_evidence_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id",
    NEW."challenge_id",
    NEW."purpose",
    NEW."action_digest",
    NEW."token_digest",
    NEW."verified_at",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."user_id",
    OLD."organization_id",
    OLD."membership_id",
    OLD."browser_session_id",
    OLD."challenge_id",
    OLD."purpose",
    OLD."action_digest",
    OLD."token_digest",
    OLD."verified_at",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Customer MFA step-up evidence claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL
     OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < OLD."verified_at"
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Customer MFA step-up evidence may only be consumed once while valid';
  END IF;

  PERFORM "assert_active_customer_mfa_context"(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_mfa_step_up_evidence_update_guard"
BEFORE UPDATE ON "customer_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "protect_customer_mfa_step_up_evidence_update"();

CREATE FUNCTION "reject_customer_mfa_step_up_evidence_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Customer MFA step-up evidence is append-only';
END;
$$;

CREATE TRIGGER "customer_mfa_step_up_evidence_delete_guard"
BEFORE DELETE ON "customer_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "reject_customer_mfa_step_up_evidence_delete"();

      )
    ),
  CONSTRAINT "customer_webauthn_challenges_user_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_webauthn_challenges_membership_fkey"
    FOREIGN KEY ("organization_id", "membership_id")
    REFERENCES "organization_memberships"("organization_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_webauthn_challenges_session_fkey"
    FOREIGN KEY ("browser_session_id") REFERENCES "browser_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "customer_webauthn_challenges_digest_key"
  ON "customer_webauthn_challenges"("challenge_digest");
CREATE INDEX "customer_webauthn_challenges_user_expiry_idx"
  ON "customer_webauthn_challenges"("user_id", "expires_at");
CREATE INDEX "customer_webauthn_challenges_membership_expiry_idx"
  ON "customer_webauthn_challenges"("organization_id", "membership_id", "expires_at");
CREATE INDEX "customer_webauthn_challenges_session_expiry_idx"
  ON "customer_webauthn_challenges"("browser_session_id", "expires_at");

CREATE TABLE "customer_mfa_step_up_evidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "membership_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "challenge_id" UUID NOT NULL,
  "purpose" "customer_mfa_step_up_purpose" NOT NULL,
  "action_digest" CHAR(64) NOT NULL,
  "token_digest" CHAR(64) NOT NULL,
  "verified_at" TIMESTAMPTZ(3) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_mfa_step_up_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customer_mfa_step_up_evidence_action_digest_check"
    CHECK ("action_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "customer_mfa_step_up_evidence_token_digest_check"
    CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "customer_mfa_step_up_evidence_expiry_check"
    CHECK (
      "expires_at" > "verified_at"
      AND "expires_at" <= "verified_at" + INTERVAL '2 minutes'
    ),
  CONSTRAINT "customer_mfa_step_up_evidence_consumption_check"
    CHECK (
      "consumed_at" IS NULL
      OR ("consumed_at" >= "verified_at" AND "consumed_at" <= "expires_at")
    ),
  CONSTRAINT "customer_mfa_step_up_evidence_user_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_mfa_step_up_evidence_membership_fkey"
    FOREIGN KEY ("organization_id", "membership_id")
    REFERENCES "organization_memberships"("organization_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_mfa_step_up_evidence_session_fkey"
    FOREIGN KEY ("browser_session_id") REFERENCES "browser_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_mfa_step_up_evidence_challenge_fkey"
    FOREIGN KEY ("challenge_id") REFERENCES "customer_webauthn_challenges"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "customer_mfa_step_up_evidence_challenge_id_key"
  ON "customer_mfa_step_up_evidence"("challenge_id");
CREATE UNIQUE INDEX "customer_mfa_step_up_evidence_token_digest_key"
  ON "customer_mfa_step_up_evidence"("token_digest");
CREATE INDEX "customer_mfa_step_up_evidence_user_expiry_idx"
  ON "customer_mfa_step_up_evidence"("user_id", "expires_at");
CREATE INDEX "customer_mfa_step_up_evidence_membership_expiry_idx"
  ON "customer_mfa_step_up_evidence"("organization_id", "membership_id", "expires_at");
CREATE INDEX "customer_mfa_step_up_evidence_session_expiry_idx"
  ON "customer_mfa_step_up_evidence"("browser_session_id", "expires_at");

CREATE FUNCTION "assert_active_customer_mfa_context"(
  target_user_id UUID,
  target_organization_id UUID,
  target_membership_id UUID,
  target_browser_session_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1
    FROM "browser_sessions" AS session
    INNER JOIN "users" AS account ON account."id" = session."user_id"
    INNER JOIN "organizations" AS organization
      ON organization."id" = session."organization_id"
    INNER JOIN "organization_memberships" AS membership
      ON membership."organization_id" = organization."id"
      AND membership."user_id" = account."id"
   WHERE session."id" = target_browser_session_id
     AND session."user_id" = target_user_id
     AND session."organization_id" = target_organization_id
     AND session."principal_domain" = 'CUSTOMER'
     AND session."platform_staff_identity_id" IS NULL
     AND session."revoked_at" IS NULL
     AND session."idle_expires_at" > clock_timestamp()
     AND session."absolute_expires_at" > clock_timestamp()
     AND account."status" = 'ACTIVE'
     AND organization."status" = 'ACTIVE'
     AND membership."id" = target_membership_id
     AND membership."status" = 'ACTIVE'
   FOR UPDATE OF session, account, organization, membership;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer MFA requires the exact active customer session and membership';
  END IF;
END;
$$;

CREATE FUNCTION "validate_customer_webauthn_credential_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  user_state "user_status";
BEGIN
  SELECT "status"
    INTO user_state
    FROM "users"
   WHERE "id" = NEW."user_id"
   FOR UPDATE;

  IF user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'A customer WebAuthn credential requires an active user';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_webauthn_credentials_insert_guard"
BEFORE INSERT ON "customer_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "validate_customer_webauthn_credential_insert"();

CREATE FUNCTION "protect_customer_webauthn_credential_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."user_id",
    NEW."credential_id",
    NEW."public_key",
    NEW."aaguid",
    NEW."credential_device_type",
    NEW."transports",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."user_id",
    OLD."credential_id",
    OLD."public_key",
    OLD."aaguid",
    OLD."credential_device_type",
    OLD."transports",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Customer WebAuthn credential identity and public-key claims are immutable';
  END IF;

  IF NEW."sign_count" < OLD."sign_count" THEN
    RAISE EXCEPTION 'Customer WebAuthn signature counter cannot decrease';
  END IF;

  IF OLD."last_used_at" IS NOT NULL
     AND (NEW."last_used_at" IS NULL OR NEW."last_used_at" < OLD."last_used_at") THEN
    RAISE EXCEPTION 'Customer WebAuthn last-used timestamp must be monotonic';
  END IF;

  IF NEW."last_used_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."revoked_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Customer WebAuthn credential timestamps cannot be in the future';
  END IF;

  IF OLD."revoked_at" IS NOT NULL
     AND ROW(NEW."sign_count", NEW."backed_up", NEW."last_used_at")
       IS DISTINCT FROM ROW(OLD."sign_count", OLD."backed_up", OLD."last_used_at") THEN
    RAISE EXCEPTION 'A revoked customer WebAuthn credential cannot be used or modified';
  END IF;

  IF OLD."revoked_at" IS NOT NULL
     AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
    RAISE EXCEPTION 'Customer WebAuthn credential revocation is terminal';
  END IF;

  IF NEW."revoked_at" IS NOT NULL
     AND OLD."revoked_at" IS NULL
     AND NEW."revoked_at" < OLD."created_at" THEN
    RAISE EXCEPTION 'Customer WebAuthn credential cannot be revoked before creation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_webauthn_credentials_update_guard"
BEFORE UPDATE ON "customer_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "protect_customer_webauthn_credential_update"();

CREATE FUNCTION "reject_customer_webauthn_credential_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Customer WebAuthn credentials are append-only; revoke instead of deleting';
END;
$$;

CREATE TRIGGER "customer_webauthn_credentials_delete_guard"
BEFORE DELETE ON "customer_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "reject_customer_webauthn_credential_delete"();

CREATE FUNCTION "validate_customer_webauthn_challenge_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."principal_domain" IS DISTINCT FROM 'CUSTOMER' THEN
    RAISE EXCEPTION 'Customer WebAuthn challenges must use the CUSTOMER principal domain';
  END IF;

  IF NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'A customer WebAuthn challenge must expire within five minutes';
  END IF;

  PERFORM "assert_active_customer_mfa_context"(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_webauthn_challenges_insert_guard"
BEFORE INSERT ON "customer_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "validate_customer_webauthn_challenge_insert"();

CREATE FUNCTION "protect_customer_webauthn_challenge_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id",
    NEW."principal_domain",
    NEW."ceremony",
    NEW."purpose",
    NEW."action_digest",
    NEW."challenge_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."user_id",
    OLD."organization_id",
    OLD."membership_id",
    OLD."browser_session_id",
    OLD."principal_domain",
    OLD."ceremony",
    OLD."purpose",
    OLD."action_digest",
    OLD."challenge_digest",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Customer WebAuthn challenge claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL
     OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Customer WebAuthn challenge may only be consumed once while valid';
  END IF;

  PERFORM "assert_active_customer_mfa_context"(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_webauthn_challenges_update_guard"
BEFORE UPDATE ON "customer_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "protect_customer_webauthn_challenge_update"();

CREATE FUNCTION "reject_customer_webauthn_challenge_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Customer WebAuthn challenges are append-only';
END;
$$;

CREATE TRIGGER "customer_webauthn_challenges_delete_guard"
BEFORE DELETE ON "customer_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "reject_customer_webauthn_challenge_delete"();

CREATE FUNCTION "validate_customer_mfa_step_up_evidence_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  challenge_user_id UUID;
  challenge_organization_id UUID;
  challenge_membership_id UUID;
  challenge_browser_session_id UUID;
  challenge_domain "session_principal_domain";
  challenge_ceremony "customer_webauthn_ceremony";
  challenge_purpose "customer_mfa_step_up_purpose";
  challenge_action_digest CHAR(64);
  challenge_expires_at TIMESTAMPTZ(3);
  challenge_consumed_at TIMESTAMPTZ(3);
BEGIN
  SELECT challenge."user_id",
         challenge."organization_id",
         challenge."membership_id",
         challenge."browser_session_id",
         challenge."principal_domain",
         challenge."ceremony",
         challenge."purpose",
         challenge."action_digest",
         challenge."expires_at",
         challenge."consumed_at"
    INTO challenge_user_id,
         challenge_organization_id,
         challenge_membership_id,
         challenge_browser_session_id,
         challenge_domain,
         challenge_ceremony,
         challenge_purpose,
         challenge_action_digest,
         challenge_expires_at,
         challenge_consumed_at
    FROM "customer_webauthn_challenges" AS challenge
   WHERE challenge."id" = NEW."challenge_id"
   FOR UPDATE;

  IF NOT FOUND
     OR challenge_user_id IS DISTINCT FROM NEW."user_id"
     OR challenge_organization_id IS DISTINCT FROM NEW."organization_id"
     OR challenge_membership_id IS DISTINCT FROM NEW."membership_id"
     OR challenge_browser_session_id IS DISTINCT FROM NEW."browser_session_id"
     OR challenge_domain IS DISTINCT FROM 'CUSTOMER'
     OR challenge_ceremony IS DISTINCT FROM 'AUTHENTICATION'
     OR challenge_purpose IS DISTINCT FROM NEW."purpose"
     OR challenge_action_digest IS DISTINCT FROM NEW."action_digest"
     OR challenge_consumed_at IS NULL
     OR challenge_consumed_at > NEW."verified_at"
     OR NEW."verified_at" > challenge_expires_at THEN
    RAISE EXCEPTION 'Customer MFA evidence must reference its exact consumed WebAuthn authentication challenge';
  END IF;

  IF NEW."verified_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > NEW."verified_at" + INTERVAL '2 minutes' THEN
    RAISE EXCEPTION 'Customer MFA evidence must be fresh and short-lived';
  END IF;

  PERFORM "assert_active_customer_mfa_context"(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_mfa_step_up_evidence_insert_guard"
BEFORE INSERT ON "customer_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "validate_customer_mfa_step_up_evidence_insert"();

CREATE FUNCTION "protect_customer_mfa_step_up_evidence_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id",
    NEW."challenge_id",
    NEW."purpose",
    NEW."action_digest",
    NEW."token_digest",
    NEW."verified_at",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."user_id",
    OLD."organization_id",
    OLD."membership_id",
    OLD."browser_session_id",
    OLD."challenge_id",
    OLD."purpose",
    OLD."action_digest",
    OLD."token_digest",
    OLD."verified_at",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Customer MFA step-up evidence claims are immutable';
  END IF;

  IF OLD."consumed_at" IS NOT NULL
     OR NEW."consumed_at" IS NULL
     OR OLD."expires_at" <= clock_timestamp()
     OR NEW."consumed_at" < OLD."verified_at"
     OR NEW."consumed_at" > OLD."expires_at"
     OR NEW."consumed_at" < clock_timestamp() - INTERVAL '5 seconds'
     OR NEW."consumed_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Customer MFA step-up evidence may only be consumed once while valid';
  END IF;

  PERFORM "assert_active_customer_mfa_context"(
    NEW."user_id",
    NEW."organization_id",
    NEW."membership_id",
    NEW."browser_session_id"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER "customer_mfa_step_up_evidence_update_guard"
BEFORE UPDATE ON "customer_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "protect_customer_mfa_step_up_evidence_update"();

CREATE FUNCTION "reject_customer_mfa_step_up_evidence_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Customer MFA step-up evidence is append-only';
END;
$$;

CREATE TRIGGER "customer_mfa_step_up_evidence_delete_guard"
BEFORE DELETE ON "customer_mfa_step_up_evidence"
FOR EACH ROW
EXECUTE FUNCTION "reject_customer_mfa_step_up_evidence_delete"();
