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
         'SUPPORT_GRANT_METADATA_READ',
         'ORGANIZATION_OWNERSHIP_TRANSFER',
         'MEMBER_SUSPEND',
         'MEMBER_REMOVE',
         'ROLE_ASSIGN',
         'CREDENTIAL_CREATE',
         'CREDENTIAL_ROTATE',
         'CREDENTIAL_REVOKE'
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
      OR entry.value ~* '[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}'
  ) THEN
    RAISE EXCEPTION 'Security audit metadata contains an oversized or personal value';
  END IF;

  RETURN NEW;
END;
$$;
