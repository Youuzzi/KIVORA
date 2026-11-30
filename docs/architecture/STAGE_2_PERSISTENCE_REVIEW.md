# Stage 2 Persistence Review — Security and Relational Design Decisions

**Status:** Proposed design refinement — review required before schema implementation  
**Related:** [ADR-0001](../decisions/ADR-0001-identity-tenant-membership-sessions.md), [ADR-0002](../decisions/ADR-0002-customer-authorization-platform-governance.md), [Stage 2 persistence model](STAGE_2_PERSISTENCE_MODEL.md)  
**Scope:** Resolve persistence-level ambiguities before producing Prisma models and PostgreSQL migrations. This document does not authorize runtime implementation.

## 1. Review outcome

The Stage 2.3 persistence proposal is directionally consistent with the accepted identity and authorization ADRs, but is not yet precise enough for direct schema translation. The following refinements are proposed:

1. Platform roles are separate, auditable assignments. Multiple active roles are possible only through an explicit compatibility policy and separation-of-duties checks.
2. Browser sessions carry an explicit security context. Customer and platform sessions are distinct authorization contexts even when they reference the same global User.
3. The active-OWNER invariant is protected by a serialized organization-level transition protocol and a database-level final-state guard where feasible.
4. Support grants use normalized, exact resource scopes and a fixed read-only capability allowlist. Wildcards and generic query/export capabilities are excluded.
5. MFA secrets use envelope encryption with keys managed outside the database; recovery codes are one-time digests.
6. AuthEvent and AuditEvent have separate purposes, schemas, access policies, and retention rules.

These are proposed refinements. They must be reconciled with the ADRs and approved before schema implementation.

## 2. Platform role assignment cardinality and governance

### Proposed model

- PlatformStaffIdentity remains a one-to-one eligibility record linked to the global User. It is not a second login identity and has no independent password.
- PlatformRoleAssignment is an append-oriented assignment record with staff identity, role, assigning actor, creation/effective time, revocation time, revoking actor, and reason/reference.
- A staff identity may hold multiple active platform roles only when the requested combination is explicitly allowed by a centrally maintained compatibility policy. Absence of an allow rule means deny.
- The same role cannot have duplicate active assignments for one staff identity. Revocation ends an assignment; a later grant creates a new history row rather than rewriting the old assignment.
- Platform role changes require an authorized PLATFORM_OWNER governance workflow, MFA step-up, separation-of-duties validation, and immutable audit evidence.

### Separation of duties

Role compatibility is not inferred from convenience or job title. Before assigning a role, policy evaluation checks whether the combination is explicitly permitted; whether it defeats support-grant requester/approver separation; whether it lets an actor approve their own privileged change; and whether it violates platform trust-root governance.

The initial implementation should prefer one active platform role per staff identity unless a concrete operational requirement justifies a second role and the compatibility matrix is approved. Do not silently grant all platform roles to one staff account.

### Persistence constraints

- Store role identifiers as a closed enum or constrained reference.
- Enforce at most one active assignment for each (platform_staff_identity_id, role) pair using a PostgreSQL partial unique index where revoked_at IS NULL. Prisma schema representation alone may not express this constraint.
- Preserve revoked assignment rows for audit and historical reconstruction.
- Assignment and revocation operations are transactional and audit the before/after role set without storing secrets.

## 3. Session security contexts

A global User is an authentication identity, not an authorization grant. Session state must identify which security domain is being entered.

### Proposed session contract

- BrowserSession stores the user reference, opaque token verifier, issued/last-seen timestamps, idle and absolute expiry, revocation state, rotation lineage, and a principal-domain discriminator.
- principal_domain is either CUSTOMER or PLATFORM. A platform session additionally requires an active PlatformStaffIdentity and successful platform MFA assurance. A customer session requires an active OrganizationMembership and an organization context.
- Customer sessions are bound to one selected organization at a time. Switching organizations is an explicit server-side context transition that revalidates active membership and permissions; it must not trust an organization ID supplied by the browser.
- Platform sessions never inherit customer membership authority. Customer sessions never inherit platform staff authority. Entering the other domain requires a separate context-establishment flow and a newly issued session or equivalent explicit re-authentication boundary.
- Every request resolves principal domain, actor, tenant (when customer), membership/staff lifecycle, and required assurance from server-side session state. Missing or inconsistent context fails closed.
- Platform MFA completion is required before a platform session becomes authorized. A customer session cannot be upgraded to a platform session by changing a client field or request header.
- Session rotation invalidates the prior verifier atomically. Concurrent use of a rotated or revoked token is rejected.

