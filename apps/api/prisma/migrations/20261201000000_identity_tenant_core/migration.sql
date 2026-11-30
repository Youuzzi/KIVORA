CREATE TYPE "user_status" AS ENUM ('ACTIVE', 'SUSPENDED', 'DISABLED');
CREATE TYPE "organization_status" AS ENUM ('ACTIVE', 'SUSPENDED', 'ARCHIVED');
CREATE TYPE "membership_role" AS ENUM ('OWNER', 'ADMIN', 'EDITOR', 'AUTHOR');
CREATE TYPE "membership_status" AS ENUM ('ACTIVE', 'SUSPENDED', 'REMOVED');

CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "normalized_email" VARCHAR(320) NOT NULL,
    "password_hash" VARCHAR(255),
    "email_verified_at" TIMESTAMPTZ(3),
    "status" "user_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "users_normalized_email_canonical_check"
      CHECK ("normalized_email" = lower(btrim("normalized_email")) AND position(' ' in "normalized_email") = 0)
);
CREATE UNIQUE INDEX "users_normalized_email_key" ON "users"("normalized_email");

CREATE TABLE "organizations" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(63) NOT NULL,
    "display_name" VARCHAR(160) NOT NULL,
    "status" "organization_status" NOT NULL DEFAULT 'ACTIVE',
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "organizations_slug_format_check"
      CHECK ("slug" = lower("slug") AND "slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT "organizations_display_name_nonempty_check"
      CHECK (length(btrim("display_name")) > 0),
    CONSTRAINT "organizations_archive_state_check"
      CHECK (("status" = 'ARCHIVED') = ("archived_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

CREATE TABLE "organization_memberships" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "membership_role" NOT NULL,
    "status" "membership_status" NOT NULL DEFAULT 'ACTIVE',
    "activated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "organization_memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "organization_memberships_removed_state_check"
      CHECK (("status" = 'REMOVED') = ("removed_at" IS NOT NULL)),
    CONSTRAINT "organization_memberships_removed_after_activation_check"
      CHECK ("removed_at" IS NULL OR "removed_at" >= "activated_at"),
    CONSTRAINT "organization_memberships_organization_id_fkey"
      FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "organization_memberships_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "organization_memberships_organization_user_key"
  ON "organization_memberships"("organization_id", "user_id");
CREATE UNIQUE INDEX "organization_memberships_organization_id_key"
  ON "organization_memberships"("organization_id", "id");
CREATE INDEX "organization_memberships_user_status_idx"
  ON "organization_memberships"("user_id", "status");
CREATE INDEX "organization_memberships_org_status_role_idx"
  ON "organization_memberships"("organization_id", "status", "role");

CREATE FUNCTION "assert_active_organization_has_owner"(target_organization_id UUID)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  organization_state "organization_status";
BEGIN
  SELECT "status"
    INTO organization_state
    FROM "organizations"
   WHERE "id" = target_organization_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF organization_state = 'ACTIVE'
     AND NOT EXISTS (
       SELECT 1
         FROM "organization_memberships"
        WHERE "organization_id" = target_organization_id
          AND "role" = 'OWNER'
          AND "status" = 'ACTIVE'
     ) THEN
    RAISE EXCEPTION 'Active organization % must retain at least one active OWNER', target_organization_id
      USING ERRCODE = '23514',
            CONSTRAINT = 'organizations_active_owner_required';
  END IF;
END;
$$;

CREATE FUNCTION "check_organization_owner_invariant"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'organizations' THEN
    IF TG_OP = 'DELETE' THEN
      PERFORM "assert_active_organization_has_owner"(OLD."id");
    ELSE
      PERFORM "assert_active_organization_has_owner"(NEW."id");
    END IF;
  ELSE
    IF TG_OP = 'DELETE' THEN
      PERFORM "assert_active_organization_has_owner"(OLD."organization_id");
    ELSIF TG_OP = 'UPDATE' THEN
      PERFORM "assert_active_organization_has_owner"(OLD."organization_id");
      IF NEW."organization_id" IS DISTINCT FROM OLD."organization_id" THEN
        PERFORM "assert_active_organization_has_owner"(NEW."organization_id");
      END IF;
    ELSE
      PERFORM "assert_active_organization_has_owner"(NEW."organization_id");
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "organizations_active_owner_guard"
AFTER INSERT OR UPDATE OR DELETE ON "organizations"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_organization_owner_invariant"();

CREATE CONSTRAINT TRIGGER "organization_memberships_active_owner_guard"
AFTER INSERT OR UPDATE OR DELETE ON "organization_memberships"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_organization_owner_invariant"();
