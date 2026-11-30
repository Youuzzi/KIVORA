CREATE TYPE "platform_staff_status" AS ENUM ('INVITED', 'ACTIVE', 'SUSPENDED', 'DISABLED');
CREATE TYPE "session_principal_domain" AS ENUM ('CUSTOMER', 'PLATFORM');
CREATE TYPE "session_assurance_level" AS ENUM ('PASSWORD', 'MFA_WEBAUTHN');
CREATE TYPE "session_revocation_reason" AS ENUM ('LOGOUT', 'ROTATED', 'SECURITY', 'ADMINISTRATIVE', 'CREDENTIAL_RESET');

CREATE TABLE "platform_staff_identities" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "platform_staff_status" NOT NULL DEFAULT 'INVITED',
    "activated_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "platform_staff_identities_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_staff_identities_activation_state_check"
      CHECK (("status" = 'INVITED') = ("activated_at" IS NULL)),
    CONSTRAINT "platform_staff_identities_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "platform_staff_identities_user_id_key"
  ON "platform_staff_identities"("user_id");
CREATE UNIQUE INDEX "platform_staff_identities_id_user_key"
  ON "platform_staff_identities"("id", "user_id");

CREATE TABLE "browser_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "principal_domain" "session_principal_domain" NOT NULL,
    "organization_id" UUID,
    "platform_staff_identity_id" UUID,
    "token_digest" CHAR(64) NOT NULL,
    "idle_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),
    "revocation_reason" "session_revocation_reason",
    "rotated_from_session_id" UUID,
    "assurance_level" "session_assurance_level" NOT NULL,
    "assurance_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "browser_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "browser_sessions_token_digest_check"
      CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "browser_sessions_domain_context_check"
      CHECK (
        ("principal_domain" = 'CUSTOMER' AND "organization_id" IS NOT NULL AND "platform_staff_identity_id" IS NULL)
        OR
        ("principal_domain" = 'PLATFORM' AND "organization_id" IS NULL AND "platform_staff_identity_id" IS NOT NULL)
      ),
    CONSTRAINT "browser_sessions_platform_assurance_check"
      CHECK (
        ("principal_domain" = 'CUSTOMER')
        OR
        ("principal_domain" = 'PLATFORM' AND "assurance_level" = 'MFA_WEBAUTHN' AND "assurance_at" IS NOT NULL)
      ),
    CONSTRAINT "browser_sessions_assurance_timestamp_check"
      CHECK (
        ("assurance_level" = 'PASSWORD' AND "assurance_at" IS NULL)
        OR
        ("assurance_level" = 'MFA_WEBAUTHN' AND "assurance_at" IS NOT NULL)
      ),
    CONSTRAINT "browser_sessions_expiry_check"
      CHECK ("idle_expires_at" > "created_at" AND "absolute_expires_at" > "created_at" AND "idle_expires_at" <= "absolute_expires_at"),
    CONSTRAINT "browser_sessions_last_seen_check"
      CHECK ("last_seen_at" >= "created_at" AND "last_seen_at" < "idle_expires_at"),
    CONSTRAINT "browser_sessions_assurance_time_check"
      CHECK ("assurance_at" IS NULL OR "assurance_at" <= "created_at"),
    CONSTRAINT "browser_sessions_revocation_pair_check"
      CHECK (("revoked_at" IS NULL) = ("revocation_reason" IS NULL)),
    CONSTRAINT "browser_sessions_revoked_after_creation_check"
      CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at"),
    CONSTRAINT "browser_sessions_rotation_not_self_check"
      CHECK ("rotated_from_session_id" IS NULL OR "rotated_from_session_id" <> "id"),
    CONSTRAINT "browser_sessions_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "browser_sessions_customer_membership_fkey"
      FOREIGN KEY ("organization_id", "user_id")
      REFERENCES "organization_memberships"("organization_id", "user_id")
      ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "browser_sessions_platform_staff_identity_fkey"
      FOREIGN KEY ("platform_staff_identity_id", "user_id")
      REFERENCES "platform_staff_identities"("id", "user_id")
      ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "browser_sessions_rotated_from_fkey"
      FOREIGN KEY ("rotated_from_session_id") REFERENCES "browser_sessions"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "browser_sessions_token_digest_key"
  ON "browser_sessions"("token_digest");
CREATE UNIQUE INDEX "browser_sessions_rotated_from_key"
  ON "browser_sessions"("rotated_from_session_id");
CREATE INDEX "browser_sessions_user_domain_revoked_idx"
  ON "browser_sessions"("user_id", "principal_domain", "revoked_at");
CREATE INDEX "browser_sessions_org_idle_expiry_idx"
  ON "browser_sessions"("organization_id", "idle_expires_at");
CREATE INDEX "browser_sessions_domain_absolute_expiry_idx"
  ON "browser_sessions"("principal_domain", "absolute_expires_at");

CREATE FUNCTION "validate_browser_session_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  account_state "user_status";
  tenant_state "organization_status";
  membership_state "membership_status";
  staff_state "platform_staff_status";
  predecessor "browser_sessions"%ROWTYPE;