### Persistence implications

Use an explicit domain discriminator and database checks for legal combinations. For example, a CUSTOMER session must carry an organization context and a PLATFORM session must not carry a customer organization context. If the final schema makes separate CustomerSession and PlatformSession tables clearer and safer than a shared BrowserSession table, prefer separate tables over nullable columns with ambiguous meaning. This is a schema review decision, not a mandate to duplicate credential storage.

Support-grant access is an additional authorization condition evaluated on each request; it is never represented by changing the session tenant or actor identity.

## 4. Active OWNER invariant and concurrency

A service-level count followed by an update is unsafe: two concurrent transactions could each observe another active OWNER and both remove/demote one.

### Required transaction protocol

- Every owner-affecting operation locks the parent Organization row first using SELECT FOR UPDATE within the same database transaction.
- Under that lock, re-read active membership state, validate the target and actor, apply transfer/demotion/removal, and verify at least one active OWNER remains before commit.
- Ownership transfer changes old and new ownership in one transaction. The new OWNER must be eligible and active before the previous OWNER loses ownership.
- Organization creation and first-owner creation are atomic. A tenant cannot become active without its initial active OWNER.
- All owner-affecting code paths use the same lock ordering to avoid deadlocks. Retry only known serialization/deadlock failures with bounded retries; never convert uncertain outcomes into success.

### Database defense in depth

The schema/migration review must evaluate a PostgreSQL deferred constraint trigger (or equivalent database-enforced final-state guard) that rejects a committed active organization state with zero active OWNER memberships. It must account for bootstrap, organization archival/deletion, and multi-row ownership transfer. If a trigger is not adopted, document why and prove all writes are constrained to the single transactional application path.

The unique constraint for one membership per (organization_id, user_id) is separate from the at-least-one-owner invariant; it does not solve the latter.

### Required tests

Use concurrent PostgreSQL transactions to attempt competing owner demotion/removal/transfer operations. Assert exactly one valid transition succeeds or that the final committed state always retains an active OWNER. Include bootstrap and organization lifecycle cases.

## 5. Support grant scope and enforcement

Support grants remain read-only, independently approved, tenant-bound, short-lived, revocable, and checked on every access.

### Scope representation

- Model scope as normalized grant-resource rows, each binding a grant to one tenant-owned resource type and exact resource identifier, plus a closed read-only capability.
- The capability vocabulary is an allowlist such as CONTENT_ENTRY_READ, CONTENT_SCHEMA_READ, MEDIA_METADATA_READ, and PROJECT_CONFIGURATION_READ, only where each resource type has a reviewed redaction policy.
- No wildcard tenant/resource scope, arbitrary SQL/query capability, generic export/download capability, mutation capability, credential reveal, authentication/recovery data access, or access to secrets.
- Every resource lookup is tenant-scoped and verifies the resource belongs to the grant organization. A grant resource ID is not authority by itself.
- Each request verifies grant state, expiry, revocation, tenant, exact resource, capability, requester/approver separation, platform session assurance, and actor attribution.
- Responses redact fields not explicitly approved for support visibility. Read-only does not mean unrestricted disclosure.

### Lifecycle

- Requester and approver are distinct staff identities, not merely distinct sessions.
- Request and approval require platform MFA; approval additionally requires step-up.
- Default expiry remains 30 minutes and maximum expiry remains 60 minutes, per ADR-0002.
- Approval materializes the grant only after all policy checks pass. Revocation is immediate and terminal; renewal requires a new request and approval.
- Access events record actual actor, tenant, grant, resource, capability, outcome, timestamp, and correlation ID. They must not copy returned customer content into audit logs.

### Required tests

Deny self-approval, wrong tenant, wrong resource, unsupported capability, expired/revoked grant, platform session without MFA, attempted write, wildcard scope, and unredacted sensitive fields. Verify grant revocation takes effect on the next request.

## 6. MFA secret protection and recovery

### Factor policy

