# Stage 2 — Schema Decision Review and Recommended Defaults

**Status:** Accepted recommendations — ratified as the Stage 2 schema decision baseline on 2026-12-01  
**Scope:** Resolve the open decisions in the Stage 2.4 relational blueprint before Prisma schema and migrations are implemented. This document does not authorize implementation.

## 1. Purpose and decision status

The Stage 2.4 blueprint translates ADR-0001 and ADR-0002 into candidate relational structures. A further review identified several choices that should be made explicit before implementation, including a few integrity details that are not yet precise enough to encode safely.

The product owner approved all eight recommendations on 2026-12-01. They are ratified as the Stage 2 schema decision baseline and are recorded in [ADR-0003](../decisions/ADR-0003-stage-2-schema-security-decisions.md). This acceptance authorizes detailed implementation planning; it does not mean any schema, migration, or runtime control is implemented or verified.

## 2. Invitation and membership lifecycle

### Accepted decision

Keep invitation and membership as separate records with distinct responsibilities:

- `OrganizationInvitation` represents a pending invitation addressed to a normalized email. It owns the invite role, token digest, expiry, revocation, inviter, and acceptance evidence.
- `OrganizationMembership` represents an established relationship between an existing global `User` and an `Organization`. It owns the current customer role and membership lifecycle.
- Accepting an invitation must atomically validate the token, resolve the verified global user, consume the invitation, and create or activate the unique membership.
- An invitation may exist before the recipient has a KIVORA User account. Do not create a membership row with a missing or synthetic User.
- If an already-member user receives an invitation, reject or explicitly reconcile it; do not create a second membership for the same (organization_id, user_id).
- Ordinary invitations cannot assign OWNER. Ownership transfer remains a separate re-authenticated workflow.

### Contract clarification

ADR-0001 currently lists INVITED as a membership lifecycle state. Recommended clarification: pending invitations are represented by `OrganizationInvitation`; a membership row is created or activated only after acceptance. Membership lifecycle then covers ACTIVE, SUSPENDED, and REMOVED. If product requirements later need pre-acceptance membership rows, they must reference a real User and a specific invitation, with one authoritative lifecycle source.

This avoids two competing records claiming different invitation states and preserves the unique membership constraint.

## 3. Browser session representation

### Recommended decision

Use one shared `BrowserSession` persistence model with an explicit `principal_domain` discriminator, rather than duplicating credential/session infrastructure:

- CUSTOMER session: `organization_id` is required and the server verifies an active membership for that organization on every authorization decision.
- PLATFORM session: `organization_id` must be NULL and the server verifies active `PlatformStaffIdentity` plus the required platform MFA assurance.
- Add a database CHECK constraint enforcing the discriminator/organization nullability combinations.
- A session belongs to exactly one domain for its entire lifetime. Never mutate CUSTOMER into PLATFORM or the reverse.
- Entering the other domain creates a new session after explicit context establishment and re-authentication. Use separate cookie names and host/path scopes where the deployment topology permits.
- Authentication and authorization context is never taken from a client-editable header, cookie field, or request body. The opaque cookie carries only a meaningless session secret; the server-side row determines its domain and context.
- Rotation after authentication and privilege changes atomically invalidates the previous verifier. Revocation and expiry are enforced server-side.

A shared table avoids duplicating token lifecycle and cleanup logic while the CHECK constraint and server policy keep trust domains separate. If a future platform deployment requires stronger physical separation, separate session tables can be reconsidered in a dedicated ADR without changing the global User identity.

## 4. Platform role cardinality and governance

### Recommended decision

For the initial release, enforce **at most one active platform role per PlatformStaffIdentity**. A staff member can hold a different role later, but the previous assignment must first be revoked and retained as history.

- Keep `PlatformRoleAssignment` append-oriented.
- Enforce a PostgreSQL partial unique index on `staff_identity_id` where `revoked_at IS NULL`, not merely on (staff_identity_id, role). The latter prevents duplicate copies of one role but still permits multiple different active roles.
- A new assignment requires an authorized PLATFORM_OWNER governance workflow, step-up authentication, separation-of-duties checks, and an audit event.
- Deny self-assignment and self-elevation. Record assigning and revoking actors explicitly.
- Do not encode a permanent singleton PLATFORM_OWNER constraint yet. The trust-root appointment and recovery procedure needs a separately reviewed governance policy, including how KIVORA avoids losing all platform-owner authority.

