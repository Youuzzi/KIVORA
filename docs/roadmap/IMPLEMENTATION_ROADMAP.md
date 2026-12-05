# KIVORA Implementation Roadmap

**Status:** Planned sequence. Scope and exit criteria may be refined as implementation evidence and risk reviews emerge.

## Delivery principles

- Establish secure boundaries before exposing public delivery.
- Build vertical slices that can be tested end to end.
- Keep documentation synchronized with code and API contracts.
- Do not claim a stage complete until its exit criteria have evidence.
- Parallelize independent work only where interfaces and dependencies are clear.

## Stage 0 — Product and engineering foundation

**Scope:** Product vision, architecture blueprint, security baseline, roadmap, ADR process, repository governance, and initial brand direction.

**Exit criteria:** Core product boundaries and technology direction documented; open decisions clearly marked; documentation review completed.

## Stage 1 — Repository and developer experience

**Scope:** Initialize pnpm workspace and TypeScript conventions; create NestJS API and Next.js management app; add local Docker Compose services; establish formatting, linting, unit tests, CI, environment examples, and contribution guidance.

**Exit criteria:** Clean frozen-lockfile install, formatting, lint, typecheck, production build, automated tests, and Prisma schema validation pass in CI; no secrets are committed; CI uses least privilege; runtime configuration fails fast on invalid values; process health is exposed and its limitations are documented. Database readiness remains pending until a database-backed health contract is implemented.

## Stage 2 — Identity, organizations, and authorization

**Scope:** User identity and authentication; organization/tenant lifecycle and membership; customer roles and permission policy; platform staff role boundary and support-grant design; audit events for sensitive identity/access operations.

**Current sequence:**

