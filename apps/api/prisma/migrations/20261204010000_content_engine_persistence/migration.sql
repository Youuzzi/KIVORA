CREATE TYPE "content_type_status" AS ENUM ('ACTIVE', 'ARCHIVED');
CREATE TYPE "content_entry_status" AS ENUM (
  'DRAFT',
  'IN_REVIEW',
  'CHANGES_REQUESTED',
  'PUBLISHED',
  'ARCHIVED'
);

CREATE TABLE "content_types" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "key" VARCHAR(63) NOT NULL,
  "display_name" VARCHAR(120) NOT NULL,
  "description" VARCHAR(500),
  "schema_version" INTEGER NOT NULL DEFAULT 1,
  "field_schema" JSONB NOT NULL,
  "status" "content_type_status" NOT NULL DEFAULT 'ACTIVE',
  "created_by_membership_id" UUID NOT NULL,
  "updated_by_membership_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_types_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_types_organization_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "content_types_organization_key_key" UNIQUE ("organization_id", "key"),
  CONSTRAINT "content_types_key_format_check" CHECK ("key" ~ '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$'),
  CONSTRAINT "content_types_schema_version_check" CHECK ("schema_version" >= 1),
  CONSTRAINT "content_types_field_schema_object_check" CHECK (jsonb_typeof("field_schema") = 'object')
);

CREATE INDEX "content_types_org_status_updated_idx"
  ON "content_types" ("organization_id", "status", "updated_at" DESC);

ALTER TABLE "content_types"
  ADD CONSTRAINT "content_types_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "content_types_created_by_membership_fkey"
  FOREIGN KEY ("organization_id", "created_by_membership_id")
  REFERENCES "organization_memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "content_types_updated_by_membership_fkey"
  FOREIGN KEY ("organization_id", "updated_by_membership_id")
  REFERENCES "organization_memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "content_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "content_type_id" UUID NOT NULL,
  "slug" VARCHAR(128) NOT NULL,
  "status" "content_entry_status" NOT NULL DEFAULT 'DRAFT',
  "current_revision_number" INTEGER NOT NULL DEFAULT 0,
  "lock_version" INTEGER NOT NULL DEFAULT 0,
  "published_revision_id" UUID,
  "published_at" TIMESTAMPTZ(3),
  "published_by_membership_id" UUID,
  "created_by_membership_id" UUID NOT NULL,
  "updated_by_membership_id" UUID NOT NULL,
  "archived_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_entries_organization_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "content_entries_org_type_slug_key" UNIQUE ("organization_id", "content_type_id", "slug"),
  CONSTRAINT "content_entries_slug_format_check" CHECK ("slug" ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  CONSTRAINT "content_entries_revision_number_check" CHECK ("current_revision_number" >= 0),
  CONSTRAINT "content_entries_lock_version_check" CHECK ("lock_version" >= 0),
  CONSTRAINT "content_entries_publication_state_check" CHECK (
    (
      "published_revision_id" IS NULL
      AND "published_at" IS NULL
      AND "published_by_membership_id" IS NULL
    )
    OR (
      "published_revision_id" IS NOT NULL
      AND "published_at" IS NOT NULL
      AND "published_by_membership_id" IS NOT NULL
    )
  ),
  CONSTRAINT "content_entries_published_status_check" CHECK (
    "status" <> 'PUBLISHED' OR "published_revision_id" IS NOT NULL
  ),
  CONSTRAINT "content_entries_archived_state_check" CHECK (
    ("status" = 'ARCHIVED' AND "archived_at" IS NOT NULL AND "published_revision_id" IS NULL)
    OR ("status" <> 'ARCHIVED' AND "archived_at" IS NULL)
  )
);

CREATE INDEX "content_entries_org_status_updated_idx"
  ON "content_entries" ("organization_id", "status", "updated_at" DESC);
CREATE INDEX "content_entries_org_type_updated_idx"
  ON "content_entries" ("organization_id", "content_type_id", "updated_at" DESC);