A compatibility matrix can be introduced later when an evidenced operational need exists. Absence of an approved combination remains deny.

## 5. Active OWNER invariant

### Recommended decision

Use both application transaction serialization and a database final-state guard:

1. Every owner-affecting operation starts a PostgreSQL transaction and locks the parent Organization row first with `SELECT ... FOR UPDATE`.
2. It re-reads organization lifecycle and active OWNER memberships after acquiring the lock.
3. It validates actor authority, then performs the complete transfer/demotion/removal atomically.
4. It verifies that an active organization has at least one active OWNER before commit.
5. Add a PostgreSQL `AFTER ROW` constraint trigger declared `DEFERRABLE INITIALLY DEFERRED` for the relevant Organization and OrganizationMembership changes. The trigger checks the final transaction state at commit and rejects an active organization with no active OWNER.
6. Bootstrap creates the organization and first active OWNER in one transaction. Archival/deletion semantics must explicitly define when the invariant no longer applies.

The trigger is a final-state guard, not a replacement for the parent-row lock. The lock serializes competing owner transitions; the deferred trigger protects against alternate write paths and programming mistakes.

PostgreSQL documents that constraint triggers are row-level AFTER triggers and can be deferred until transaction end. This matches the required final-state check, but implementation must prove correct coverage for INSERT, UPDATE, DELETE, bootstrap, archival, and multi-row transfer. Do not ship the trigger without real concurrent PostgreSQL tests.

## 6. Support grant scope integrity

### Recommended decision

Do not use a generic polymorphic `(resource_type, resource_id)` pair as the only persistence representation for security-sensitive support scope.

A generic resource ID cannot have a normal foreign key to several unrelated target tables, so the database cannot prove that the selected resource belongs to the grant's organization. A service lookup alone is weaker than the composite-FK standard adopted for tenant-owned data.

For the initial release:

- Keep `SupportGrantRequest`, `SupportGrantApproval`, and `SupportGrant` as distinct lifecycle records.
- Give each grant a unique reference to its approved request. Derive requester and approver from the request and approval rows instead of duplicating mutable actor/tenant values in multiple records.
- Model each supported resource type with a typed scope table (for example, content-entry scope, content-schema scope, media-metadata scope, and project-configuration scope). Each scope row carries organization_id and has composite foreign keys to both the grant and the exact tenant-owned resource.
- Introduce a new typed scope table only after its resource type and field-level redaction policy are reviewed.
- Keep the capability vocabulary closed and read-only. No wildcard, arbitrary query, generic export/download, mutation, credentials, authentication/recovery data, or secret access.
- Revalidate grant state, expiry, revocation, actor separation, platform assurance, tenant, exact resource, capability, and field redaction on every request.

If typed scope tables create unacceptable complexity, a shared tenant-resource registry can be evaluated, but it must have a proven lifecycle and composite-FK relationship to the underlying resource. A free-form polymorphic ID without referential-integrity proof is not the recommended baseline.

## 7. MFA assurance and factor lifecycle

### Recommended decision

- Make WebAuthn/passkeys the primary and phishing-resistant MFA method for platform staff. Require user verification and validate the user-verification result server-side.
- Require platform MFA before issuing an authorized PLATFORM session. High-risk platform actions and platform role changes require purpose-bound WebAuthn step-up.
- Permit TOTP only as a documented fallback for account continuity after explicit security review. TOTP is susceptible to phishing and must not silently satisfy the same assurance level as WebAuthn for the highest-risk platform governance actions.
- Do not use SMS as a platform privileged-access factor.
- Encourage at least two independently recoverable authenticators for platform staff; define a controlled recovery process that does not let ordinary support staff bypass platform MFA.
- Store WebAuthn credential IDs and public keys, never authenticator private keys.
- Encrypt TOTP shared secrets with envelope encryption. Keep the KMS/KEK outside PostgreSQL and persist only ciphertext plus key-version metadata.
- Recovery codes are high entropy, displayed once, stored only as one-way digests, rate-limited, and consumed atomically once. OTPs/challenges are short-lived, purpose-bound, single-use, attempt-limited, and never logged.

This recommendation is intentionally stricter for platform governance than for ordinary customer sign-in because platform staff operate across tenant boundaries. Customer OWNER/ADMIN step-up may support WebAuthn or an approved TOTP fallback, but the operation-specific assurance policy must be explicit.

