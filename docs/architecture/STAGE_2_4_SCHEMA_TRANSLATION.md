# Stage 2.4 — Relational Schema Translation Blueprint

**Status:** Accepted schema contract — implementation may proceed in sequenced, reviewable increments  
**Related:** [ADR-0001](../decisions/ADR-0001-identity-tenant-membership-sessions.md), [ADR-0002](../decisions/ADR-0002-customer-authorization-platform-governance.md), [Persistence model](STAGE_2_PERSISTENCE_MODEL.md), [Persistence security review](STAGE_2_PERSISTENCE_REVIEW.md)

## 1. Purpose and non-goals

Translate the accepted identity, tenant, and authorization decisions into a reviewable PostgreSQL relational blueprint before Prisma models or migrations are authored. This document defines candidate entities, cardinalities, key strategy, invariants, and migration/test sequencing.

The security-critical decisions listed in ADR-0003 are ratified. This blueprint is the accepted design contract for detailed schema implementation. Acceptance does not mean any Prisma model, SQL migration, runtime service, endpoint, UI, credential, or production bootstrap exists or is verified. Non-security implementation details may be refined in implementation PRs without weakening these invariants.

## 2. Relational design principles

1. A global User is an authentication identity; membership and platform staff records grant separate domain eligibility.
2. Every tenant-owned row carries organization_id. Tenant ownership is enforced by composite keys and foreign keys, not application convention alone.
3. Tenant context is resolved from a verified server-side principal. A client-supplied identifier is only a selector.
4. Lifecycle transitions are explicit and transactional. Revocation/disablement must take effect on the next authorization decision.
5. Security-sensitive history is append-oriented. Mutable current-state rows do not replace assignment, approval, or audit history.
6. Constraints that Prisma cannot fully express are added through reviewed SQL migrations and tested against PostgreSQL.
7. No secrets, raw bearer tokens, OTPs, recovery codes, private keys, or encryption keys are persisted in plaintext.

## 3. Candidate entity catalogue and cardinalities

Cardinality notation: 1 — exactly one; 0..1 — optional one; 0..N — zero or many; 1..N — one or many.

- **User** — OrganizationMembership: User 1 : 0..N memberships
- **Organization** — OrganizationMembership: Organization 1 : 0..N memberships; active organization requires 1..N active OWNER memberships
- **Organization** — OrganizationInvitation: Organization 1 : 0..N invitations
- **User** — OrganizationInvitation (inviter): User 1 : 0..N invitations
- **User** — BrowserSession: User 1 : 0..N sessions
- **User** — MfaFactor: User 1 : 0..N factors
- **User** — MfaRecoveryCode: User 1 : 0..N recovery-code digests
- **User** — MfaChallenge: User 1 : 0..N challenges
- **User** — PlatformStaffIdentity: User 1 : 0..1 staff identity
- **PlatformStaffIdentity** — PlatformRoleAssignment: Staff identity 1 : 0..N historical assignments
- **PlatformStaffIdentity** — SupportGrantRequest: Staff identity 1 : 0..N requests
- **PlatformStaffIdentity** — SupportGrantApproval: Staff identity 1 : 0..N approvals
- **SupportGrantRequest** — SupportGrantApproval: Request 1 : 0..1 terminal approval decision in the initial workflow
- **SupportGrantRequest** — SupportGrant: Request 1 : 0..1 materialized grant
- **SupportGrant** — typed support scope: Grant 1 : 1..N exact resource/capability rows, stored in resource-specific scope tables
- **SupportGrant** — SupportGrantAccessEvent: Grant 1 : 0..N access events
- **Organization** — tenant-owned resource: Organization 1 : 0..N resources, each resource belongs to exactly one organization
- **Organization** — AuditEvent: Organization 1 : 0..N tenant audit events; platform events may have no organization
- **User** — AuthEvent: User 1 : 0..N events; each AuthEvent may have 0..1 resolved User because pre-authentication attempts can be anonymous

The catalogue is intentionally conceptual. It does not settle every optionality or retention choice.

## 4. Proposed logical records

### 4.1 User and Organization

**User**

- Primary key: opaque UUID.
- Candidate attributes: normalized_email (unique), email_verified_at, password_hash (nullable only for explicitly supported authentication modes), lifecycle_state, created_at, updated_at.
- Password hashes use the accepted Argon2id policy. Do not include plaintext credentials or reusable verification tokens.