ALTER TABLE "content_entries"
  ADD CONSTRAINT "content_entries_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "content_entries_content_type_fkey"
  FOREIGN KEY ("organization_id", "content_type_id")
  REFERENCES "content_types"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "content_entries_created_by_membership_fkey"
  FOREIGN KEY ("organization_id", "created_by_membership_id")
  REFERENCES "organization_memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "content_entries_updated_by_membership_fkey"
  FOREIGN KEY ("organization_id", "updated_by_membership_id")
  REFERENCES "organization_memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "content_entries_published_by_membership_fkey"
  FOREIGN KEY ("organization_id", "published_by_membership_id")
  REFERENCES "organization_memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "content_revisions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "entry_id" UUID NOT NULL,
  "revision_number" INTEGER NOT NULL,
  "schema_version" INTEGER NOT NULL,
  "content" JSONB NOT NULL,
  "created_by_membership_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_revisions_organization_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "content_revisions_org_entry_id_key" UNIQUE ("organization_id", "entry_id", "id"),
  CONSTRAINT "content_revisions_org_entry_revision_key" UNIQUE ("organization_id", "entry_id", "revision_number"),
  CONSTRAINT "content_revisions_revision_number_check" CHECK ("revision_number" >= 1),
  CONSTRAINT "content_revisions_schema_version_check" CHECK ("schema_version" >= 1),
  CONSTRAINT "content_revisions_content_object_check" CHECK (jsonb_typeof("content") = 'object')
);

CREATE INDEX "content_revisions_org_entry_created_idx"
  ON "content_revisions" ("organization_id", "entry_id", "created_at" DESC);

