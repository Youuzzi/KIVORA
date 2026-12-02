CREATE TYPE "platform_webauthn_ceremony" AS ENUM ('REGISTRATION', 'AUTHENTICATION');

CREATE TABLE "platform_webauthn_credentials" (
  "id" UUID NOT NULL,
  "staff_identity_id" UUID NOT NULL,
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
  CONSTRAINT "platform_webauthn_credentials_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_webauthn_credentials_id_format_check"
    CHECK (char_length("credential_id") BETWEEN 1 AND 1024 AND "credential_id" ~ '^[A-Za-z0-9_-]+$'),
  CONSTRAINT "platform_webauthn_credentials_public_key_size_check"
    CHECK (octet_length("public_key") BETWEEN 1 AND 4096),
  CONSTRAINT "platform_webauthn_credentials_sign_count_check"
    CHECK ("sign_count" >= 0),
  CONSTRAINT "platform_webauthn_credentials_device_type_check"
    CHECK ("credential_device_type" IN ('singleDevice', 'multiDevice')),
  CONSTRAINT "platform_webauthn_credentials_transports_check"
    CHECK ("transports" <@ ARRAY['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card']::TEXT[]),
  CONSTRAINT "platform_webauthn_credentials_last_used_check"
    CHECK ("last_used_at" IS NULL OR "last_used_at" >= "created_at"),
  CONSTRAINT "platform_webauthn_credentials_revoked_check"
    CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at"),
  CONSTRAINT "platform_webauthn_credentials_staff_fkey"
    FOREIGN KEY ("staff_identity_id") REFERENCES "platform_staff_identities" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_webauthn_credentials_credential_id_key"
  ON "platform_webauthn_credentials" ("credential_id");
CREATE INDEX "platform_webauthn_credentials_staff_revoked_idx"
  ON "platform_webauthn_credentials" ("staff_identity_id", "revoked_at");

CREATE TABLE "platform_webauthn_challenges" (
  "id" UUID NOT NULL,
  "staff_identity_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "principal_domain" "session_principal_domain" NOT NULL DEFAULT 'PLATFORM',
  "ceremony" "platform_webauthn_ceremony" NOT NULL,
  "challenge_digest" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_webauthn_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_webauthn_challenges_domain_check"
    CHECK ("principal_domain" = 'PLATFORM'),
  CONSTRAINT "platform_webauthn_challenges_digest_check"
    CHECK ("challenge_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_webauthn_challenges_expiry_check"
    CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + INTERVAL '5 minutes'),
  CONSTRAINT "platform_webauthn_challenges_consumed_check"
    CHECK ("consumed_at" IS NULL OR ("consumed_at" >= "created_at" AND "consumed_at" <= "expires_at")),
  CONSTRAINT "platform_webauthn_challenges_staff_fkey"
    FOREIGN KEY ("staff_identity_id") REFERENCES "platform_staff_identities" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_webauthn_challenges_session_context_fkey"
    FOREIGN KEY ("browser_session_id") REFERENCES "browser_sessions" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_webauthn_challenges_digest_key"
  ON "platform_webauthn_challenges" ("challenge_digest");
CREATE INDEX "platform_webauthn_challenges_staff_expiry_idx"
  ON "platform_webauthn_challenges" ("staff_identity_id", "expires_at");
CREATE INDEX "platform_webauthn_challenges_session_expiry_idx"
  ON "platform_webauthn_challenges" ("browser_session_id", "expires_at");

CREATE FUNCTION "validate_platform_webauthn_credential_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  staff_state "platform_staff_status";
  user_state "user_status";
BEGIN
  SELECT staff."status", account."status"
    INTO staff_state, user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."staff_identity_id"
   FOR UPDATE OF staff, account;

  IF staff_state IS DISTINCT FROM 'ACTIVE' OR user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'A WebAuthn credential requires an active platform staff identity and user';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_webauthn_credentials_insert_guard"
BEFORE INSERT ON "platform_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_webauthn_credential_insert"();

CREATE FUNCTION "protect_platform_webauthn_credential_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."credential_id",
    NEW."public_key",
    NEW."aaguid",
    NEW."credential_device_type",
    NEW."transports",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."credential_id",
    OLD."public_key",
    OLD."aaguid",
    OLD."credential_device_type",
    OLD."transports",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'WebAuthn credential identity and public-key claims are immutable';
  END IF;

  IF NEW."sign_count" < OLD."sign_count" THEN
    RAISE EXCEPTION 'WebAuthn signature counter cannot decrease';
  END IF;

  IF OLD."last_used_at" IS NOT NULL
     AND (NEW."last_used_at" IS NULL OR NEW."last_used_at" < OLD."last_used_at") THEN
    RAISE EXCEPTION 'WebAuthn credential last-used timestamp must be monotonic';
  END IF;

  IF NEW."last_used_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."revoked_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'WebAuthn credential timestamps cannot be in the future';
  END IF;

  IF OLD."revoked_at" IS NOT NULL
     AND ROW(NEW."sign_count", NEW."backed_up", NEW."last_used_at")
       IS DISTINCT FROM ROW(OLD."sign_count", OLD."backed_up", OLD."last_used_at") THEN
    RAISE EXCEPTION 'A revoked WebAuthn credential cannot be used or modified';
  END IF;

  IF OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
    RAISE EXCEPTION 'WebAuthn credential revocation is terminal';
  END IF;

  IF NEW."revoked_at" IS NOT NULL AND OLD."revoked_at" IS NULL
     AND NEW."revoked_at" < OLD."created_at" THEN
    RAISE EXCEPTION 'WebAuthn credential cannot be revoked before creation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_webauthn_credentials_update_guard"
BEFORE UPDATE ON "platform_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_webauthn_credential_update"();

CREATE FUNCTION "validate_platform_webauthn_challenge_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  session_user_id UUID;
  session_staff_id UUID;
  session_domain "session_principal_domain";
  session_revoked_at TIMESTAMPTZ(3);
  session_idle_expiry TIMESTAMPTZ(3);
  session_absolute_expiry TIMESTAMPTZ(3);
  staff_state "platform_staff_status";
  user_state "user_status";
BEGIN
  SELECT session."user_id",
         session."platform_staff_identity_id",
         session."principal_domain",
         session."revoked_at",
         session."idle_expires_at",
         session."absolute_expires_at"
    INTO session_user_id, session_staff_id, session_domain, session_revoked_at,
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

  IF session_user_id IS NULL
     OR session_domain IS DISTINCT FROM 'PLATFORM'
     OR session_staff_id IS DISTINCT FROM NEW."staff_identity_id"
     OR session_revoked_at IS NOT NULL
     OR session_idle_expiry <= clock_timestamp()
     OR session_absolute_expiry <= clock_timestamp()
     OR staff_state IS DISTINCT FROM 'ACTIVE'
     OR user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'A WebAuthn challenge requires the matching active platform staff session';
  END IF;

  IF NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'A WebAuthn challenge must expire within five minutes';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_webauthn_challenges_insert_guard"
BEFORE INSERT ON "platform_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_webauthn_challenge_insert"();

CREATE FUNCTION "protect_platform_webauthn_challenge_update"()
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
    NEW."challenge_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."principal_domain",
    OLD."ceremony",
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
     OR NEW."consumed_at" < OLD."created_at"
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

CREATE TRIGGER "platform_webauthn_challenges_update_guard"
BEFORE UPDATE ON "platform_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_webauthn_challenge_update"();
),
  CONSTRAINT "platform_webauthn_credentials_public_key_size_check"
    CHECK (octet_length("public_key") BETWEEN 1 AND 4096),
  CONSTRAINT "platform_webauthn_credentials_sign_count_check"
    CHECK ("sign_count" >= 0),
  CONSTRAINT "platform_webauthn_credentials_device_type_check"
    CHECK ("credential_device_type" IN ('singleDevice', 'multiDevice')),
  CONSTRAINT "platform_webauthn_credentials_transports_check"
    CHECK ("transports" <@ ARRAY['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card']::TEXT[]),
  CONSTRAINT "platform_webauthn_credentials_last_used_check"
    CHECK ("last_used_at" IS NULL OR "last_used_at" >= "created_at"),
  CONSTRAINT "platform_webauthn_credentials_revoked_check"
    CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at"),
  CONSTRAINT "platform_webauthn_credentials_staff_fkey"
    FOREIGN KEY ("staff_identity_id") REFERENCES "platform_staff_identities" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_webauthn_credentials_credential_id_key"
  ON "platform_webauthn_credentials" ("credential_id");
CREATE INDEX "platform_webauthn_credentials_staff_revoked_idx"
  ON "platform_webauthn_credentials" ("staff_identity_id", "revoked_at");

CREATE TABLE "platform_webauthn_challenges" (
  "id" UUID NOT NULL,
  "staff_identity_id" UUID NOT NULL,
  "browser_session_id" UUID NOT NULL,
  "principal_domain" "session_principal_domain" NOT NULL DEFAULT 'PLATFORM',
  "ceremony" "platform_webauthn_ceremony" NOT NULL,
  "challenge_digest" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_webauthn_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_webauthn_challenges_domain_check"
    CHECK ("principal_domain" = 'PLATFORM'),
  CONSTRAINT "platform_webauthn_challenges_digest_check"
    CHECK ("challenge_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "platform_webauthn_challenges_expiry_check"
    CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + INTERVAL '5 minutes'),
  CONSTRAINT "platform_webauthn_challenges_consumed_check"
    CHECK ("consumed_at" IS NULL OR ("consumed_at" >= "created_at" AND "consumed_at" <= "expires_at")),
  CONSTRAINT "platform_webauthn_challenges_staff_fkey"
    FOREIGN KEY ("staff_identity_id") REFERENCES "platform_staff_identities" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_webauthn_challenges_session_context_fkey"
    FOREIGN KEY ("browser_session_id") REFERENCES "browser_sessions" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "platform_webauthn_challenges_digest_key"
  ON "platform_webauthn_challenges" ("challenge_digest");
CREATE INDEX "platform_webauthn_challenges_staff_expiry_idx"
  ON "platform_webauthn_challenges" ("staff_identity_id", "expires_at");
CREATE INDEX "platform_webauthn_challenges_session_expiry_idx"
  ON "platform_webauthn_challenges" ("browser_session_id", "expires_at");

CREATE FUNCTION "validate_platform_webauthn_credential_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  staff_state "platform_staff_status";
  user_state "user_status";
BEGIN
  SELECT staff."status", account."status"
    INTO staff_state, user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."staff_identity_id"
   FOR UPDATE OF staff, account;

  IF staff_state IS DISTINCT FROM 'ACTIVE' OR user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'A WebAuthn credential requires an active platform staff identity and user';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_webauthn_credentials_insert_guard"
BEFORE INSERT ON "platform_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_webauthn_credential_insert"();

CREATE FUNCTION "protect_platform_webauthn_credential_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."staff_identity_id",
    NEW."credential_id",
    NEW."public_key",
    NEW."aaguid",
    NEW."credential_device_type",
    NEW."transports",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."credential_id",
    OLD."public_key",
    OLD."aaguid",
    OLD."credential_device_type",
    OLD."transports",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'WebAuthn credential identity and public-key claims are immutable';
  END IF;

  IF NEW."sign_count" < OLD."sign_count" THEN
    RAISE EXCEPTION 'WebAuthn signature counter cannot decrease';
  END IF;

  IF OLD."last_used_at" IS NOT NULL
     AND (NEW."last_used_at" IS NULL OR NEW."last_used_at" < OLD."last_used_at") THEN
    RAISE EXCEPTION 'WebAuthn credential last-used timestamp must be monotonic';
  END IF;

  IF NEW."last_used_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."revoked_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'WebAuthn credential timestamps cannot be in the future';
  END IF;

  IF OLD."revoked_at" IS NOT NULL
     AND ROW(NEW."sign_count", NEW."backed_up", NEW."last_used_at")
       IS DISTINCT FROM ROW(OLD."sign_count", OLD."backed_up", OLD."last_used_at") THEN
    RAISE EXCEPTION 'A revoked WebAuthn credential cannot be used or modified';
  END IF;

  IF OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
    RAISE EXCEPTION 'WebAuthn credential revocation is terminal';
  END IF;

  IF NEW."revoked_at" IS NOT NULL AND OLD."revoked_at" IS NULL
     AND NEW."revoked_at" < OLD."created_at" THEN
    RAISE EXCEPTION 'WebAuthn credential cannot be revoked before creation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_webauthn_credentials_update_guard"
BEFORE UPDATE ON "platform_webauthn_credentials"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_webauthn_credential_update"();

CREATE FUNCTION "validate_platform_webauthn_challenge_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  session_user_id UUID;
  session_staff_id UUID;
  session_domain "session_principal_domain";
  session_revoked_at TIMESTAMPTZ(3);
  session_idle_expiry TIMESTAMPTZ(3);
  session_absolute_expiry TIMESTAMPTZ(3);
  staff_state "platform_staff_status";
  user_state "user_status";
BEGIN
  SELECT session."user_id",
         session."platform_staff_identity_id",
         session."principal_domain",
         session."revoked_at",
         session."idle_expires_at",
         session."absolute_expires_at"
    INTO session_user_id, session_staff_id, session_domain, session_revoked_at,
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

  IF session_user_id IS NULL
     OR session_domain IS DISTINCT FROM 'PLATFORM'
     OR session_staff_id IS DISTINCT FROM NEW."staff_identity_id"
     OR session_revoked_at IS NOT NULL
     OR session_idle_expiry <= clock_timestamp()
     OR session_absolute_expiry <= clock_timestamp()
     OR staff_state IS DISTINCT FROM 'ACTIVE'
     OR user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'A WebAuthn challenge requires the matching active platform staff session';
  END IF;

  IF NEW."expires_at" <= clock_timestamp()
     OR NEW."expires_at" > clock_timestamp() + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'A WebAuthn challenge must expire within five minutes';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "platform_webauthn_challenges_insert_guard"
BEFORE INSERT ON "platform_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "validate_platform_webauthn_challenge_insert"();

CREATE FUNCTION "protect_platform_webauthn_challenge_update"()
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
    NEW."challenge_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."staff_identity_id",
    OLD."browser_session_id",
    OLD."principal_domain",
    OLD."ceremony",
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
     OR NEW."consumed_at" < OLD."created_at"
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

CREATE TRIGGER "platform_webauthn_challenges_update_guard"
BEFORE UPDATE ON "platform_webauthn_challenges"
FOR EACH ROW
EXECUTE FUNCTION "protect_platform_webauthn_challenge_update"();