**Organization**

- Primary key: opaque UUID.
- Candidate attributes: stable slug (unique), display_name, lifecycle_state, created_at, updated_at, archived_at.
- Organization lifecycle must distinguish active, suspended, and archived semantics. An archived organization is not an active tenant and must not be used to bypass the active-OWNER invariant.

### 4.2 OrganizationMembership

- Primary key: opaque UUID.
- Required organization_id and user_id.
- Candidate attributes: role (OWNER, ADMIN, EDITOR, AUTHOR), state (ACTIVE, SUSPENDED, REMOVED), created_at, updated_at, activated_at, removed_at. Pending invitations are represented by OrganizationInvitation; a membership is created or activated only after invitation acceptance. This follows the accepted clarification in ADR-0003 and supersedes the earlier invited-membership wording in ADR-0001.
- Unique constraint: (organization_id, user_id). A person has at most one current membership row per organization; role/state changes update that membership while audit history records transitions.
- Composite candidate key: (organization_id, id), required as the referenced key for tenant-owned relationships.
- A membership can only be ACTIVE if its user is eligible and organization lifecycle permits access.

Ownership is represented by the membership role, not a global User flag. Transfer and owner-removal transitions are governed by the serialized protocol in Section 7.

### 4.3 OrganizationInvitation

- Primary key: opaque UUID; organization_id is mandatory.
- Candidate attributes: normalized_recipient_email, invited_role (ADMIN/EDITOR/AUTHOR only for ordinary invitations), token_digest, expires_at, accepted_at, revoked_at, inviter_user_id, created_at. The inviter must be an active membership in the same active organization at invitation creation.
- A pending invitation may exist before the recipient has a global User. Acceptance requires a matching ACTIVE User with a verified email and an ACTIVE membership carrying the invited role; the membership and accepted_at transition commit atomically.
- Never invite OWNER through the ordinary invitation path. Ownership transfer is a separate re-authenticated workflow.
- Store only a digest of a high-entropy token (64 lowercase hexadecimal characters for SHA-256); never persist the raw token. Acceptance locks the invitation, checks digest, expiry, revocation, verified recipient and organization state, creates/activates the membership, and marks accepted in one transaction.
- Enforce one pending invitation per (organization_id, normalized_recipient_email) with a partial unique index while accepted_at and revoked_at are null. Expired pending invitations must be revoked before replacement; derive PENDING/ACCEPTED/REVOKED/EXPIRED from timestamps rather than storing a mutable status column. Invitation claims and expiry are immutable; accepted/revoked timestamps are terminal and cannot be rewritten.
- A deferred PostgreSQL constraint trigger rejects accepted invitations without the matching verified active membership. Prisma ORM v6 custom migration SQL and real-PostgreSQL tests are required.

### 4.4 BrowserSession

Implemented persistence fields: id, user_id, principal_domain (CUSTOMER/PLATFORM), organization_id for CUSTOMER only, platform_staff_identity_id for PLATFORM only, token_digest, created_at, last_seen_at, idle_expires_at, absolute_expires_at, revoked_at, revocation_reason, rotated_from_session_id, assurance_level, and assurance_at.

- CUSTOMER context requires an active OrganizationMembership in an active organization. A composite (organization_id,user_id) FK and insert-time trigger enforce the tenant/user binding and active membership.
- PLATFORM context requires an active PlatformStaffIdentity, null organization context, and MFA_WEBAUTHN assurance. A composite (platform_staff_identity_id,user_id) FK binds the staff identity to the session user. Role authorization remains a request-time check and is added with platform role assignments.
- A user may have several sessions, but each session has exactly one immutable domain context. Switching domains requires fresh validation, re-authentication, and a new session.
- Persist only a SHA-256 digest of the high-entropy session token. Token digest, identity/domain/tenant, assurance, absolute expiry, and rotation predecessor are immutable.
- Idle expiry and last-seen timestamps are monotonic; idle expiry cannot exceed absolute expiry. Revocation is terminal and its reason is paired with revoked_at.
- Rotation is atomic: the predecessor is revoked with reason ROTATED and exactly one matching successor is created. Deferred PostgreSQL triggers reject a rotated predecessor without a successor; a unique predecessor index prevents double consumption.
- The shared-table decision is fixed for the initial release. Separate cookie names/scopes remain deployment configuration, not a database column.