ALTER TABLE "content_revisions"
  ADD CONSTRAINT "content_revisions_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "content_revisions_entry_fkey"
  FOREIGN KEY ("organization_id", "entry_id")
  REFERENCES "content_entries"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "content_revisions_created_by_membership_fkey"
  FOREIGN KEY ("organization_id", "created_by_membership_id")
  REFERENCES "organization_memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "content_entries"
  ADD CONSTRAINT "content_entries_published_revision_fkey"
  FOREIGN KEY ("organization_id", "id", "published_revision_id")
  REFERENCES "content_revisions"("organization_id", "entry_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "validate_content_type_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "organizations" AS organization
    WHERE organization."id" = NEW."organization_id"
      AND organization."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Content types require an active organization';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "organization_memberships" AS membership
    WHERE membership."organization_id" = NEW."organization_id"
      AND membership."id" = NEW."created_by_membership_id"
      AND membership."status" = 'ACTIVE'
  ) OR NOT EXISTS (
    SELECT 1
    FROM "organization_memberships" AS membership
    WHERE membership."organization_id" = NEW."organization_id"
      AND membership."id" = NEW."updated_by_membership_id"
      AND membership."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Content types require active tenant memberships';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "content_types_validate_insert"
BEFORE INSERT ON "content_types"
FOR EACH ROW EXECUTE FUNCTION "validate_content_type_insert"();

CREATE FUNCTION "protect_content_type_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
    OR NEW."key" IS DISTINCT FROM OLD."key"
    OR NEW."created_by_membership_id" IS DISTINCT FROM OLD."created_by_membership_id"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'Content type identity is immutable';
  END IF;

  IF OLD."status" = 'ARCHIVED' AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'Archived content types cannot be reactivated';
  END IF;

  IF NEW."field_schema" IS DISTINCT FROM OLD."field_schema" THEN
    IF NEW."schema_version" <> OLD."schema_version" + 1 THEN
      RAISE EXCEPTION 'Content type schema changes require exactly one schema version increment';
    END IF;
  ELSIF NEW."schema_version" <> OLD."schema_version" THEN
    RAISE EXCEPTION 'Content type schema version cannot change without a schema change';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "organization_memberships" AS membership
    WHERE membership."organization_id" = NEW."organization_id"
      AND membership."id" = NEW."updated_by_membership_id"
      AND membership."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Content type updates require an active tenant membership';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "content_types_protect_update"
BEFORE UPDATE ON "content_types"
FOR EACH ROW EXECUTE FUNCTION "protect_content_type_update"();

CREATE FUNCTION "validate_content_entry_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."status" <> 'DRAFT'
    OR NEW."current_revision_number" <> 0
    OR NEW."lock_version" <> 0
    OR NEW."published_revision_id" IS NOT NULL
    OR NEW."published_at" IS NOT NULL
    OR NEW."published_by_membership_id" IS NOT NULL
    OR NEW."archived_at" IS NOT NULL THEN
    RAISE EXCEPTION 'New content entries must start as unpublished draft records';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "organizations" AS organization
    WHERE organization."id" = NEW."organization_id"
      AND organization."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Content entries require an active organization';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "content_types" AS content_type
    WHERE content_type."organization_id" = NEW."organization_id"
      AND content_type."id" = NEW."content_type_id"
      AND content_type."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Content entries require an active content type in the same tenant';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "organization_memberships" AS membership
    WHERE membership."organization_id" = NEW."organization_id"
      AND membership."id" = NEW."created_by_membership_id"
      AND membership."status" = 'ACTIVE'
  ) OR NOT EXISTS (
    SELECT 1
    FROM "organization_memberships" AS membership
    WHERE membership."organization_id" = NEW."organization_id"
      AND membership."id" = NEW."updated_by_membership_id"
      AND membership."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Content entries require active tenant memberships';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "content_entries_validate_insert"
BEFORE INSERT ON "content_entries"
FOR EACH ROW EXECUTE FUNCTION "validate_content_entry_insert"();

CREATE FUNCTION "protect_content_entry_update"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  revision_exists BOOLEAN;
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
    OR NEW."content_type_id" IS DISTINCT FROM OLD."content_type_id"
    OR NEW."slug" IS DISTINCT FROM OLD."slug"
    OR NEW."created_by_membership_id" IS DISTINCT FROM OLD."created_by_membership_id"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'Content entry identity is immutable';
  END IF;

  IF OLD."status" = 'ARCHIVED' AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'Archived content entries cannot be reactivated';
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
    (OLD."status" = 'DRAFT' AND NEW."status" IN ('IN_REVIEW', 'PUBLISHED', 'ARCHIVED')) OR
    (OLD."status" = 'IN_REVIEW' AND NEW."status" IN ('DRAFT', 'CHANGES_REQUESTED', 'PUBLISHED')) OR
    (OLD."status" = 'CHANGES_REQUESTED' AND NEW."status" IN ('DRAFT', 'IN_REVIEW', 'PUBLISHED', 'ARCHIVED')) OR
    (OLD."status" = 'PUBLISHED' AND NEW."status" IN ('DRAFT', 'IN_REVIEW', 'ARCHIVED'))
  ) THEN
    RAISE EXCEPTION 'Invalid content entry lifecycle transition';
  END IF;

  IF NEW."current_revision_number" IS DISTINCT FROM OLD."current_revision_number" THEN
    IF NEW."current_revision_number" <> OLD."current_revision_number" + 1
      OR NEW."lock_version" <> OLD."lock_version" + 1 THEN
      RAISE EXCEPTION 'Content entry revision and lock versions must advance together';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM "content_revisions" AS revision
      WHERE revision."organization_id" = OLD."organization_id"
        AND revision."entry_id" = OLD."id"
        AND revision."revision_number" = NEW."current_revision_number"
    ) INTO revision_exists;

    IF NOT revision_exists THEN
      RAISE EXCEPTION 'Content entry revision pointer must reference an existing revision';
    END IF;
  ELSIF NEW."lock_version" <> OLD."lock_version" THEN
    RAISE EXCEPTION 'Content entry lock version can only advance with a new revision';
  END IF;

  IF NEW."status" = 'PUBLISHED' AND NEW."published_revision_id" IS NULL THEN
    RAISE EXCEPTION 'Published content entries require a published revision';
  END IF;

  IF NEW."status" = 'ARCHIVED' AND NEW."published_revision_id" IS NOT NULL THEN
    RAISE EXCEPTION 'Published content must be withdrawn before content can be archived';
  END IF;

  IF NEW."published_revision_id" IS DISTINCT FROM OLD."published_revision_id"
    AND NEW."published_revision_id" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM "content_revisions" AS revision
      WHERE revision."organization_id" = NEW."organization_id"
        AND revision."entry_id" = NEW."id"
        AND revision."id" = NEW."published_revision_id"
    ) THEN
    RAISE EXCEPTION 'Published revision must belong to the same content entry';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "organization_memberships" AS membership
    WHERE membership."organization_id" = NEW."organization_id"
      AND membership."id" = NEW."updated_by_membership_id"
      AND membership."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Content entry updates require an active tenant membership';
  END IF;

  IF NEW."published_by_membership_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "organization_memberships" AS membership
    WHERE membership."organization_id" = NEW."organization_id"
      AND membership."id" = NEW."published_by_membership_id"
      AND membership."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Publishing requires an active tenant membership';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "content_entries_protect_update"
