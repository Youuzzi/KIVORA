# ADR-0003: Stage 2 Schema and Security Decisions

- **Status:** Accepted
- **Date:** 2026-12-01
- **Decision owners:** Product owner and engineering owner
- **Related documents:** [ADR-0001](ADR-0001-identity-tenant-membership-sessions.md), [ADR-0002](ADR-0002-customer-authorization-platform-governance.md), [Stage 2.4 schema translation](../architecture/STAGE_2_4_SCHEMA_TRANSLATION.md), [Schema decision review](../architecture/STAGE_2_SCHEMA_DECISION_REVIEW.md)

## Context

The Stage 2 persistence model and relational blueprint exposed security-critical choices that needed explicit resolution before implementation. The product owner reviewed and approved all eight recommendations in the Stage 2 schema decision review on 2026-12-01.

## Decision

Ratify the following eight decisions as the binding Stage 2 schema baseline:

1. **Invitation and membership lifecycle.** A pending `OrganizationInvitation` is a distinct record and may exist before the recipient has a KIVORA User. Acceptance atomically validates and consumes the invitation and creates or activates the unique membership for the verified User. Membership lifecycle is ACTIVE, SUSPENDED, or REMOVED; pending invitation is not a membership state. Ordinary invitations cannot assign OWNER; ownership transfer remains a separate re-authenticated workflow.

2. **Domain-bound browser sessions.** Use one shared `BrowserSession` persistence model with an immutable CUSTOMER/PLATFORM `principal_domain`. CUSTOMER requires a non-null organization context; PLATFORM requires a null organization context. Enforce legal combinations with a PostgreSQL CHECK constraint. A session never changes domain; switching domains requires fresh context validation, re-authentication, and issuance of a new session. Use separate cookie names and scopes where deployment topology permits.

3. **Platform role cardinality.** Initially allow at most one active platform role per `PlatformStaffIdentity`. Enforce this with a PostgreSQL partial unique index on `staff_identity_id WHERE revoked_at IS NULL`. Role changes revoke the previous assignment and create a new historical row through an authorized PLATFORM_OWNER governance flow with step-up and audit evidence. Do not add a permanent singleton PLATFORM_OWNER constraint until trust-root appointment and recovery governance is separately decided.

4. **Active OWNER integrity.** Every owner-affecting operation locks the parent Organization row first, re-reads state, validates authority, and applies the transition atomically. Add a PostgreSQL AFTER ROW constraint trigger, DEFERRABLE INITIALLY DEFERRED, to validate the final transaction state for active organizations. The trigger is a final-state guard, not a substitute for serialization. Cover bootstrap, transfer, demotion, removal, archival, deletion semantics, and concurrent transitions with real PostgreSQL tests.

5. **Support-scope integrity.** Do not rely solely on a polymorphic resource-type/resource-ID pair. Use resource-specific typed scope tables, each carrying organization_id and composite foreign keys to both the grant and exact tenant-owned resource. A grant uniquely references its approved request; requester, approver, and tenant are derived through request/approval relationships rather than duplicated mutable values. Capabilities remain a closed read-only allowlist; no wildcard, write, generic export/download, credentials, recovery data, or secrets. Exact resource and field-redaction policies must be specified before each resource type ships.

6. **Platform MFA assurance.** WebAuthn/passkeys are the primary platform-staff MFA method; user verification is required and validated server-side. High-risk governance actions require purpose-bound WebAuthn step-up. TOTP may be included only as an explicitly reviewed lower-assurance continuity fallback and cannot silently satisfy the strongest governance assurance. SMS is excluded for privileged platform access. Store WebAuthn public credential material only; encrypt TOTP secrets with envelope encryption; store recovery codes as one-way digests and consume once.

7. **Audit and retention.** Keep AuthEvent and AuditEvent separate and append-oriented; exclude secrets, raw tokens, OTPs, recovery codes, private keys, and sensitive request/response bodies. Do not hardcode arbitrary retention periods or pre-emptively partition audit tables. Approve purpose-specific retention, deletion/legal-hold, access, and export policies before production; partition only when measured volume and retention operations justify it.

8. **Row-Level Security sequencing.** Defer PostgreSQL RLS until transaction-local tenant context, Prisma connection-pool behavior, context cleanup, and least-privilege database roles are designed and tested. If introduced, test default-deny and table-owner/BYPASSRLS paths. Composite tenant foreign keys, explicit tenant predicates, and service authorization remain mandatory regardless of RLS.

## Implementation and verification consequences

- The accepted Stage 2.4 relational blueprint is the implementation contract for these decisions.
- Prisma ORM remains on the repository's pinned v6 line for this work. Features not expressible in Prisma Schema Language, including partial indexes and deferred constraint triggers, must be added through reviewed custom PostgreSQL migration SQL.
- Build migrations in dependency order and keep each change reviewable. Test SQL-only constraints against real PostgreSQL in CI; Prisma schema validation alone is insufficient.
- Add positive and negative tests for invitation replay/concurrency, domain mismatch, active-role uniqueness, owner-transfer concurrency, cross-tenant support-scope FKs, MFA assurance/recovery, audit secrecy, and RLS only if later adopted.
- This ADR accepts design decisions, not implementation status. No Stage 2 capability may be called implemented or verified without code and test evidence.
- Any change to these security boundaries requires a superseding ADR.

## References

- [W3C Web Authentication Level 3](https://www.w3.org/TR/webauthn-3/)
- [OWASP Multifactor Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [PostgreSQL CREATE TRIGGER](https://www.postgresql.org/docs/current/sql-createtrigger.html)
- [PostgreSQL SET CONSTRAINTS](https://www.postgresql.org/docs/current/sql-set-constraints.html)
- [PostgreSQL Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html)
- [PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [Prisma ORM v6 unsupported database features](https://www.prisma.io/docs/orm/v6/prisma-migrate/workflows/unsupported-database-features)
- [Prisma ORM v6 indexes](https://www.prisma.io/docs/orm/v6/prisma-schema/data-model/indexes)