1. Accept identity, tenant membership, session, and trust-boundary architecture (ADR-0001).
2. Accept the authorization policy baseline: four customer roles and six separate platform roles, scoped support grants, MFA, and privileged-action boundaries (ADR-0002).
3. Propose the identity, tenant, membership, session, MFA, support-grant, and audit persistence model (PR #5 merged; accepted conceptual persistence model, not implementation).
4. Refine persistence security contracts: platform role assignment governance, domain-bound sessions, concurrent active-OWNER protection, exact read-only support scopes, MFA key protection, and AuthEvent/AuditEvent separation (PR #6 merged; accepted persistence security refinement).
5. Translate the persistence model into a relational blueprint: entity cardinalities, composite tenant keys/FKs, database constraints, transaction protocols, migration sequence, and verification matrix (PR #7 merged; accepted relational blueprint after ADR-0003 ratification).
6. Ratify the eight schema/security defaults against official PostgreSQL, Prisma ORM v6, W3C WebAuthn, and OWASP guidance (ADR-0003 in PR #9; approved 2026-12-01).
7. Implement the accepted relational schema in small dependency-ordered migrations, including custom PostgreSQL constraints/triggers and real-PostgreSQL tests. First increment: User, Organization, OrganizationMembership, canonical identity/slug checks, and deferred active-OWNER guard (PR #10 merged; PostgreSQL 16 CI green).
   Second increment: OrganizationInvitation, same-tenant active inviter FK, non-OWNER role constraint, token digest and pending-recipient uniqueness, verified-recipient acceptance guard, terminal-state protection, and concurrency tests (PR #11 merged; PostgreSQL 16 CI green).
   Third increment: PlatformStaffIdentity eligibility plus shared BrowserSession with immutable CUSTOMER/PLATFORM context, tenant/staff binding FKs, WebAuthn assurance for platform sessions, monotonic idle/absolute expiry, terminal revocation, and atomic single-successor rotation (PR #12 merged; PostgreSQL 16 CI green).
   Fourth increment: six-value PlatformRoleAssignment history, one-active-role partial unique index per staff identity, immutable assignment claims, terminal revocation, self-assignment prevention, active actor/target checks, and platform-session role requirement (PR #13 merged; PostgreSQL 16 CI green).
   Fifth increment: Prisma lifecycle provider/module plus internal organization bootstrap and atomic invitation-acceptance services with row locks, verified recipient matching, removed-membership reactivation, and concurrent single-use tests (PR #14 merged; PostgreSQL 16 CI green).
8. Implement authentication and membership lifecycle with negative tests.
   - First increment: separate email-verification and password-reset token tables, normalized-email snapshots, digest-only storage, expiry/consumption constraints, immutable claims, terminal single-use state, and PostgreSQL tests (PR #15 merged 2026-12-01; PostgreSQL 16 migration and integration CI green). No registration/login/recovery endpoints are exposed by this increment.
   - Second increment: encrypted transactional email outbox persistence with bounded delivery states, retry counters, worker leases, immutable message claims, terminal states, and PostgreSQL tests (PR #17 merged 2026-12-01; PostgreSQL 16 migration and integration CI green).
   - Third increment: AES-256-GCM application encryption core with nonce uniqueness, authenticated context binding, tamper detection, key-version rotation, and strict key-ring validation (PR #18 merged 2026-12-01; CI green).
   - Fourth increment: transactional EmailOutboxService that encrypts and inserts using the caller's Prisma transaction, allowlists templates, canonicalizes recipients, and verifies rollback atomicity (PR #19 merged 2026-12-01; CI green).
   - Fifth increment: internal email-verification and password-reset token issuance using 256-bit opaque tokens, digest-only persistence, encrypted outbox enqueue in the same transaction, expiry policies, and generic password-reset behavior (PR #20 merged 2026-12-01; CI green).
   - Sixth increment: internal atomic token consumption, email snapshot and expiry revalidation, email verification mutation, password-reset hasher port, all-session credential-reset revocation, and outstanding-token invalidation (PR #21 merged 2026-12-01; PostgreSQL integration CI green).
   - Seventh increment: production Argon2id password hashing and verification using hash-wasm WebAssembly, OWASP-minimum parameters, encoded-hash parameter bounds, and bounded concurrent memory use (PR #22 merged 2026-12-01; post-merge CI green).
   - Eighth increment: PostgreSQL-backed HMAC account/network rate limits for identity token issuance and consumption, atomic fixed-window counters, key rotation overlap, and concurrency tests (PR #23 merged 2026-12-01; post-merge CI green).
   - Ninth increment: explicit trusted-proxy CIDR configuration, canonical IPv4 /24 and IPv6 /64 client-network resolution, and bounded opportunistic expiry cleanup with SKIP LOCKED concurrency (PR #24 merged 2026-12-02; pre-merge and post-merge CI green). The resolver is exported for future HTTP adapters but is not yet wired to public request handlers.
   - Pending: KMS adapter, outbox worker/provider, public authentication endpoints, request-IP adapter integration, and full abuse monitoring.
9. Enforce authorization at service and persistence boundaries; add cross-tenant and entitlement-separation tests. First increment: internal customer/platform role policy evaluator with fail-closed domain, active-membership, tenant/resource, step-up, author-ownership, entitlement-denial, and platform-MFA checks (PR #26 merged 2026-12-02; pre-merge and post-merge CI green). Second increment: read-only session principal resolution for CUSTOMER and PLATFORM contexts, including current lifecycle, tenant/staff binding, active role assignment, expiry, revocation, and platform WebAuthn assurance checks (PR #27 merged 2026-12-02; pre-merge and post-merge CI green). Third increment: append-only security audit persistence with actor-domain integrity, scalar metadata allowlist, transaction-bound writes, and database-enforced update/delete/truncate rejection (PR #28 merged 2026-12-02; PostgreSQL CI green). Fourth increment: transactionally audit organization bootstrap and invitation acceptance, with rollback-on-audit-failure tests (PR #29 merged 2026-12-02; post-merge CI green). Fifth increment: audit email-verification/password-reset token issuance and successful consumption in the same transaction as token/outbox or identity/session mutations; assert actor/target/outcome metadata and rollback on audit-write failure (PR #30 merged 2026-12-02; pre-merge and post-merge CI green). Sixth increment: add a reusable audited authorization-decision wrapper for CUSTOMER and PLATFORM policy outcomes, record permission reason codes and actor/tenant context, and fail closed on audit persistence errors (PR #31 merged 2026-12-02; pre-merge and post-merge CI green). Seventh increment: enforce platform role assignment/revocation through an internal governance service restricted to current PLATFORM_OWNER authority, with row-lock revalidation, one active role per staff identity, separation of duties, final trust-root protection, atomic mutation audit, and PostgreSQL-backed tests (PR #32 merged 2026-12-02; pre-merge and post-merge CI green). Eighth increment: persist support-grant requests, independent approvals, short-lived grants, revocation, typed organization-metadata scope, and append-only access events with PostgreSQL constraints (PR #33 merged 2026-12-02; feature-branch CI green). Ninth increment: implement internal support-grant request/decision/cancellation/revocation services, current-role revalidation under row locks, audited per-request organization-metadata reads, and strict field projection; no HTTP endpoints are introduced (PR #34 merged 2026-12-02; pre-merge and post-merge CI green). Tenth increment: persist platform WebAuthn public credentials and session-bound, five-minute registration/authentication challenges; enforce immutable credential claims, monotonic counters, terminal revocation, and one-time challenge consumption with PostgreSQL guards and integration tests (PR #35 merged 2026-12-02; pre-merge and post-merge CI green). Eleventh increment: add server-side registration/assertion verification using pinned @simplewebauthn/server 14.1.0, required user verification, configured RP ID/origin allowlists, one-time challenge consumption, live session/role revalidation, credential counter updates, and redacted transactional security audit events (PR #36 merged 2026-12-03; pre-merge and post-merge CI green). Twelfth increment: bind WebAuthn challenges to closed support-grant purposes and canonical action digests; issue opaque two-minute one-time evidence; consume evidence atomically with request, approval/rejection, cancellation, revocation, and metadata-read operations; revalidate session/staff/role under row locks; and audit issuance, consumption, denial, and rollback behavior (PR #37; PostgreSQL migration, formatting, lint, typecheck, build, and workspace tests green). Next policy increment: ADR-0007 is accepted for one-time out-of-band trust-root bootstrap, official-document plus supervised-presence identity proofing, pre-designated independent human reviewers, 2-of-3 offline recovery custody, last-owner protection, one-shot controlled operator invocation with independent audit, and fail-closed WebAuthn abuse controls. Pending implementation: bootstrap state/coordinator, credential enrollment/revocation/recovery, WebAuthn-specific rate limits (numeric thresholds after threat modeling), operational runbooks and non-production rehearsal, support scopes for future content/media/project resources, public authentication/support endpoints, business-service adoption, and later business mutation audits. No real trust-root account or credential is created by ADR-0007.
10. Verify operational controls, recovery, revocation, and audit evidence.
11. Implement the CUSTOMER HTTP/session foundation: accept only the digest-backed CUSTOMER cookie, enforce exact Origin allowlisting for state-changing browser methods, attach a server-resolved CUSTOMER principal, issue password-authenticated sessions with account/network rate limits and transactional audit, and renew idle expiry with a bounded absolute lifetime. The guard, internal issuance service, idle renewal, internal rotation/logout lifecycle, and CUSTOMER login/session/rotation/logout HTTP endpoints are implemented. Controller DTO and exact-Origin checks, trusted request-network adaptation, secure cookie issuance/clearing, and authentication-route tests are in place. First audited service-layer adoption: read-only organization summary and bounded member-list endpoints derive tenant scope from the authenticated principal, enforce OWNER/ADMIN permissions, reject foreign-tenant cursors, and have PostgreSQL cross-tenant tests. Registration, recovery, browser-level E2E, organization mutation APIs, content/business-controller adoption, and broader authenticated workspace routes remain pending.
12. CUSTOMER WebAuthn persistence is merged in PR #61: user-global public credentials, CUSTOMER-session and membership-bound one-time challenges, purpose/action-bound step-up evidence, immutable claims, monotonic counters, terminal revocation, and database-enforced short expiry/replay protection.
13. Internal CUSTOMER step-up consumption service merged in PR #62: it locks and revalidates the active session/membership, verifies purpose/action binding and authorization policy, and consumes evidence with its audit event in the caller transaction. PR #64 adds an internal CUSTOMER WebAuthn verifier using the pinned SimpleWebAuthn library, explicit CUSTOMER RP/origin configuration, digest-only challenge matching, bounded responses, mandatory user verification, and normalized verified credential/assertion claims. The internal assertion orchestration service now issues session- and action-bound challenges, consumes them before verification, revalidates credential/session state, and issues one-time evidence. Credential enrollment, authenticated HTTP ceremony routes, and high-risk mutation adoption remain pending.

**Exit criteria:** Positive and negative auth/RBAC tests; cross-tenant access tests; session/recovery/rate-limit and MFA policies verified; support grants independently approved, scoped, expiring, revocable, and audited; no platform staff implicit unrestricted content access. Do not mark Stage 2 complete until implementation evidence covers every role and tenant boundary.

## Stage 3 — Website projects and domain verification

**Scope:** Project lifecycle and canonical domains; domain verification challenges and expiry; project-scoped delivery credential issuance, rotation, and revocation; integration diagnostics.

**Exit criteria:** Verification cannot be forged or reused outside policy; credentials are scoped, revocable, and not stored in plaintext; project ownership and tenant association are enforced.

## Stage 4 — Content authoring and publishing

**Scope:** Content schemas/collections and entries; drafts, revisions, validation, publishing and unpublishing; management UI authoring workflows; audit events and permission checks.

**Persistence and application-service foundations:** Tenant-scoped content types, entries, immutable revisions, composite tenant-safe foreign keys, sequential revision enforcement, schema-version binding, and database lifecycle constraints are implemented. Internal CUSTOMER application services now provide typed field-schema/content validation, session and membership revalidation under transaction locks, tenant-scoped CRUD/read paths, AUTHOR ownership boundaries, expected-revision saves, editorial review/publish/withdraw/archive transitions, and redacted audit events committed atomically with mutations. Schema updates use expected schema versions and are blocked once entries exist until an explicit migration workflow is designed. Content type archival requires all entries to be archived and no publication pointer to remain. See [CONTENT_AUTHORING_APPLICATION_SERVICES.md](../architecture/CONTENT_AUTHORING_APPLICATION_SERVICES.md). This still does not expose authenticated HTTP routes or make the management UI operational.

**HTTP API foundation:** Authenticated CUSTOMER content-type and entry routes, strict request DTOs, exact CUSTOMER session-cookie/Origin guard, tenant-scoped service delegation, and controller/DTO contract tests are implemented. The contract is documented in [CUSTOMER_CONTENT_HTTP_API.md](../architecture/CUSTOMER_CONTENT_HTTP_API.md). These are management APIs only, not public content delivery.

**Remaining gates:** Media field references and ownership/upload checks, explicit schema migration/version compatibility, frontend API integration, scheduled publishing/public delivery, content authoring abuse/rate-limit policy, and browser end-to-end editorial workflows.

**Exit criteria:** Only authorized users can edit/publish; state transitions are explicit and tested; tenant isolation holds across content operations.

## Stage 5 — Media and Content Delivery API

**Scope:** Secure media upload and metadata; published-only delivery endpoints; API documentation, caching policy, limits, and observability.

**Exit criteria:** Drafts and private fields cannot leak; upload validation and storage ownership are tested; public credentials cannot mutate management resources; cache invalidation and credential revocation are verified.

## Stage 6 — SDK and Integration Hub

**Scope:** JavaScript/TypeScript SDK; project onboarding and connection tests; schema/field mapping guidance; platform adapters only where supported and maintainable.

**Exit criteria:** Integration examples work against a deployed test environment; onboarding failures are actionable and observable; no claim of universal zero-code integration.

## Stage 7 — Plans and entitlements

**Scope:** Plan and quota model; entitlement evaluation independent from RBAC; usage measurement and customer-facing plan visibility; billing-provider decision via ADR before payment integration.

**Exit criteria:** Permission and entitlement checks are independently tested; quota boundaries and concurrency behavior are defined; payment integration does not compromise core content workflows.

## Stage 8 — Operational hardening and launch readiness

**Scope:** Full staged DevSecOps pipeline; DAST, dependency/container scans, SBOM and signing where feasible; backup/restore, monitoring, alerting, incident response; performance, accessibility, privacy, and operational runbooks.

**Exit criteria:** Security launch gate passed with evidence; restore exercise and incident workflow verified; production configuration and ownership reviewed; no unresolved critical/high findings without formal authorized risk acceptance.

## Roadmap change control

Changes to stage ordering, release gates, or security-critical scope should be documented in the relevant ADR or roadmap PR. A stage may be split into smaller milestones; avoid marking a stage complete based only on merged code.


### CUSTOMER workspace integration (frontend)

The authenticated CUSTOMER shell and first content-authoring flows are being integrated against the versioned API: login/session/logout, organization context, content type listing/creation, entry listing/creation/editing, immutable revision saves, and editorial transitions. This milestone is not complete until frontend CI build/typecheck/tests pass, browser-level coverage verifies cookie/origin behavior and tenant-denial states, and the post-merge main CI run is green. Media management, schema migrations after entries exist, public delivery, and scheduling remain separate milestones.


### CUSTOMER workspace integration verification

- [x] Authenticated workspace and authoring API adapters are connected in the web application.
- [x] Adapter-level tests cover cookie-only transport, no-store/redirect policy, login/session/context requests, content CRUD routing, and revision preconditions.
- [x] Real NestJS HTTP integration tests cover cookie-derived sessions, tenant context, content creation, revision history, AUTHOR ownership, cross-tenant denial, and logout revocation against PostgreSQL.
- [ ] Browser E2E coverage for login, session expiry/logout, role-based editorial flow, and cross-tenant denial.
- [ ] Deployed HTTPS, exact-Origin/CORS, secure-cookie, and reverse-proxy verification.
- [ ] Real customer acceptance testing with separate OWNER/EDITOR/AUTHOR accounts and two organizations.


### CUSTOMER content revision history

- [x] Tenant- and AUTHOR-owner-scoped revision history query with bounded pagination.
- [x] Entry detail response bounded to the current revision plus the published snapshot.
- [x] Authenticated editor history panel with metadata pagination and on-demand read-only historical snapshot preview.
- [ ] Browser E2E coverage for revision pagination, stale-write conflicts, and historical snapshot selection.