BEFORE UPDATE ON "content_entries"
FOR EACH ROW EXECUTE FUNCTION "protect_content_entry_update"();

CREATE FUNCTION "validate_content_revision_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  current_revision INTEGER;
  active_schema_version INTEGER;
  entry_status "content_entry_status";
  content_type_status "content_type_status";
BEGIN
  SELECT
    entry."current_revision_number",
    entry."status",
    content_type."schema_version",
    content_type."status"
  INTO
    current_revision,
    entry_status,
    active_schema_version,
    content_type_status
  FROM "content_entries" AS entry
  JOIN "content_types" AS content_type
    ON content_type."organization_id" = entry."organization_id"
   AND content_type."id" = entry."content_type_id"
  WHERE entry."organization_id" = NEW."organization_id"
    AND entry."id" = NEW."entry_id"
  FOR UPDATE OF entry, content_type;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Content revision requires an existing entry in the same tenant';
  END IF;

  IF entry_status = 'ARCHIVED' OR content_type_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Archived content entries or content types cannot receive revisions';
  END IF;

  IF NEW."revision_number" <> current_revision + 1 THEN
    RAISE EXCEPTION 'Content revisions must be sequential and cannot skip or overwrite a revision';
  END IF;

  IF NEW."schema_version" <> active_schema_version THEN
    RAISE EXCEPTION 'Content revision must use the current content type schema version';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "organization_memberships" AS membership
    WHERE membership."organization_id" = NEW."organization_id"
      AND membership."id" = NEW."created_by_membership_id"
      AND membership."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Content revisions require an active tenant membership';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "content_revisions_validate_insert"
BEFORE INSERT ON "content_revisions"
FOR EACH ROW EXECUTE FUNCTION "validate_content_revision_insert"();

CREATE FUNCTION "advance_content_entry_revision"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE "content_entries"
  SET
    "current_revision_number" = NEW."revision_number",
    "lock_version" = "lock_version" + 1,
    "updated_by_membership_id" = NEW."created_by_membership_id",
    "updated_at" = NEW."created_at"
  WHERE "organization_id" = NEW."organization_id"
    AND "id" = NEW."entry_id";

  RETURN NEW;
END;
$$;

CREATE TRIGGER "content_revisions_advance_entry"
AFTER INSERT ON "content_revisions"
FOR EACH ROW EXECUTE FUNCTION "advance_content_entry_revision"();

CREATE FUNCTION "reject_content_revision_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Content revisions are immutable and append-only';
END;
$$;

CREATE TRIGGER "content_revisions_reject_update"
BEFORE UPDATE ON "content_revisions"
FOR EACH ROW EXECUTE FUNCTION "reject_content_revision_mutation"();

CREATE TRIGGER "content_revisions_reject_delete"
BEFORE DELETE ON "content_revisions"
FOR EACH ROW EXECUTE FUNCTION "reject_content_revision_mutation"();

CREATE FUNCTION "ensure_content_entry_initial_revision"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  current_revision INTEGER;
BEGIN
  SELECT "current_revision_number"
  INTO current_revision
  FROM "content_entries"
  WHERE "organization_id" = NEW."organization_id"
    AND "id" = NEW."id";

  IF current_revision < 1 OR NOT EXISTS (
    SELECT 1
    FROM "content_revisions" AS revision
    WHERE revision."organization_id" = NEW."organization_id"
      AND revision."entry_id" = NEW."id"
      AND revision."revision_number" = current_revision
  ) THEN
    RAISE EXCEPTION 'Content entries must commit with an initial immutable revision';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "content_entries_require_initial_revision"
AFTER INSERT ON "content_entries"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "ensure_content_entry_initial_revision"();
