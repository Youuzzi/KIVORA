# Session Principal Resolution

**Status:** Internal read-only resolver implemented in PR #27; no public HTTP integration.
**Related:** [ADR-0001](../decisions/ADR-0001-identity-tenant-membership-sessions.md), [ADR-0002](../decisions/ADR-0002-customer-authorization-platform-governance.md), [Authorization and permission model](../security/AUTHORIZATION_PERMISSION_MODEL.md).

## Purpose

A browser session is an authenticated security context, not a permission grant. SessionPrincipalResolver converts an opaque bearer token into a server-derived customer or platform principal only after rechecking the persisted session and its current identity/authorization anchors.

The resolver has separate resolveCustomer and resolvePlatform methods. A caller must select the expected trust domain; the client cannot choose or switch the principal domain.

## Token handling

- Session tokens are exactly 32 cryptographically random bytes encoded as canonical base64url (43 characters).
- The resolver rejects malformed and non-canonical tokens before querying PostgreSQL.
- It computes SHA-256 over the raw token and queries only the 64-character lowercase digest.
- Raw tokens are not persisted, logged, returned, or included in errors.
- Invalid, missing, expired, revoked, mismatched, and otherwise unavailable sessions use one generic authentication error.

## Customer principal requirements

resolveCustomer requires all of the following in one database read:

1. The digest resolves to exactly one BrowserSession with principal_domain = CUSTOMER.
2. organization_id is present and platform_staff_identity_id is null.
3. The session is not revoked and both idle and absolute expiry are in the future.
4. The global User is ACTIVE.
5. The selected Organization is ACTIVE.
6. The matching OrganizationMembership belongs to the same user and organization and is ACTIVE.

The returned principal contains only the server-resolved user, organization, membership, and customer role. A client-supplied organization or role is never used.

## Platform principal requirements

resolvePlatform requires all of the following in one database read:

1. The digest resolves to exactly one BrowserSession with principal_domain = PLATFORM.
2. organization_id is null and platform_staff_identity_id is present and bound to the same global User.
3. The session is not revoked and both idle and absolute expiry are in the future.
4. The global User and PlatformStaffIdentity are ACTIVE.
5. Exactly one effective, non-revoked PlatformRoleAssignment exists for the staff identity.
6. The session assurance is MFA_WEBAUTHN with a non-future assurance timestamp.

The returned principal is a platform-only context with mfaVerified = true derived from persisted WebAuthn assurance. Platform roles never become customer memberships or tenant-content permissions.

## Boundaries and next enforcement layer

- This resolver does not issue, rotate, refresh, revoke, or extend sessions. It does not update last_seen_at or idle expiry.
- It does not create HTTP middleware, guards, cookies, or public endpoints.
- It does not cache principal decisions. Every invocation re-reads current session, membership/staff, organization, and role-assignment state.
- The resolver does not itself authorize a business action. The returned principal must still pass AuthorizationPolicyService, tenant/resource predicates, workflow rules, and applicable entitlement checks.
- A role or membership may be revoked after resolution but before a later write. Sensitive application operations must revalidate the session/principal and authorization predicates in the same transaction as the mutation where concurrency matters.
- Database read failures never produce a principal; callers must propagate denial/failure rather than falling back to a cached or caller-supplied identity.

No public authentication route may be enabled until session issuance/rotation, request token extraction, HTTP guard integration, rate-limit network adapter integration, audit events, and service/persistence authorization enforcement are complete.