## 8. Audit, retention, RLS, and migration strategy

### Audit and authentication events

- Keep `AuthEvent` and `AuditEvent` separate. AuthEvent may record anonymous pre-authentication attempts; AuditEvent must identify an authenticated customer/platform actor or an explicit system actor.
- Keep both append-oriented and exclude secrets, raw tokens, OTPs, recovery codes, private keys, and sensitive request/response bodies.
- Do not hardcode arbitrary retention periods in the schema. Approve a purpose-specific retention schedule, deletion/legal-hold rules, access controls, and export policy before production.
- Do not partition audit tables pre-emptively. Add partitioning only when measured event volume, query patterns, and retention operations justify it.

### Row-Level Security

Do not enable PostgreSQL RLS in the first identity migration solely as a checkbox. First establish and test transaction-local tenant context with the actual Prisma connection-pool behavior, ensure context is cleared on transaction completion/reuse, and use a least-privilege application database role. If adopted, test default-deny behavior and ensure application roles cannot bypass RLS through table ownership or BYPASSRLS privileges.

Composite tenant FKs, explicit tenant predicates, and service authorization remain mandatory whether or not RLS is adopted.

### Prisma ORM v6 migration boundary

The repository currently uses Prisma ORM v6.19.3 (lockfile-pinned; package range ^6.5.0). The v6 documentation states that partial indexes and triggers are not represented in Prisma Schema Language and must be added through customized migration SQL. Therefore:

- Keep ordinary entities, columns, relations, and supported indexes in Prisma schema.
- Generate draft migrations, then review and add partial unique indexes, deferred constraint triggers, and other unsupported PostgreSQL features in migration SQL.
- Commit the complete migration SQL and test it against a real PostgreSQL instance in CI.
- Do not assume Prisma schema validation proves the custom SQL constraints exist or work.
- Do not upgrade Prisma major versions as part of this design task.

## 9. Ratified decisions

The following eight decisions are accepted and binding for Stage 2 implementation unless superseded by a later ADR:

1. Invitation acceptance creates/activates membership; pending invitation remains a separate record and is not a membership row.
2. Shared BrowserSession with an immutable CUSTOMER/PLATFORM discriminator and domain-specific session issuance.
3. One active platform role per staff identity in the initial release.
4. Active OWNER protection uses organization-row locking plus a deferred PostgreSQL constraint trigger.
5. Support scopes use typed resource tables with tenant-safe composite foreign keys.
6. Platform staff use WebAuthn/passkeys as primary MFA; TOTP is a lower-assurance fallback and SMS is excluded.
7. Audit/auth retention is a separately approved policy; partitioning is deferred until justified.
8. RLS is deferred until tenant context and pooled-connection behavior are proven, while composite FKs and service checks remain mandatory.

## 10. Official references

- [W3C Web Authentication Level 3 Recommendation](https://www.w3.org/TR/webauthn-3/) — scoped public-key credentials, registration/authentication ceremonies, user verification, and authenticator behavior.
- [OWASP Multifactor Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) — phishing-resistant passkeys, OTP handling, factor replacement, recovery, and SMS risks.
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) — server-side session state, session rotation after privilege changes, idle/absolute expiry, and revocation.
- [PostgreSQL CREATE TRIGGER](https://www.postgresql.org/docs/current/sql-createtrigger.html) and [SET CONSTRAINTS](https://www.postgresql.org/docs/current/sql-set-constraints.html) — deferred constraint-trigger timing and transaction-end checks.
- [PostgreSQL Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html) — conditional and partial unique index semantics.
- [PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) — default-deny behavior, policy application, and owner/BYPASSRLS considerations.
- [Prisma ORM v6 — Unsupported database features](https://www.prisma.io/docs/orm/v6/prisma-migrate/workflows/unsupported-database-features) — customized migration SQL for partial indexes and triggers not expressible in Prisma Schema Language.
- [Prisma ORM v6 — Indexes](https://www.prisma.io/docs/orm/v6/prisma-schema/data-model/indexes) — v6 index feature support boundaries.

## 11. Implementation boundary

This review ratifies the design decisions but does not itself create Prisma models, SQL migrations, runtime services, API endpoints, UI, credentials, platform bootstrap accounts, or production key material. Implementation must follow the dependency sequence and verification matrix in the accepted schema blueprint. Stage 2 remains incomplete until implementation and verification evidence exist.
