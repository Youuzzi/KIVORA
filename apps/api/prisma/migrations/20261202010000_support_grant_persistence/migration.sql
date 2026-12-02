CREATE TYPE "support_grant_request_status" AS ENUM (
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED'
);

CREATE TYPE "support_grant_decision" AS ENUM (
  'APPROVED',
  'REJECTED'
);

CREATE TYPE "support_grant_scope" AS ENUM (
  'ORGANIZATION_METADATA_READ'
);

CREATE TABLE "support_grant_requests" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "requester_staff_identity_id" UUID NOT NULL,
  "case_reference" VARCHAR(100) NOT NULL,
  "reason" VARCHAR(500) NOT NULL,
  "scope" "support_grant_scope" NOT NULL,
  "requested_expires_at" TIMESTAMPTZ(3) NOT NULL,
  "status" "support_grant_request_status" NOT NULL DEFAULT 'PENDING',
  "cancelled_at" TIMESTAMPTZ(3),
  "cancelled_by_staff_identity_id" UUID,
  "cancellation_reason" VARCHAR(500),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_grant_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_grant_requests_id_org_key" UNIQUE ("id", "organization_id"),
  CONSTRAINT "support_grant_requests_case_reference_check"
    CHECK ("case_reference" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'),
  CONSTRAINT "support_grant_requests_reason_check"
    CHECK (length(btrim("reason")) BETWEEN 1 AND 500),
  CONSTRAINT "support_grant_requests_expiry_check"
    CHECK (
      "requested_expires_at" > "created_at"
      AND "requested_expires_at" <= "created_at" + INTERVAL '60 minutes'
    ),
  CONSTRAINT "support_grant_requests_cancellation_pair_check"
    CHECK (
      ("status" = 'CANCELLED'
        AND "cancelled_at" IS NOT NULL
        AND "cancelled_by_staff_identity_id" IS NOT NULL
        AND "cancellation_reason" IS NOT NULL
        AND length(btrim("cancellation_reason")) > 0)
      OR
      ("status" <> 'CANCELLED'
        AND "cancelled_at" IS NULL
        AND "cancelled_by_staff_identity_id" IS NULL
        AND "cancellation_reason" IS NULL)
    ),
  CONSTRAINT "support_grant_requests_organization_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_grant_requests_requester_fkey"
    FOREIGN KEY ("requester_staff_identity_id") REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_grant_requests_canceller_fkey"
    FOREIGN KEY ("cancelled_by_staff_identity_id") REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "support_grant_requests_org_status_expiry_idx"
  ON "support_grant_requests" ("organization_id", "status", "requested_expires_at");
CREATE INDEX "support_grant_requests_requester_status_idx"
  ON "support_grant_requests" ("requester_staff_identity_id", "status", "created_at");

CREATE TABLE "support_grant_approvals" (
  "id" UUID NOT NULL,
  "request_id" UUID NOT NULL,
  "approver_staff_identity_id" UUID NOT NULL,
  "decision" "support_grant_decision" NOT NULL,
  "decision_reason" VARCHAR(500) NOT NULL,
  "decided_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_grant_approvals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_grant_approvals_request_id_key" UNIQUE ("request_id"),
  CONSTRAINT "support_grant_approvals_id_request_key" UNIQUE ("id", "request_id"),
  CONSTRAINT "support_grant_approvals_reason_check"
    CHECK (length(btrim("decision_reason")) BETWEEN 1 AND 500),
  CONSTRAINT "support_grant_approvals_request_fkey"
    FOREIGN KEY ("request_id") REFERENCES "support_grant_requests"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_grant_approvals_approver_fkey"
    FOREIGN KEY ("approver_staff_identity_id") REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "support_grant_approvals_approver_time_idx"
  ON "support_grant_approvals" ("approver_staff_identity_id", "decided_at");

CREATE TABLE "support_grants" (
  "id" UUID NOT NULL,
  "request_id" UUID NOT NULL,
  "approval_id" UUID NOT NULL,
  "effective_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "revoked_at" TIMESTAMPTZ(3),
  "revoked_by_staff_identity_id" UUID,
  "revocation_reason" VARCHAR(500),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_grants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_grants_request_id_key" UNIQUE ("request_id"),
  CONSTRAINT "support_grants_approval_id_key" UNIQUE ("approval_id"),
  CONSTRAINT "support_grants_approval_request_key" UNIQUE ("approval_id", "request_id"),
  CONSTRAINT "support_grants_expiry_check"
    CHECK (
      "expires_at" > "effective_at"
      AND "expires_at" <= "effective_at" + INTERVAL '60 minutes'
    ),
  CONSTRAINT "support_grants_revocation_pair_check"
    CHECK (
      ("revoked_at" IS NULL AND "revoked_by_staff_identity_id" IS NULL AND "revocation_reason" IS NULL)
      OR
      ("revoked_at" IS NOT NULL
        AND "revoked_by_staff_identity_id" IS NOT NULL
        AND "revocation_reason" IS NOT NULL
        AND length(btrim("revocation_reason")) > 0
        AND "revoked_at" >= "effective_at")
    ),
  CONSTRAINT "support_grants_request_fkey"
    FOREIGN KEY ("request_id") REFERENCES "support_grant_requests"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_grants_approval_fkey"
    FOREIGN KEY ("approval_id", "request_id")
    REFERENCES "support_grant_approvals"("id", "request_id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_grants_revoker_fkey"
    FOREIGN KEY ("revoked_by_staff_identity_id") REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "support_grants_id_request_key"
  ON "support_grants" ("id", "request_id");

CREATE TABLE "support_grant_organization_metadata_scopes" (
  "grant_id" UUID NOT NULL,
  "request_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_grant_organization_metadata_scopes_pkey" PRIMARY KEY ("grant_id"),
  CONSTRAINT "support_grant_org_metadata_scopes_grant_request_key" UNIQUE ("grant_id", "request_id"),
  CONSTRAINT "support_grant_org_metadata_scopes_grant_org_key" UNIQUE ("grant_id", "organization_id"),
  CONSTRAINT "support_grant_org_metadata_scopes_request_org_key" UNIQUE ("request_id", "organization_id"),
  CONSTRAINT "support_grant_org_metadata_scopes_grant_fkey"
    FOREIGN KEY ("grant_id", "request_id")
    REFERENCES "support_grants"("id", "request_id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_grant_org_metadata_scopes_request_fkey"
    FOREIGN KEY ("request_id", "organization_id")
    REFERENCES "support_grant_requests"("id", "organization_id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_grant_org_metadata_scopes_organization_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "support_grant_access_events" (
  "id" UUID NOT NULL,
  "grant_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "actor_staff_identity_id" UUID NOT NULL,
  "scope" "support_grant_scope" NOT NULL,
  "request_correlation_id" VARCHAR(128),
  "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_grant_access_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_grant_access_events_correlation_check"
    CHECK (
      "request_correlation_id" IS NULL
      OR "request_correlation_id" ~ '^[A-Za-z0-9._:-]{1,128}$'
    ),
  CONSTRAINT "support_grant_access_events_scope_fkey"
    FOREIGN KEY ("grant_id", "organization_id")
    REFERENCES "support_grant_organization_metadata_scopes"("grant_id", "organization_id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_grant_access_events_actor_fkey"
    FOREIGN KEY ("actor_staff_identity_id") REFERENCES "platform_staff_identities"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "support_grant_access_events_grant_time_idx"
  ON "support_grant_access_events" ("grant_id", "occurred_at");
CREATE INDEX "support_grant_access_events_org_time_idx"
  ON "support_grant_access_events" ("organization_id", "occurred_at");
CREATE INDEX "support_grant_access_events_actor_time_idx"
  ON "support_grant_access_events" ("actor_staff_identity_id", "occurred_at");

CREATE FUNCTION "validate_support_grant_request_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  organization_state "organization_status";
  requester_state "platform_staff_status";
  requester_user_state "user_status";
  requester_role "platform_role";
BEGIN
  SELECT "status" INTO organization_state
    FROM "organizations"
   WHERE "id" = NEW."organization_id"
   FOR KEY SHARE;

  SELECT staff."status", account."status"
    INTO requester_state, requester_user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."requester_staff_identity_id"
   FOR UPDATE OF staff, account;

  SELECT "role" INTO requester_role
    FROM "platform_role_assignments"
   WHERE "staff_identity_id" = NEW."requester_staff_identity_id"
     AND "revoked_at" IS NULL
     AND "effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF organization_state IS DISTINCT FROM 'ACTIVE'
     OR requester_state IS DISTINCT FROM 'ACTIVE'
     OR requester_user_state IS DISTINCT FROM 'ACTIVE'
     OR requester_role IS DISTINCT FROM 'PLATFORM_SUPPORT' THEN
    RAISE EXCEPTION 'Support grant requests require an active organization and active PLATFORM_SUPPORT requester'
      USING ERRCODE = '23514',
            CONSTRAINT = 'support_grant_requests_active_support_requester_required';
  END IF;

  IF NEW."requested_expires_at" <= clock_timestamp()
     OR NEW."requested_expires_at" > clock_timestamp() + INTERVAL '60 minutes' THEN
    RAISE EXCEPTION 'Support grant requests must expire within 60 minutes'
      USING ERRCODE = '23514',
            CONSTRAINT = 'support_grant_requests_expiry_window';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "support_grant_requests_insert_guard"
BEFORE INSERT ON "support_grant_requests"
FOR EACH ROW
EXECUTE FUNCTION "validate_support_grant_request_insert"();

CREATE FUNCTION "protect_support_grant_request_lifecycle"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  approval_decision "support_grant_decision";
BEGIN
  IF ROW(
    NEW."organization_id",
    NEW."requester_staff_identity_id",
    NEW."case_reference",
    NEW."reason",
    NEW."scope",
    NEW."requested_expires_at",
    NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."organization_id",
    OLD."requester_staff_identity_id",
    OLD."case_reference",
    OLD."reason",
    OLD."scope",
    OLD."requested_expires_at",
    OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'Support grant request claims are immutable';
  END IF;

  IF OLD."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Support grant request terminal state is immutable';
  END IF;

  IF NEW."status" = 'CANCELLED' THEN
    IF NEW."cancelled_by_staff_identity_id" IS DISTINCT FROM OLD."requester_staff_identity_id"
       OR NEW."cancelled_at" IS NULL
       OR NEW."cancelled_at" < OLD."created_at"
       OR NEW."cancelled_at" > clock_timestamp() + INTERVAL '5 seconds'
       OR NEW."cancellation_reason" IS NULL
       OR length(btrim(NEW."cancellation_reason")) = 0 THEN
      RAISE EXCEPTION 'Only the requesting staff identity may cancel a pending support grant request';
    END IF;
  ELSIF NEW."status" IN ('APPROVED', 'REJECTED') THEN
    SELECT "decision" INTO approval_decision
      FROM "support_grant_approvals"
     WHERE "request_id" = OLD."id";

    IF (NEW."status" = 'APPROVED' AND approval_decision IS DISTINCT FROM 'APPROVED')
       OR (NEW."status" = 'REJECTED' AND approval_decision IS DISTINCT FROM 'REJECTED') THEN
      RAISE EXCEPTION 'Support grant request status must match its immutable approval decision';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid support grant request state transition';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "support_grant_requests_update_guard"
BEFORE UPDATE ON "support_grant_requests"
FOR EACH ROW
EXECUTE FUNCTION "protect_support_grant_request_lifecycle"();

CREATE FUNCTION "reject_support_grant_request_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Support grant requests are retained as lifecycle evidence';
  RETURN NULL;
END;
$$;

CREATE TRIGGER "support_grant_requests_no_delete"
BEFORE DELETE ON "support_grant_requests"
FOR EACH ROW
EXECUTE FUNCTION "reject_support_grant_request_delete"();

CREATE TRIGGER "support_grant_requests_no_truncate"
BEFORE TRUNCATE ON "support_grant_requests"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_support_grant_request_delete"();

CREATE FUNCTION "validate_support_grant_approval_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  requester_id UUID;
  request_state "support_grant_request_status";
  requested_expiry TIMESTAMPTZ(3);
  approver_state "platform_staff_status";
  approver_user_state "user_status";
  approver_role "platform_role";
BEGIN
  SELECT "requester_staff_identity_id", "status", "requested_expires_at"
    INTO requester_id, request_state, requested_expiry
    FROM "support_grant_requests"
   WHERE "id" = NEW."request_id"
   FOR UPDATE;

  SELECT staff."status", account."status"
    INTO approver_state, approver_user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."approver_staff_identity_id"
   FOR UPDATE OF staff, account;

  SELECT "role" INTO approver_role
    FROM "platform_role_assignments"
   WHERE "staff_identity_id" = NEW."approver_staff_identity_id"
     AND "revoked_at" IS NULL
     AND "effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF request_state IS DISTINCT FROM 'PENDING'
     OR requested_expiry <= clock_timestamp() THEN
    RAISE EXCEPTION 'Only a live pending support grant request can be approved or rejected';
  END IF;

  IF requester_id = NEW."approver_staff_identity_id" THEN
    RAISE EXCEPTION 'Support grant requester cannot approve their own request';
  END IF;

  IF approver_state IS DISTINCT FROM 'ACTIVE'
     OR approver_user_state IS DISTINCT FROM 'ACTIVE'
     OR approver_role IS NULL
     OR approver_role NOT IN ('PLATFORM_ADMIN', 'PLATFORM_SECURITY_ADMIN') THEN
    RAISE EXCEPTION 'Support grant approval requires an active PLATFORM_ADMIN or PLATFORM_SECURITY_ADMIN';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "support_grant_approvals_insert_guard"
BEFORE INSERT ON "support_grant_approvals"
FOR EACH ROW
EXECUTE FUNCTION "validate_support_grant_approval_insert"();

CREATE FUNCTION "apply_support_grant_approval_decision"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE "support_grant_requests"
     SET "status" = CASE NEW."decision"
                      WHEN 'APPROVED' THEN 'APPROVED'::"support_grant_request_status"
                      ELSE 'REJECTED'::"support_grant_request_status"
                    END,
         "updated_at" = clock_timestamp()
   WHERE "id" = NEW."request_id";

  RETURN NULL;
END;
$$;

CREATE TRIGGER "support_grant_approvals_apply_decision"
AFTER INSERT ON "support_grant_approvals"
FOR EACH ROW
EXECUTE FUNCTION "apply_support_grant_approval_decision"();

CREATE FUNCTION "reject_support_grant_approval_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Support grant approvals are immutable';
  RETURN NULL;
END;
$$;

CREATE TRIGGER "support_grant_approvals_immutable"
BEFORE UPDATE OR DELETE ON "support_grant_approvals"
FOR EACH ROW
EXECUTE FUNCTION "reject_support_grant_approval_mutation"();

CREATE TRIGGER "support_grant_approvals_no_truncate"
BEFORE TRUNCATE ON "support_grant_approvals"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_support_grant_approval_mutation"();

CREATE FUNCTION "validate_support_grant_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  request_state "support_grant_request_status";
  decision "support_grant_decision";
  requested_expiry TIMESTAMPTZ(3);
  organization_state "organization_status";
BEGIN
  SELECT request."status", approval."decision", request."requested_expires_at", organization."status"
    INTO request_state, decision, requested_expiry, organization_state
    FROM "support_grant_requests" AS request
    INNER JOIN "support_grant_approvals" AS approval
      ON approval."id" = NEW."approval_id"
     AND approval."request_id" = request."id"
    INNER JOIN "organizations" AS organization
      ON organization."id" = request."organization_id"
   WHERE request."id" = NEW."request_id"
   FOR UPDATE OF request;

  IF request_state IS DISTINCT FROM 'APPROVED'
     OR decision IS DISTINCT FROM 'APPROVED'
     OR organization_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'A support grant requires an approved request for an active organization';
  END IF;

  IF NEW."effective_at" > clock_timestamp() + INTERVAL '5 seconds'
     OR NEW."expires_at" > requested_expiry
     OR NEW."expires_at" > NEW."effective_at" + INTERVAL '60 minutes'
     OR NEW."expires_at" <= clock_timestamp() THEN
    RAISE EXCEPTION 'Support grant effective and expiry times exceed the approved request window';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "support_grants_insert_guard"
BEFORE INSERT ON "support_grants"
FOR EACH ROW
EXECUTE FUNCTION "validate_support_grant_insert"();

CREATE FUNCTION "protect_support_grant_lifecycle"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  requester_id UUID;
  revoker_state "platform_staff_status";
  revoker_user_state "user_status";
  revoker_role "platform_role";
BEGIN
  IF ROW(NEW."request_id", NEW."approval_id", NEW."effective_at", NEW."expires_at", NEW."created_at")
     IS DISTINCT FROM
     ROW(OLD."request_id", OLD."approval_id", OLD."effective_at", OLD."expires_at", OLD."created_at") THEN
    RAISE EXCEPTION 'Support grant claims and expiry are immutable';
  END IF;

  IF OLD."revoked_at" IS NOT NULL THEN
    RAISE EXCEPTION 'Support grant revocation is terminal';
  END IF;

  IF NEW."revoked_at" IS NULL
     OR NEW."revoked_by_staff_identity_id" IS NULL
     OR NEW."revocation_reason" IS NULL
     OR length(btrim(NEW."revocation_reason")) = 0
     OR NEW."revoked_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Support grant revocation requires an attributable actor and reason';
  END IF;

  SELECT "requester_staff_identity_id" INTO requester_id
    FROM "support_grant_requests"
   WHERE "id" = OLD."request_id";

  SELECT staff."status", account."status"
    INTO revoker_state, revoker_user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."revoked_by_staff_identity_id"
   FOR UPDATE OF staff, account;

  SELECT "role" INTO revoker_role
    FROM "platform_role_assignments"
   WHERE "staff_identity_id" = NEW."revoked_by_staff_identity_id"
     AND "revoked_at" IS NULL
     AND "effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF revoker_state IS DISTINCT FROM 'ACTIVE' OR revoker_user_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Support grant revocation requires an active platform staff identity';
  END IF;

  IF NEW."revoked_by_staff_identity_id" = requester_id THEN
    IF revoker_role IS DISTINCT FROM 'PLATFORM_SUPPORT' THEN
      RAISE EXCEPTION 'The requesting PLATFORM_SUPPORT identity must remain active to revoke its support grant';
    END IF;
  ELSIF revoker_role IS NULL
     OR revoker_role NOT IN ('PLATFORM_OWNER', 'PLATFORM_ADMIN', 'PLATFORM_SECURITY_ADMIN') THEN
    RAISE EXCEPTION 'Only the requester or an authorized platform administrator may revoke a support grant';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "support_grants_update_guard"
BEFORE UPDATE ON "support_grants"
FOR EACH ROW
EXECUTE FUNCTION "protect_support_grant_lifecycle"();

CREATE FUNCTION "reject_support_grant_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Support grants are retained as lifecycle evidence';
  RETURN NULL;
END;
$$;

CREATE TRIGGER "support_grants_no_delete"
BEFORE DELETE ON "support_grants"
FOR EACH ROW
EXECUTE FUNCTION "reject_support_grant_delete"();

CREATE TRIGGER "support_grants_no_truncate"
BEFORE TRUNCATE ON "support_grants"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_support_grant_delete"();

CREATE FUNCTION "validate_support_grant_organization_metadata_scope_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  request_organization UUID;
  request_scope "support_grant_scope";
  request_state "support_grant_request_status";
  grant_expiry TIMESTAMPTZ(3);
  grant_effective TIMESTAMPTZ(3);
  grant_revoked TIMESTAMPTZ(3);
BEGIN
  SELECT request."organization_id",
         request."scope",
         request."status",
         support_grant."expires_at",
         support_grant."effective_at",
         support_grant."revoked_at"
    INTO request_organization,
         request_scope,
         request_state,
         grant_expiry,
         grant_effective,
         grant_revoked
    FROM "support_grants" AS support_grant
    INNER JOIN "support_grant_requests" AS request ON request."id" = support_grant."request_id"
   WHERE support_grant."id" = NEW."grant_id"
     AND support_grant."request_id" = NEW."request_id"
   FOR UPDATE OF support_grant;

  IF request_organization IS DISTINCT FROM NEW."organization_id"
     OR request_scope IS DISTINCT FROM 'ORGANIZATION_METADATA_READ'
     OR request_state IS DISTINCT FROM 'APPROVED'
     OR grant_revoked IS NOT NULL
     OR grant_effective > clock_timestamp()
     OR grant_expiry <= clock_timestamp() THEN
    RAISE EXCEPTION 'Typed organization metadata scope must match an active approved grant and tenant';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "support_grant_organization_metadata_scopes_insert_guard"
BEFORE INSERT ON "support_grant_organization_metadata_scopes"
FOR EACH ROW
EXECUTE FUNCTION "validate_support_grant_organization_metadata_scope_insert"();

CREATE FUNCTION "reject_support_grant_scope_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Support grant resource scopes are immutable';
  RETURN NULL;
END;
$$;

CREATE TRIGGER "support_grant_organization_metadata_scopes_immutable"
BEFORE UPDATE OR DELETE ON "support_grant_organization_metadata_scopes"
FOR EACH ROW
EXECUTE FUNCTION "reject_support_grant_scope_mutation"();

CREATE TRIGGER "support_grant_organization_metadata_scopes_no_truncate"
BEFORE TRUNCATE ON "support_grant_organization_metadata_scopes"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_support_grant_scope_mutation"();

CREATE FUNCTION "validate_support_grant_access_event"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  grant_expiry TIMESTAMPTZ(3);
  grant_effective TIMESTAMPTZ(3);
  grant_revoked TIMESTAMPTZ(3);
  request_organization UUID;
  requester_id UUID;
  request_scope "support_grant_scope";
  request_state "support_grant_request_status";
  organization_state "organization_status";
  actor_state "platform_staff_status";
  actor_user_state "user_status";
  actor_role "platform_role";
BEGIN
  SELECT support_grant."expires_at",
         support_grant."effective_at",
         support_grant."revoked_at",
         request."organization_id",
         request."requester_staff_identity_id",
         request."scope",
         request."status",
         organization."status"
    INTO grant_expiry,
         grant_effective,
         grant_revoked,
         request_organization,
         requester_id,
         request_scope,
         request_state,
         organization_state
    FROM "support_grants" AS support_grant
    INNER JOIN "support_grant_requests" AS request ON request."id" = support_grant."request_id"
    INNER JOIN "support_grant_organization_metadata_scopes" AS metadata_scope
      ON metadata_scope."grant_id" = support_grant."id"
     AND metadata_scope."organization_id" = request."organization_id"
    INNER JOIN "organizations" AS organization ON organization."id" = request."organization_id"
   WHERE support_grant."id" = NEW."grant_id"
     AND metadata_scope."organization_id" = NEW."organization_id"
   FOR UPDATE OF support_grant;

  SELECT staff."status", account."status"
    INTO actor_state, actor_user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = NEW."actor_staff_identity_id"
   FOR UPDATE OF staff, account;

  SELECT "role" INTO actor_role
    FROM "platform_role_assignments"
   WHERE "staff_identity_id" = NEW."actor_staff_identity_id"
     AND "revoked_at" IS NULL
     AND "effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF NEW."occurred_at" > clock_timestamp() + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'Support grant access event timestamp cannot be in the future';
  END IF;

  IF request_organization IS DISTINCT FROM NEW."organization_id"
     OR request_scope IS DISTINCT FROM NEW."scope"
     OR requester_id IS DISTINCT FROM NEW."actor_staff_identity_id" THEN
    RAISE EXCEPTION 'Support grant access event must match the approved tenant, scope, and requesting actor';
  END IF;

  IF request_state IS DISTINCT FROM 'APPROVED'
     OR organization_state IS DISTINCT FROM 'ACTIVE'
     OR grant_revoked IS NOT NULL
     OR grant_effective > clock_timestamp()
     OR grant_expiry <= clock_timestamp() THEN
    RAISE EXCEPTION 'Support grant is not currently effective';
  END IF;

  IF actor_state IS DISTINCT FROM 'ACTIVE'
     OR actor_user_state IS DISTINCT FROM 'ACTIVE'
     OR actor_role IS DISTINCT FROM 'PLATFORM_SUPPORT' THEN
    RAISE EXCEPTION 'Support grant access requires the active requesting PLATFORM_SUPPORT identity';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "support_grant_access_events_insert_guard"
BEFORE INSERT ON "support_grant_access_events"
FOR EACH ROW
EXECUTE FUNCTION "validate_support_grant_access_event"();

CREATE FUNCTION "reject_support_grant_access_event_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Support grant access events are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER "support_grant_access_events_append_only"
BEFORE UPDATE OR DELETE ON "support_grant_access_events"
FOR EACH ROW
EXECUTE FUNCTION "reject_support_grant_access_event_mutation"();

CREATE TRIGGER "support_grant_access_events_no_truncate"
BEFORE TRUNCATE ON "support_grant_access_events"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_support_grant_access_event_mutation"();
