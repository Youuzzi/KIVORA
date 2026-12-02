# ADR-0002: Customer Authorization and Platform Staff Governance

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owners:** Product owner and engineering owner
- **Related documents:** [ADR-0001](ADR-0001-identity-tenant-membership-sessions.md), [Authorization and permission model](../security/AUTHORIZATION_PERMISSION_MODEL.md), [Product vision](../product/PRODUCT_VISION.md)

## Context

KIVORA has two distinct trust domains: customer organizations using the Headless CMS and internal staff operating the SaaS platform. The product needs an explicit role model that supports editorial work without granting tenant administration, and platform operations without silently granting access to customer content.

## Decision

Adopt two independent role domains. They share neither role identifiers nor implicit permissions.

### Customer organization roles

- **OWNER:** accountable organization owner with full tenant authority. Ownership transfer and last-owner changes use dedicated, re-authenticated, audited workflows.
- **ADMIN:** operational tenant administrator. May manage members and ordinary tenant configuration but cannot transfer ownership, assign OWNER, remove or demote the last OWNER, or change platform controls.
- **EDITOR:** manages content models and editorial workflows, including publication. Content deletion is soft-delete and audited; restore follows the documented lifecycle policy.
- **AUTHOR:** creates content, uploads media, and may edit only entries they authored. Cannot publish, change content models, or administer the tenant.

ADMIN may assign only non-owner customer roles within the documented role-assignment policy. OWNER retains authority over ownership and privileged membership transitions. Role changes and sensitive member actions require audit evidence.

### Internal platform roles

Adopt exactly six platform role identifiers:

1. PLATFORM_OWNER — platform trust root and governance authority.
2. PLATFORM_ADMIN — platform operations and tenant lifecycle coordination.
3. PLATFORM_SUPPORT — customer support; no tenant content access without an approved support grant.
4. PLATFORM_BILLING_ADMIN — plans, subscriptions, invoices, and billing operations.
5. PLATFORM_SECURITY_ADMIN — security policy, incident response, and security investigations.
6. PLATFORM_AUDITOR — read-only platform audit and compliance evidence.

Platform roles are assigned to platform staff identities, never to customer memberships. No platform role grants tenant content access by itself. Platform role assignment is restricted to the platform trust-root governance workflow and is always audited.

#### Platform role assignment and revocation governance

- Only a currently active `PLATFORM_OWNER` may assign or revoke a platform role. The actor's current staff status, user status, and effective active role assignment are re-read under database row locks; a stale session principal is not sufficient authority.
- The assigning/revoking staff identity and target staff identity must be different, and both identities and their user accounts must be active.
- A staff identity may hold at most one active platform role. Role changes are explicit revoke-and-grant transitions; assignment history is immutable and revocation is terminal.
- A `PLATFORM_OWNER` may delegate another `PLATFORM_OWNER`, but cannot revoke their own role. The governance service prevents removal of the final active trust root.
- The role mutation and its `PLATFORM.STAFF_ROLE_ASSIGNED` or `PLATFORM.STAFF_ROLE_REVOKED` audit event commit or roll back together. The authorization decision itself is separately audited and is not evidence that the mutation succeeded.
- The internal governance service requires an MFA-authenticated platform principal. Fresh step-up authentication is still a release gate and must be enforced by the trusted authentication boundary before any role-governance endpoint or high-risk caller is exposed.
- Initial trust-root bootstrap is a separate controlled operator procedure. The application governance service does not permit self-assignment or bootstrap an initial `PLATFORM_OWNER`; no public bootstrap endpoint exists.

### Support grants

- Support access is requested by a PLATFORM_SUPPORT staff member and approved by a different authorized PLATFORM_ADMIN or PLATFORM_SECURITY_ADMIN.
- The initial release supports read-only, resource-scoped grants only. No write, silent impersonation, or standing access.
- The first supported resource scope is limited to read-only organization metadata. Content, schema, media, and project scopes remain unavailable until their typed scope tables, tenant-safe foreign keys, and field-redaction policies are implemented.
- PLATFORM_SUPPORT has no direct tenant-metadata read permission. It may request, use, and revoke only its own grant; PLATFORM_OWNER, PLATFORM_ADMIN, and PLATFORM_SECURITY_ADMIN may revoke grants; only a different PLATFORM_ADMIN or PLATFORM_SECURITY_ADMIN may approve.
- Every grant binds a tenant, case/reason, exact resources/capabilities, requester, approver, expiry, and audit correlation.
- Default expiry is 30 minutes; maximum expiry is 60 minutes. Access is checked on every request and immediately stops on revocation or expiry.
- Requester self-approval is denied. Both request and approval require MFA-authenticated platform sessions.

### MFA and step-up authentication

- MFA is mandatory for every internal platform staff account before privileged platform access is granted.
- Step-up authentication is required for high-risk tenant actions, including ownership transfer, owner-role changes, privileged member removal, delivery credential creation/rotation/revocation, and security-sensitive tenant configuration.
- Platform role changes, support-grant approval, and security policy changes require MFA step-up and attributable audit events. The initial release has no break-glass access path.
- Recovery and factor replacement are separate controlled workflows; recovery must not silently downgrade MFA requirements.

### Enforcement principles

- Customer authorization is evaluated only within the active organization membership and server-established tenant context.
- Platform authorization is evaluated only within the platform staff domain.
- Support grants are explicit, narrowly scoped, short-lived, revocable, and checked on every access.
- Entitlements remain independent from actor permissions.
- Authorization failures, missing context, unavailable policy data, and ambiguous ownership state fail closed.
- Every privileged transition is enforced in application services and persistence predicates, not only in controllers or UI.

## Consequences

- The system has four customer role types and six internal platform role types, but these are not ten interchangeable global roles.
- The model requires separate policy evaluation, audit trails, and tests for both trust domains.
- Support operations require approval workflows and short-lived grant persistence.
- MFA enrollment, recovery, and step-up flows are launch requirements for platform staff and sensitive administrative operations.

## Verification required

- Positive and negative authorization tests for every customer and platform role.
- Tests proving no implicit customer/platform privilege crossover.
- Support grant tests for self-approval, wrong tenant, wrong resource, expiry, revocation, and read-only enforcement.
- MFA and step-up tests for platform sessions and high-risk operations.
- Tenant isolation tests at service and persistence boundaries.
- Audit assertions for role assignment, ownership transitions, support access, and privileged actions.
