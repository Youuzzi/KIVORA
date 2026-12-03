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
      AND translate(
        "credential_id",
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-',
        ''
      ) = ''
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
    CHECK (
      char_length("challenge_digest") = 64
      AND translate("challenge_digest", '0123456789abcdef', '') = ''
    ),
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
        AND char_length("action_digest") = 64
        AND translate("action_digest", '0123456789abcdef', '') = ''