BEGIN
  SELECT "status" INTO account_state FROM "users" WHERE "id" = NEW."user_id";
  IF NOT FOUND OR account_state <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Browser session requires an active global User'
      USING ERRCODE = '23514',
            CONSTRAINT = 'browser_sessions_active_user_required';
  END IF;

  IF NEW."principal_domain" = 'CUSTOMER' THEN
    SELECT tenant."status", membership."status"
      INTO tenant_state, membership_state
      FROM "organizations" tenant
      JOIN "organization_memberships" membership
        ON membership."organization_id" = tenant."id"
     WHERE tenant."id" = NEW."organization_id"
       AND membership."user_id" = NEW."user_id";

    IF NOT FOUND OR tenant_state <> 'ACTIVE' OR membership_state <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Customer session requires an active membership in an active organization'
        USING ERRCODE = '23514',
              CONSTRAINT = 'browser_sessions_active_customer_membership_required';
    END IF;
  ELSE
    SELECT "status"
      INTO staff_state
      FROM "platform_staff_identities"
     WHERE "id" = NEW."platform_staff_identity_id"
       AND "user_id" = NEW."user_id";

    IF NOT FOUND OR staff_state <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Platform session requires an active PlatformStaffIdentity'
        USING ERRCODE = '23514',
              CONSTRAINT = 'browser_sessions_active_platform_staff_required';
    END IF;
  END IF;

  IF NEW."rotated_from_session_id" IS NOT NULL THEN
    SELECT *
      INTO predecessor
      FROM "browser_sessions"
     WHERE "id" = NEW."rotated_from_session_id"
     FOR UPDATE;

    IF NOT FOUND
       OR predecessor."revoked_at" IS NULL
       OR predecessor."revocation_reason" <> 'ROTATED'
       OR predecessor."idle_expires_at" <= NEW."created_at"
       OR predecessor."absolute_expires_at" <= NEW."created_at"
       OR predecessor."user_id" <> NEW."user_id"
       OR predecessor."principal_domain" <> NEW."principal_domain"
       OR predecessor."organization_id" IS DISTINCT FROM NEW."organization_id"
       OR predecessor."platform_staff_identity_id" IS DISTINCT FROM NEW."platform_staff_identity_id"
       OR predecessor."assurance_level" <> NEW."assurance_level"
       OR predecessor."assurance_at" IS DISTINCT FROM NEW."assurance_at" THEN
      RAISE EXCEPTION 'Rotated session successor must match a live, revoked predecessor in the same principal domain'
        USING ERRCODE = '23514',
              CONSTRAINT = 'browser_sessions_rotation_predecessor_invalid';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "browser_sessions_insert_guard"
BEFORE INSERT ON "browser_sessions"
FOR EACH ROW
EXECUTE FUNCTION "validate_browser_session_insert"();

CREATE FUNCTION "protect_browser_session_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."user_id",
    NEW."principal_domain",
    NEW."organization_id",
    NEW."platform_staff_identity_id",
    NEW."token_digest",
    NEW."absolute_expires_at",
    NEW."rotated_from_session_id",
    NEW."assurance_level",
    NEW."assurance_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."user_id",
    OLD."principal_domain",
    OLD."organization_id",
    OLD."platform_staff_identity_id",
    OLD."token_digest",
    OLD."absolute_expires_at",
    OLD."rotated_from_session_id",
    OLD."assurance_level",
    OLD."assurance_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Browser session identity, domain, tenant, token digest, assurance, and absolute expiry are immutable'
      USING ERRCODE = '23514',
            CONSTRAINT = 'browser_sessions_immutable_context';
  END IF;

  IF NEW."idle_expires_at" < OLD."idle_expires_at"
     OR NEW."idle_expires_at" > NEW."absolute_expires_at" THEN
    RAISE EXCEPTION 'Browser session idle expiry may only advance within its absolute expiry'
      USING ERRCODE = '23514',
            CONSTRAINT = 'browser_sessions_idle_expiry_monotonic';
  END IF;

  IF NEW."last_seen_at" < OLD."last_seen_at" THEN
    RAISE EXCEPTION 'Browser session last_seen_at must be monotonic'
      USING ERRCODE = '23514',
            CONSTRAINT = 'browser_sessions_last_seen_monotonic';
  END IF;

  IF OLD."revoked_at" IS NOT NULL
     AND (NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at"
       OR NEW."revocation_reason" IS DISTINCT FROM OLD."revocation_reason") THEN
    RAISE EXCEPTION 'Browser session revocation is terminal'
      USING ERRCODE = '23514',
            CONSTRAINT = 'browser_sessions_revocation_terminal';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "browser_sessions_update_guard"
BEFORE UPDATE ON "browser_sessions"
FOR EACH ROW
EXECUTE FUNCTION "protect_browser_session_update"();

CREATE FUNCTION "assert_browser_session_rotation_integrity"(target_session_id UUID)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  session_row "browser_sessions"%ROWTYPE;
BEGIN
  SELECT *
    INTO session_row
    FROM "browser_sessions"
   WHERE "id" = target_session_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF session_row."revocation_reason" = 'ROTATED'
     AND NOT EXISTS (
       SELECT 1
         FROM "browser_sessions" successor
        WHERE successor."rotated_from_session_id" = session_row."id"
          AND successor."user_id" = session_row."user_id"
          AND successor."principal_domain" = session_row."principal_domain"
          AND successor."organization_id" IS NOT DISTINCT FROM session_row."organization_id"
          AND successor."platform_staff_identity_id" IS NOT DISTINCT FROM session_row."platform_staff_identity_id"
     ) THEN
    RAISE EXCEPTION 'A rotated browser session must have exactly one matching successor'
      USING ERRCODE = '23514',
            CONSTRAINT = 'browser_sessions_rotation_successor_required';
  END IF;
END;
$$;

CREATE FUNCTION "check_browser_session_rotation_integrity"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM "assert_browser_session_rotation_integrity"(NEW."id");
  IF NEW."rotated_from_session_id" IS NOT NULL THEN
    PERFORM "assert_browser_session_rotation_integrity"(NEW."rotated_from_session_id");
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "browser_sessions_rotation_guard"
AFTER INSERT OR UPDATE ON "browser_sessions"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_browser_session_rotation_integrity"();