### 4.5 PlatformStaffIdentity and PlatformRoleAssignment

**PlatformStaffIdentity**

- One-to-one with User through a unique user_id FK.
- Candidate lifecycle: INVITED, ACTIVE, SUSPENDED, DISABLED (final states to be ratified).
- Eligibility record only; no independent password or duplicate login identity.

**PlatformRoleAssignment**

- Append-oriented history with staff_identity_id, role, assigned_by_staff_identity_id, assigned_at, effective_at, revoked_by_staff_identity_id, revoked_at, and required reason fields.
- Role enum is closed to the six accepted identifiers. A staff identity can have at most one active role, enforced by a partial unique index on (staff_identity_id) WHERE revoked_at IS NULL. A per-(staff_identity_id, role) index is insufficient. This requires Prisma ORM v6 custom migration SQL.
- No global singleton PLATFORM_OWNER constraint is introduced until trust-root appointment/recovery governance is separately decided. Multiple owner assignments are therefore structurally possible, but assignment policy remains governed.
- Database constraints prevent self-assignment, require active target/actor identities, make assignment claims immutable, and make revocation terminal. Role changes revoke the prior row and create a new row atomically. Revoking a role or suspending/disabling its staff identity immediately revokes that identity's active PLATFORM BrowserSessions.
- The authorization service must enforce that only an active PLATFORM_OWNER can assign/revoke roles, require WebAuthn step-up for governance actions, and record audit evidence. The persistence trigger verifies active actor identity but is not a substitute for this service authorization check.
- PLATFORM BrowserSession creation additionally requires an effective active role assignment. A staff identity without a role cannot establish a platform session.

### 4.6 MFA, recovery, and step-up

**MfaFactor**

- User-owned factor metadata: factor_type, lifecycle_state, created_at, verified_at, last_used_at, disabled_at, key_version, encrypted_secret (only for factors that require confidential shared material).
- WebAuthn credential public key and credential identifier are public protocol material, not a private key. Unique credential identifier constraints are required.
- Secret ciphertext and key identifier/version may be stored; the KMS/KEK itself must remain outside PostgreSQL.

**MfaRecoveryCode**

- User-owned salted one-way digest, created_at, consumed_at, revoked_at. Each code can be consumed once, atomically. Plaintext is shown once only.

**MfaChallenge**

- User/session binding, purpose, challenge verifier, issued_at, expires_at, consumed_at, failed_attempt_count, and terminal status. Challenge values are single-use and purpose-bound.

**StepUpEvent**

- Evidence references user, session, purpose/action, method, verified_at, expires_at, consumed_at, and correlation ID. It is not a reusable global recent-MFA flag.
- Sensitive operations must verify the exact purpose, actor, session, and validity window.

### 4.7 Support access

Use separate records to preserve request, approval, grant, scope, and access history:

- **SupportGrantRequest:** requester staff identity, tenant organization, case/reason reference, requested expiry, status, created_at.
- **SupportGrantApproval:** request, approver staff identity, decision, decided_at, reason. Requester and approver must be distinct staff identities.
- **SupportGrant:** unique reference to the approved request, effective_at, expires_at, revoked_at, revoker, and correlation ID. Requester, approver, and tenant should be derived from the linked request/approval rather than duplicated as mutable values.
- **Typed support scope records:** one scope table per supported resource type, carrying organization_id, grant_id, exact resource_id, and capability. Each scope row must have composite foreign keys to both the grant and the tenant-owned resource. Do not implement a generic polymorphic resource_type/resource_id pair as the only integrity mechanism; PostgreSQL cannot enforce one ordinary FK to several unrelated resource tables.
- **SupportGrantAccessEvent:** grant, actual actor, tenant, resource, capability, outcome, timestamp, correlation ID. Do not copy customer content into the event.

The capability vocabulary must be a closed allowlist approved alongside field-level redaction rules. A grant is not effective until approval and all policy checks pass. Expiry defaults to 30 minutes and cannot exceed 60 minutes under ADR-0002. Revocation is terminal and checked on every request.

### 4.8 AuthEvent and AuditEvent

