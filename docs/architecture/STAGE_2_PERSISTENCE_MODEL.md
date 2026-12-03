# Stage 2 Persistence Model — Identity, Tenant, Authorization, and Sessions

**Status:** Accepted conceptual persistence contract — implementation is in progress  
**Scope:** Stage 2.3 relational persistence contract. ADR-0003 ratifies its security-critical refinements; implementation is delivered in sequenced migrations.

## Goals and boundaries

Preserve global identity while isolating tenant membership. Platform staff authorization is independent of customer membership. Make lifecycle, revocation, expiry, and separation-of-duties explicit. Use composite tenant keys/FKs and tenant-bound predicates. PostgreSQL RLS is deferred until transaction-local tenant context and Prisma connection-pool behavior are designed and tested. Never persist raw passwords, session secrets, reset/verification tokens, MFA recovery codes, or support-grant secrets. CUSTOMER WebAuthn persistence is implemented in dedicated tables: user-global public credentials, tenant/session-bound challenges, and purpose/action-bound step-up evidence. Raw challenge values, authenticator private keys, and step-up secrets are never stored.

## Accepted conceptual records

### Identity and tenant

- **User:** global identity; normalized email unique; account lifecycle;
  password hash (nullable only for explicitly supported auth modes); timestamps.
- **Organization:** tenant boundary; stable unique slug; lifecycle and
  timestamps.
- **OrganizationMembership:** FK User and Organization; unique
  (organization_id,user_id); role OWNER/ADMIN/EDITOR/AUTHOR; state
  ACTIVE/SUSPENDED/REMOVED. Pending invitations are separate records and do not create memberships. Tenant roles never exist as global User
  roles.
- **OrganizationInvitation:** tenant and same-tenant inviter membership; normalized recipient email; non-owner role for ordinary invites; token digest only; expiry/acceptance/revocation. Pending invitations may predate global User creation; acceptance requires a verified matching User and atomically creates the membership.

### Platform staff

- **PlatformStaffIdentity:** one-to-one eligibility record linked to global
  User; lifecycle and enrollment/disable metadata.
- **PlatformRoleAssignment:** staff FK, one of six platform roles,
  lifecycle/revocation, assigning actor; at most one active assignment per staff identity. No organization_id.

Platform staff share global identity/auth infrastructure but do not gain OrganizationMembership or tenant content access implicitly.

### Sessions and account recovery

- **BrowserSession:** User FK; unique verifier/hash; created/last-seen/idle
  expiry/absolute expiry/revocation/reason; indexes for user and expiry. Opaque
  high-entropy tokens, verifier-only storage, rotation after
  authentication/privilege change, per-session and global revocation.
- **PasswordResetToken / EmailVerificationToken:** User FK, unique token digest,
  issued/expiry/consumed/revoked timestamps. Single use; digest only.
- **AuthEvent:** attributable event, outcome, timestamp, correlation ID and safe
  metadata. No credential payloads.

Suspension/removal and platform-role changes trigger session invalidation or policy re-evaluation.

### MFA and step-up

- **MfaFactor:** User FK, factor type/state, encrypted secret material if
  applicable, verified/last-used/disabled times.
- **MfaRecoveryCode:** one-time code digest and consumed timestamp.
- **MfaChallenge:** User/session binding, purpose, challenge verifier, expiry,
  consumed/failed state and attempt counter.
- **StepUpEvent:** action/purpose-bound assurance evidence, session, method,
  time and correlation ID.

Enrollment, replacement, removal, recovery and step-up are distinct transitions. Step-up is short-lived and purpose-bound—not a reusable global recent-MFA flag. Platform staff must satisfy MFA before platform session authorization.

### Support access

- **SupportGrantRequest:** requester staff, tenant, case/reason, exact
  resource/capability scope, requested expiry, status.
- **SupportGrantApproval:** request, separate approver staff, decision and time;
  requester != approver.
- **SupportGrant:** tenant, requester, approver, scope, effective/expiry,
  revocation, audit correlation.
- **SupportGrantAccessEvent:** grant, actual actor, resource, operation,
  timestamp, request correlation.

Support access is never bundled into PLATFORM_SUPPORT. Initial policy is read-only, independently approved, resource-scoped, max 60 minutes, immediately revocable, and revalidated per request. The first implemented scope is organization metadata only; content, schema, media, and project scopes require separate typed scope tables and reviewed field-redaction policies.

### Audit

- **AuditEvent:** actor domain/customer or platform, actor id, nullable tenant,
  action, target type/id, outcome, timestamp, correlation ID and safe metadata.
  Append-oriented; no secrets. Tenant audit reads are tenant-scoped; platform
  audit reads use platform policy.

## Role and ownership invariants

