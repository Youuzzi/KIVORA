CREATE OR REPLACE FUNCTION "validate_support_grant_approval_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  requester_id UUID;
  request_state "support_grant_request_status";
  requested_expiry TIMESTAMPTZ(3);
  organization_state "organization_status";
  requester_state "platform_staff_status";
  requester_user_state "user_status";
  requester_role "platform_role";
  approver_state "platform_staff_status";
  approver_user_state "user_status";
  approver_role "platform_role";
BEGIN
  SELECT request."requester_staff_identity_id",
         request."status",
         request."requested_expires_at",
         organization."status"
    INTO requester_id, request_state, requested_expiry, organization_state
    FROM "support_grant_requests" AS request
    INNER JOIN "organizations" AS organization
      ON organization."id" = request."organization_id"
   WHERE request."id" = NEW."request_id"
   FOR UPDATE OF request, organization;

  IF request_state IS DISTINCT FROM 'PENDING'
     OR requested_expiry <= clock_timestamp()
     OR organization_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Only a live pending request for an active organization can be decided';
  END IF;

  SELECT staff."status", account."status"
    INTO requester_state, requester_user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = requester_id
   FOR UPDATE OF staff, account;

  SELECT "role" INTO requester_role
    FROM "platform_role_assignments"
   WHERE "staff_identity_id" = requester_id
     AND "revoked_at" IS NULL
     AND "effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF requester_state IS DISTINCT FROM 'ACTIVE'
     OR requester_user_state IS DISTINCT FROM 'ACTIVE'
     OR requester_role IS DISTINCT FROM 'PLATFORM_SUPPORT' THEN
    RAISE EXCEPTION 'The requesting staff identity must retain active PLATFORM_SUPPORT authority until decision';
  END IF;

  IF requester_id = NEW."approver_staff_identity_id" THEN
    RAISE EXCEPTION 'Support grant requester cannot approve their own request';
  END IF;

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

  IF approver_state IS DISTINCT FROM 'ACTIVE'
     OR approver_user_state IS DISTINCT FROM 'ACTIVE'
     OR approver_role IS NULL
     OR approver_role NOT IN ('PLATFORM_ADMIN', 'PLATFORM_SECURITY_ADMIN') THEN
    RAISE EXCEPTION 'Support grant approval requires an active PLATFORM_ADMIN or PLATFORM_SECURITY_ADMIN';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "validate_support_grant_insert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  request_state "support_grant_request_status";
  decision "support_grant_decision";
  requested_expiry TIMESTAMPTZ(3);
  organization_state "organization_status";
  requester_id UUID;
  requester_state "platform_staff_status";
  requester_user_state "user_status";
  requester_role "platform_role";
BEGIN
  SELECT request."status",
         approval."decision",
         request."requested_expires_at",
         organization."status",
         request."requester_staff_identity_id"
    INTO request_state, decision, requested_expiry, organization_state, requester_id
    FROM "support_grant_requests" AS request
    INNER JOIN "support_grant_approvals" AS approval
      ON approval."id" = NEW."approval_id"
     AND approval."request_id" = request."id"
    INNER JOIN "organizations" AS organization
      ON organization."id" = request."organization_id"
   WHERE request."id" = NEW."request_id"
   FOR UPDATE OF request, organization;

  IF request_state IS DISTINCT FROM 'APPROVED'
     OR decision IS DISTINCT FROM 'APPROVED'
     OR organization_state IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'A support grant requires an approved request for an active organization';
  END IF;

  SELECT staff."status", account."status"
    INTO requester_state, requester_user_state
    FROM "platform_staff_identities" AS staff
    INNER JOIN "users" AS account ON account."id" = staff."user_id"
   WHERE staff."id" = requester_id
   FOR UPDATE OF staff, account;

  SELECT "role" INTO requester_role
    FROM "platform_role_assignments"
   WHERE "staff_identity_id" = requester_id
     AND "revoked_at" IS NULL
     AND "effective_at" <= clock_timestamp()
   FOR UPDATE;

  IF requester_state IS DISTINCT FROM 'ACTIVE'
     OR requester_user_state IS DISTINCT FROM 'ACTIVE'
     OR requester_role IS DISTINCT FROM 'PLATFORM_SUPPORT' THEN
    RAISE EXCEPTION 'A support grant requester must retain active PLATFORM_SUPPORT authority';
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