**AuthEvent** captures authentication/security telemetry, including pre-auth attempts. It may have a nullable resolved user reference and safe account/attempt context. Keep access restricted and retention purpose-limited.

**AuditEvent** records attributable customer/platform/system actions: actor domain and identity, optional organization, action, target type/id, outcome, timestamp, correlation ID, and safe before/after metadata. Tenant audit reads are organization-scoped; platform audit reads use platform policy.

Both are append-oriented and exclude secrets, raw tokens, OTPs, recovery codes, private keys, and sensitive request/response bodies. They have distinct access and retention policies.

## 5. Tenant-safe key and foreign-key strategy

For every tenant-owned table:

1. Include non-null organization_id.
2. Define primary key id and a composite UNIQUE (organization_id, id) candidate key.
3. For a child referencing a tenant-owned parent, store both organization_id and parent_id and define FOREIGN KEY (organization_id, parent_id) REFERENCES parent (organization_id, id).
4. Avoid a bare parent_id FK where it could permit cross-tenant association.
5. Index common tenant predicates with leading organization_id where query plans justify it.

Global identity references (such as membership.user_id) may use ordinary FKs because User is intentionally cross-tenant. They must not be used as a substitute for membership authorization.

Example conceptual relationship:

`ContentEntry(organization_id, collection_id)` references `ContentCollection(organization_id, id)`. A collection ID from another tenant therefore cannot satisfy the FK even if the identifier is known.

PostgreSQL Row-Level Security is deferred until transaction-local tenant context and Prisma connection-pool reuse are designed and tested. If adopted, use a least-privilege application database role and test default-deny behavior plus table-owner/BYPASSRLS bypass paths. RLS does not replace service authorization, composite FKs, or explicit tenant predicates.

## 6. Constraint and index review checklist

- **User:** Unique normalized email; valid lifecycle values
- **Organization:** Unique stable slug; valid lifecycle values
- **Membership:** Unique (organization_id, user_id); role/state checks; composite UNIQUE (organization_id, id)
- **Invitation:** Unique token digest; expiry after creation; non-owner invited role
- **Session:** Unique verifier digest; expiry ordering; domain/organization nullability check; rotation self-reference rules
- **Platform staff:** Unique user_id; closed lifecycle
- **Role assignment:** Partial unique active (staff_identity_id) WHERE revoked_at IS NULL; closed role enum; revocation fields consistent
- **MFA recovery:** Unique digest; consumed at most once
- **MFA challenge:** Expiry after issue; bounded attempt count; single-use consumption
- **Support approval:** One terminal approval decision per request in initial model; requester != approver
- **Support grant:** Expiry after effective time; maximum duration <= 60 minutes; revocation terminal
- **Support scope:** Exact resource/capability tuple unique; no wildcard capability
- **Tenant relations:** Composite tenant FKs on every tenant-owned parent/child link
- **Audit:** Append-only permissions and separate retention/access controls

Check constraints should encode row-local invariants. Cross-row invariants (especially at least one active OWNER) require the transaction protocol and database final-state guard analysis in Section 7. Do not pretend a simple CHECK constraint can count other rows.

Repository baseline: Prisma ORM v6.19.3 (lockfile-pinned; package range ^6.5.0). Partial indexes and triggers are not represented in Prisma Schema Language in this version and must be added through reviewed custom migration SQL. Deferred constraint triggers and other PostgreSQL-specific constructs must be covered by migration tests. Prisma schema validation alone is not evidence that these SQL constraints exist or work. Do not assume Prisma ORM v7 behavior or upgrade the major version as part of this design.

## 7. Transaction protocols

### 7.1 Active OWNER invariant

Every owner-affecting operation must:

1. Begin a database transaction.
2. Lock the parent Organization row using SELECT FOR UPDATE.
3. Re-read organization lifecycle and active memberships after acquiring the lock.
4. Validate actor authority, target membership, and proposed transition.
5. Apply transfer/demotion/removal atomically.
6. Verify final state retains at least one active OWNER for an active organization.
7. Commit only after the invariant holds.

All code paths use the same lock ordering. Bootstrap creates the organization and first active OWNER in one transaction. Transfer activates the new OWNER before the old OWNER is demoted. Bounded retries apply only to recognized serialization/deadlock failures.

