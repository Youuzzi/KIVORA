CREATE TABLE "organization_invitations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "inviter_user_id" UUID NOT NULL,
    "normalized_recipient_email" VARCHAR(320) NOT NULL,
    "invited_role" "membership_role" NOT NULL,
    "token_digest" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "organization_invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "organization_invitations_recipient_email_check"
      CHECK ("normalized_recipient_email" = lower(btrim("normalized_recipient_email")) AND position(' ' in "normalized_recipient_email") = 0),
    CONSTRAINT "organization_invitations_non_owner_role_check"
      CHECK ("invited_role" <> 'OWNER'),
    CONSTRAINT "organization_invitations_token_digest_check"
      CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "organization_invitations_expiry_check"
      CHECK ("expires_at" > "created_at"),
    CONSTRAINT "organization_invitations_terminal_state_check"
      CHECK (NOT ("accepted_at" IS NOT NULL AND "revoked_at" IS NOT NULL)),
    CONSTRAINT "organization_invitations_accepted_at_check"
      CHECK ("accepted_at" IS NULL OR ("accepted_at" >= "created_at" AND "accepted_at" <= "expires_at")),
    CONSTRAINT "organization_invitations_revoked_at_check"
      CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at"),
    CONSTRAINT "organization_invitations_inviter_membership_fkey"
      FOREIGN KEY ("organization_id", "inviter_user_id")
      REFERENCES "organization_memberships"("organization_id", "user_id")
      ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "organization_invitations_token_digest_key"
  ON "organization_invitations"("token_digest");
CREATE UNIQUE INDEX "organization_invitations_pending_org_recipient_key"
  ON "organization_invitations"("organization_id", "normalized_recipient_email")
  WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;
CREATE UNIQUE INDEX "organization_invitations_organization_id_key"
  ON "organization_invitations"("organization_id", "id");
CREATE INDEX "organization_invitations_org_expiry_idx"
  ON "organization_invitations"("organization_id", "expires_at");

CREATE FUNCTION "protect_organization_invitation_lifecycle"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NOT EXISTS (
    SELECT 1
      FROM "organization_memberships" membership
      JOIN "organizations" tenant ON tenant."id" = membership."organization_id"
     WHERE membership."organization_id" = NEW."organization_id"
       AND membership."user_id" = NEW."inviter_user_id"
       AND membership."status" = 'ACTIVE'
       AND tenant."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Invitation creator must be an active member of an active organization'
      USING ERRCODE = '23514',
            CONSTRAINT = 'organization_invitations_active_inviter_required';
  END IF;

  IF TG_OP = 'UPDATE' AND ROW(
    NEW."organization_id",
    NEW."inviter_user_id",
    NEW."normalized_recipient_email",
    NEW."invited_role",
    NEW."token_digest",
    NEW."expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."organization_id",
    OLD."inviter_user_id",
    OLD."normalized_recipient_email",
    OLD."invited_role",
    OLD."token_digest",
    OLD."expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Invitation identity, recipient, role, token digest, and expiry are immutable'
      USING ERRCODE = '23514',
            CONSTRAINT = 'organization_invitations_immutable_claims';
  END IF;

  IF OLD."accepted_at" IS NOT NULL AND NEW."accepted_at" IS DISTINCT FROM OLD."accepted_at" THEN
    RAISE EXCEPTION 'Accepted invitation state is terminal'
      USING ERRCODE = '23514',
            CONSTRAINT = 'organization_invitations_accepted_terminal';
  END IF;

  IF OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
    RAISE EXCEPTION 'Revoked invitation state is terminal'
      USING ERRCODE = '23514',
            CONSTRAINT = 'organization_invitations_revoked_terminal';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "organization_invitations_lifecycle_guard"
BEFORE INSERT OR UPDATE ON "organization_invitations"
FOR EACH ROW
EXECUTE FUNCTION "protect_organization_invitation_lifecycle"();

CREATE FUNCTION "assert_accepted_invitation_has_verified_membership"(target_invitation_id UUID)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  invitation "organization_invitations"%ROWTYPE;
BEGIN
  SELECT *
    INTO invitation
    FROM "organization_invitations"
   WHERE "id" = target_invitation_id;

  IF NOT FOUND OR invitation."accepted_at" IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM "organization_memberships" membership
      JOIN "users" account ON account."id" = membership."user_id"
      JOIN "organizations" tenant ON tenant."id" = membership."organization_id"
     WHERE membership."organization_id" = invitation."organization_id"
       AND membership."role" = invitation."invited_role"
       AND membership."status" = 'ACTIVE'
       AND account."normalized_email" = invitation."normalized_recipient_email"
       AND account."email_verified_at" IS NOT NULL
       AND account."status" = 'ACTIVE'
       AND tenant."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Accepted invitation % must match an active membership for a verified recipient in an active organization', target_invitation_id
      USING ERRCODE = '23514',
            CONSTRAINT = 'organization_invitations_acceptance_membership_required';
  END IF;
END;
$$;

CREATE FUNCTION "check_accepted_invitation_membership"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RETURN NULL;
  END IF;

  PERFORM "assert_accepted_invitation_has_verified_membership"(NEW."id");
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "organization_invitations_acceptance_membership_guard"
AFTER INSERT OR UPDATE ON "organization_invitations"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_accepted_invitation_membership"();