- Tenant roles are on OrganizationMembership; platform roles are on
  PlatformRoleAssignment.
- ADMIN may assign EDITOR/AUTHOR only and cannot manipulate OWNER lifecycle.
- Ownership transfer is a dedicated re-authenticated audited workflow; ordinary
  role assignment cannot transfer ownership.
- Every ACTIVE organization must retain an active OWNER. Parent Organization row locking and a deferred PostgreSQL constraint trigger enforce concurrent transfer/demotion/removal safety.
- Removed/suspended memberships deny access despite stale sessions.
- Platform role assignment is governed, separated, and audited.

## Tenant-safe relationship design

Tenant-owned tables carry organization_id. Use composite unique/FKs (e.g. (organization_id,id)) so project/domain and collection/entry relationships cannot cross tenants. Global User relations may use ordinary FK, but tenant queries/mutations always bind server-resolved organization context. Client IDs never establish ownership. The initial identity/tenant migration establishes the composite (organization_id,id) membership candidate key for future tenant-owned references.

## Index and retention guidance

Unique normalized email, organization slug, membership (organization_id,user_id), session/token verifier. Membership indexes by (user_id,state) and (organization_id,state,role). Session indexes by user/revocation and expiry. Support grants by tenant/status/expiry and requester/approver; access events by grant/time. Audit by tenant/time and actor/time. Expired sessions, tokens, challenges, and grants can be cleaned under retention policy; audit has separate retention and integrity requirements.

## Transaction and lifecycle rules

1. One-time controlled bootstrap creates organization and first OWNER; no
   universal production admin seed.
2. Invitation acceptance locks the invitation, validates digest, expiry, revocation, verified recipient, and organization state, then creates the matching membership and consumes the invitation atomically.
3. Suspend/remove denies immediately and triggers session/policy revalidation.
4. Ownership transfer atomically updates both sides and protects active-owner
   invariant.
5. Role changes, staff role changes, MFA factor transitions, token consumption,
   support approval/revocation are transactional.
6. Support grant is effective only after independent approval; each access
   checks state, expiry, tenant and scope.
7. Cross-tenant parent/child association is rejected by persistence constraints.

## Module ownership

- Identity & Access: User, BrowserSession, reset/verification tokens, MFA,
  challenge and step-up records.
- Organizations: Organization, OrganizationMembership, OrganizationInvitation.
- Platform Operations: staff identity/roles and support grant records.
- Audit: AuditEvent, querying and retention.

Modules own writes and repository abstractions; other modules consume public service contracts rather than directly writing another module's tables.

## Migration sequence

1. User, Organization, Membership, state enums, canonical identity/slug checks, tenant-safe keys, and deferred active-OWNER guard.
2. Invitations and single-use acceptance lifecycle (bootstrap and owner invariants are established in migration 1).
3. BrowserSession and reset/verification lifecycle.
4. MFA, recovery, challenges and step-up.
5. Platform staff identity and role assignments.
6. Support request/approval/grant/access events.
7. Audit, indexes, retention hooks, RLS/policy hardening.

Keep migrations small and pair them with constraint/concurrency tests.

## Verification required before Stage 2 completion

Test uniqueness and role-domain separation; cross-tenant composite FK rejection; active OWNER under concurrency; invitation/token single-use and expiry; session rotation/revocation/expiry; MFA lifecycle, recovery, challenge limits and purpose-bound step-up; platform MFA and role revalidation; support requester/approver separation, scope, expiry and immediate revocation; audit completeness and secret exclusion; fail-closed behavior for missing or unavailable security context.

## Implementation status and boundaries

The identity/tenant persistence sequence (PRs #10–#13) implements User, Organization, OrganizationMembership, invitations, domain-bound BrowserSession, PlatformStaffIdentity, and immutable platform role assignment history with PostgreSQL constraints and integration tests. Organization lifecycle services are implemented in PR #14. Identity token, email outbox, encryption, password hashing, and rate-limit persistence/services were implemented in PRs #15–#24. Authorization policy and session-principal resolution are implemented in PRs #26–#27; append-only security audit persistence and lifecycle/authorization decision auditing are implemented in PRs #28–#31. Platform role assignment/revocation governance is implemented in PR #32. Support-grant persistence (request, independent approval, grant, typed organization-metadata scope, revocation, and append-only access evidence) is implemented in PR #33. The internal lifecycle service and per-request read-only organization-metadata access enforcement are being implemented in PR #34; no HTTP adapters or public support-grant endpoints are included. Fresh MFA step-up remains a prerequisite before exposing approval or access endpoints. No public authentication endpoints, bootstrap credentials, billing runtime, or delivery credential implementation are included. This document is not evidence that later capabilities exist.