- MFA factors belong to the global User identity but assurance is evaluated in the active security domain. Platform access requires an enrolled and verified platform-eligible factor before platform session authorization.
- Prefer WebAuthn/passkeys as the phishing-resistant factor. TOTP may be supported as a fallback after explicit product/security review. SMS is not an approved factor for privileged platform access.
- Factor enrollment, verification, replacement, removal, recovery, and step-up are separate state transitions. Factor replacement/removal for platform staff requires stronger re-authentication and an auditable recovery process.
- Step-up evidence is purpose-bound, session-bound, short-lived, single-use where the operation requires it, and checked by the service handling the protected action. A generic recent-MFA boolean is insufficient.

### Secret storage

- TOTP shared secrets and other confidential factor material are encrypted at the application boundary using envelope encryption.
- Data-encryption keys are not stored beside ciphertext in PostgreSQL. Use a managed KMS or separately controlled key-encryption key; record key version/identifier for rotation.
- Never log factor secrets, OTP values, recovery codes, challenge verifiers, or raw assertions.
- Recovery codes are generated with high entropy, displayed once, stored only as salted one-way digests, and consumed atomically once. Recovery use triggers notification and audit evidence.
- WebAuthn public keys and credential IDs are not passwords; store only protocol-required public credential material, unique credential identifiers, sign-counter/backup metadata where supported, and lifecycle state. Never store private authenticator keys.

### Required tests

Cover enrollment proof, factor replay, challenge expiry/attempt limits, purpose mismatch, session mismatch, recovery-code single use, factor replacement, key-version rotation, and denial of platform access without required MFA.

## 7. AuthEvent versus AuditEvent

The two records serve different purposes and must not become duplicate, loosely defined event tables.

| Dimension | AuthEvent                                                                                      | AuditEvent                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Purpose   | Authentication and account-security telemetry                                                  | Attributable record of security-sensitive and business/administrative actions                                  |
| Examples  | Login success/failure, reset requested/consumed, MFA challenge outcome, session issued/revoked | Role assignment, ownership transfer, membership change, support grant approval/use/revocation, content publish |
| Actor     | User/account and authentication attempt context; may be anonymous before login                 | Authenticated actor with customer/platform domain, or explicit system actor                                    |
| Target    | Account/session/factor/auth workflow                                                           | Organization or business resource, action target, governance object                                            |
| Outcome   | Authentication/security outcome                                                                | Action outcome and change metadata                                                                             |
| Access    | Restricted security/identity operators; aggregated telemetry where appropriate                 | Tenant-scoped for customer audit; platform-governed for platform audit                                         |
| Retention | Shorter, purpose-limited security telemetry schedule                                           | Separate business/compliance schedule with integrity and legal-hold policy                                     |

### Shared requirements

- Both are append-only from application behavior and deny ordinary update/delete paths.
- Neither stores passwords, raw tokens, session secrets, OTPs, recovery codes, MFA secrets, private keys, or full sensitive request/response bodies.
- Both use stable event names, timestamps, correlation IDs, actor/target references where known, outcome, and safe metadata.
- AuthEvent may record pre-authentication attempts without a verified actor; AuditEvent must identify the authenticated principal or an explicitly declared system actor.
- A privileged operation may emit an AuthEvent for step-up/authentication evidence and an AuditEvent for the business action. Correlation IDs link them; they are not interchangeable.
- Retention, access, export, deletion/legal hold, and tamper-evidence requirements must be defined separately before production.

## 8. Schema translation checklist

Before creating Prisma models or migrations, the implementation design must specify:

- Exact enums and lifecycle transitions for users, organizations, memberships, invitations, platform staff, assignments, sessions, factors, challenges, grants, and audit events.
- Whether BrowserSession is shared with a domain discriminator or split into customer/platform session tables.
- Partial unique indexes and check constraints not fully expressible in Prisma schema.
- Tenant composite unique keys and composite foreign keys for every tenant-owned parent/child relation.
- The Organization row-lock protocol and database final-state OWNER guard.
- Platform role compatibility and separation-of-duties matrix.
- Exact support resource/capability allowlist and field-redaction policy.
- KMS/envelope-encryption boundary and key rotation behavior.
- AuthEvent/AuditEvent retention, access, and integrity controls.
- PostgreSQL migration, rollback/forward-fix, concurrency, and negative authorization tests.

## 9. Out of scope

This review does not create Prisma models, SQL migrations, runtime services, API endpoints, UI, credentials, platform bootstrap accounts, or production key material. It does not mark Stage 2 complete. Those tasks require approval of the persistence contract and a separate implementation plan.
