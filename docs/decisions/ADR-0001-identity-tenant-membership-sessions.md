# ADR-0001: Identity, Tenant Membership, and Management Sessions

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owners:** Product owner and engineering owner
- **Related documents:** [Product vision](../product/PRODUCT_VISION.md), [Architecture blueprint](../architecture/ARCHITECTURE_BLUEPRINT.md), [Security baseline](../security/SECURITY_BASELINE.md), [Stage roadmap](../roadmap/IMPLEMENTATION_ROADMAP.md)

## Context

KIVORA is a multi-tenant SaaS Headless CMS. A human identity may participate in more than one customer organization, while each organization is an independent security and billing boundary. Platform staff are governed separately from customer memberships. The initial repository has no persisted identity, tenant, membership, session, or authorization model.

The design must prevent tenant identifiers supplied by clients from becoming authority, avoid coupling customer access to platform staff roles, and support revocation and auditability. The current Prisma schema is intentionally empty.

## Decision

Accepted as the Stage 2 architectural baseline. Implementation must still satisfy the verification requirements below; acceptance does not mean the controls are implemented or verified.

### 1. Identity and organization model

- A global `User` represents one human identity. Login identity is normalized and uniquely constrained; email verification state is explicit.
- An `Organization` is the customer tenant and owns customer data.
- An `OrganizationMembership` links an existing global User to an organization and has the lifecycle ACTIVE, SUSPENDED, or REMOVED, with tenant-scoped role assignments. Pending invitations are separate `OrganizationInvitation` records; membership is created or activated only after invitation acceptance (ADR-0003).
- A user may have memberships in multiple organizations. Membership in one organization grants no access to another.
- Platform staff identity and platform role assignments are modeled separately from organization membership. A customer OWNER is never implicitly a platform operator.
- Every tenant-owned record carries an organization/tenant key. Reads and writes are scoped from a server-established principal context, never from an untrusted request tenant ID alone.

### 2. Authentication and browser session

- Persist browser sessions in the shared `BrowserSession` model with an immutable CUSTOMER/PLATFORM principal-domain discriminator. CUSTOMER sessions require an organization context; PLATFORM sessions must have no organization context. Database constraints enforce legal combinations. A domain switch requires explicit context establishment, re-authentication, and a new session; a session is never converted across domains (ADR-0003).

- Use email plus password as the initial first-party authentication method; password reset and email verification are separate, single-use, expiring workflows.
- Hash passwords with Argon2id using maintained library defaults reviewed against current OWASP guidance; never store plaintext passwords or reversible password material.
- Prefer opaque, high-entropy, server-side managed sessions for the browser management application, delivered only in Secure, HttpOnly cookies with an explicit SameSite and CSRF strategy appropriate to deployment topology.
- Store only a verifier/hash of session secrets where feasible. Rotate session identifiers after authentication and privilege changes; support per-session revocation, global sign-out, idle expiry, and absolute expiry.
- Do not place long-lived bearer tokens in browser localStorage. Any future non-browser/API token flow requires a separate threat review.
- Apply rate limits and generic authentication/recovery responses to reduce credential stuffing and account enumeration.

### 3. Authorization

- Customer authorization is evaluated from an active organization membership plus tenant-scoped role/permission policy.
- Initial customer roles remain OWNER, ADMIN, EDITOR, AUTHOR as documented in the product vision; exact permission grants must be ratified in a separate policy artifact before enforcement.
- Platform roles remain PLATFORM_OWNER, PLATFORM_ADMIN, PLATFORM_SUPPORT, PLATFORM_BILLING_ADMIN, PLATFORM_SECURITY_ADMIN, and PLATFORM_AUDITOR. They do not confer customer content access.
- Entitlements are evaluated independently from actor permissions.
- Missing identity, membership, tenant context, permission data, or policy evaluation must fail closed.
- Support access to customer data requires a distinct approved, scoped, time-limited support grant with reason, expiry, revocation, and audit evidence.

### 4. Persistence and module ownership

- Identity & Access owns users, password credentials, verification/recovery tokens, sessions, and membership authorization.
- Organizations owns organization lifecycle and tenant metadata.
- Platform Operations owns platform staff role governance and support grants.
- Audit owns append-oriented security and business audit records.
- Other modules call explicit application interfaces; they do not reach into another module's repositories or mutate its tables directly.
- Use PostgreSQL constraints for uniqueness and referential integrity. Tenant-scoped queries must include the tenant key at the persistence boundary. Any future row-level security is defense in depth, not a substitute for application authorization.

## Alternatives considered

1. **Tenant-local user records:** rejected as the default because one human working with multiple organizations would need duplicate identities and separate credentials.
2. **One global role column on User:** rejected because roles must be scoped to a membership or platform boundary; a global role creates privilege bleed.
3. **Self-contained long-lived JWT in browser storage:** not selected for the management browser because revocation and token theft containment are harder to guarantee.
4. **Platform staff as ordinary tenant OWNER users:** rejected because platform authority and customer authority are distinct trust domains.
5. **Database row-level security as the only isolation control:** rejected because jobs, cache, object storage, and application behavior still require explicit tenant context and authorization.

## Security and tenant-isolation impact

- Tenant context is resolved from authenticated membership or a separately verified project credential.
- Client-supplied organization IDs are selectors only; the server must verify an active membership and permission for every operation.
- Cross-tenant identifier probing must return a non-disclosing denial/not-found behavior according to API policy.
- Session secrets, password hashes, reset tokens, verification tokens, and API credentials must never appear in logs or audit payloads.
- Support grants are not broad impersonation tokens; they must carry explicit scope and be checked on each supported operation.
- Authentication, recovery, membership changes, role changes, and session lifecycle events are security-audited.

## Consequences and trade-offs

- Global identity simplifies multi-organization membership but requires careful account recovery and membership lifecycle handling.
- Server-side sessions make revocation straightforward but introduce session persistence and CSRF requirements.
- Separate platform and tenant authorization increases model complexity but prevents accidental trust-domain mixing.
- The design needs email delivery, abuse controls, and operational session cleanup before production readiness.

## Migration and operational impact

- Introduce schema through reviewed, forward-only Prisma migrations after the model and constraints are accepted.
- Do not seed a universal production administrator or commit bootstrap credentials. Any first platform-owner bootstrap must use a one-time, controlled operational procedure with auditable completion.
- Define session cleanup, token expiry, key rotation, backup/restore, and account recovery operations before production launch.
- No existing production identity data is assumed; migration strategy must be revisited if that assumption changes.

## Superseding schema decisions

ADR-0003 ratifies the detailed invitation/membership lifecycle, immutable session-domain discriminator, platform role cardinality, active-OWNER concurrency guard, typed support-scope integrity, platform MFA assurance, audit-retention boundary, and RLS sequencing. Where the earlier conceptual wording in this ADR differs, ADR-0003 and the accepted Stage 2 schema blueprint govern implementation.

## Verification required before this ADR can be marked Verified

- Unit tests for password policy, session lifecycle, token single-use/expiry, and membership state transitions.
- Positive and negative tests for every customer role and platform role.
- Cross-tenant read, write, list, export, and resource-identifier tests.
- Tests proving that tenant OWNER does not imply platform authority and platform staff do not gain tenant content access without a valid support grant.
- Tests for revocation, expiry, CSRF protection, brute-force/rate limits, and fail-closed behavior when authorization data is unavailable.
- Migration tests against PostgreSQL, including uniqueness and concurrent membership/session edge cases.
- Security review of cookie, email delivery, recovery, and support-grant flows.