The accepted baseline requires a deferred PostgreSQL constraint trigger that validates final committed state, in addition to parent-row locking. The migration must define behavior for organization archival/deletion and multi-row transfers. Add real concurrent PostgreSQL tests; mocked repository tests are insufficient evidence.

### 7.2 Single-use and revocation transitions

Invitation acceptance, password reset, email verification, recovery-code use, MFA challenge consumption, session rotation, support approval, and support revocation must use atomic conditional updates or row locks so two concurrent requests cannot both consume the same one-time artifact.

A successful response is returned only after the transaction commits. A retry after an uncertain commit must re-read persisted state and must not repeat the protected transition.

### 7.3 Support grant authorization

Each supported request independently checks the grant state and expiry, requester/approver separation, active staff identities, platform session assurance, exact tenant/resource/capability match, and field redaction. Revocation must affect the next authorization check; do not rely on a long-lived cached grant decision.

## 8. Migration and deployment sequencing

The following is a dependency proposal, not a migration script:

1. **Identity and tenant core:** User, Organization, OrganizationMembership, closed enums, normalized unique keys, composite candidate keys.
2. **Organization lifecycle and invitations:** invitations, token digest, single-use transaction, initial-owner bootstrap protocol, owner invariant guard.
3. **Sessions and recovery:** domain-bound BrowserSession, PlatformStaffIdentity eligibility, immutable principal context, idle/absolute expiry, revocation and rotation integrity. Password reset and email-verification token records follow separately.
4. **MFA:** factors, challenges, recovery codes, step-up evidence, encrypted-secret key-version metadata.
5. **Platform governance:** staff identity, append-oriented role assignments, compatibility policy representation and constraints.
6. **Support workflow:** request, approval, grant, normalized exact scope, access events.
7. **Audit and hardening:** AuthEvent/AuditEvent, append-only permissions, retention hooks, optional RLS after threat review.

Each migration must be small, deterministic, forward-only by default, and safe to run against an empty PostgreSQL database in CI. Destructive rollback is not assumed; document forward-fix and recovery strategy. Do not seed a universal platform administrator.

## 9. Required verification matrix

- **Tenant FK integrity:** PostgreSQL test rejects cross-tenant parent/child association
- **Membership:** Unique membership and invalid role/state combinations rejected
- **Active OWNER:** Concurrent demotion/removal/transfer tests preserve at least one active OWNER
- **Invitation:** Expiry, digest mismatch, replay, and concurrent double-acceptance denied
- **Sessions:** CUSTOMER/PLATFORM context mismatch, inactive membership/staff, missing platform WebAuthn assurance, rotation race, revoked/expired token, and monotonic expiry behavior denied
- **Platform roles:** Duplicate active role denied; unapproved combinations denied; role revocation takes effect
- **MFA:** Challenge replay/expiry/purpose mismatch, recovery single-use, factor lifecycle, key rotation tested
- **Support:** Self-approval, wrong tenant/resource, wildcard, unsupported capability, expired/revoked grant, write attempt and unredacted field denied
- **Audit:** Sensitive transitions attributable; append-only behavior; secrets excluded
- **Migration:** Fresh database migrate/validate; constraints exist in PostgreSQL; supported forward-fix documented

Tests must include service-level negative authorization cases and persistence-level constraint failures. Prisma schema validation alone is not evidence that SQL-only constraints work.

## 10. Ratified schema decisions

The eight security-critical decisions are accepted in ADR-0003: separate invitation and membership lifecycles; shared domain-bound BrowserSession; at most one active platform role per staff identity; organization-row locking plus a deferred OWNER constraint trigger; typed tenant-safe support scopes; WebAuthn-first platform MFA with TOTP fallback subject to security review and no SMS; separately approved audit retention with no premature partitioning; and deferred RLS pending proven tenant context and pooled-connection behavior.

The exact support resource/capability allowlist, field-level redaction matrix, operational retention schedule, and deployment-specific cookie topology remain implementation-level specifications. They must be documented and reviewed before the affected capability ships; they must not weaken the ratified invariants.

## 11. Explicitly out of scope

No Prisma models, SQL migrations, runtime services, controllers, endpoints, management UI, production credentials, platform bootstrap account, billing implementation, delivery credentials, or production key material. This blueprint is not evidence of implementation and does not mark Stage 2 complete.
