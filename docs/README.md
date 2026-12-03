# KIVORA Engineering Documentation

This documentation is the shared product and engineering contract for KIVORA. Read it before changing architecture, security boundaries, public APIs, or integration behavior.

## Reading order

1. [Product vision](product/PRODUCT_VISION.md) — scope, users, use cases, and non-goals.
2. [Management experience](product/MANAGEMENT_EXPERIENCE.md) — Tenant Workspace and Platform Console boundaries, navigation, frontend/backend delivery contract, and UI delivery sequence.
3. [Platform Console foundation](product/PLATFORM_CONSOLE_FOUNDATION.md) — platform console information architecture, staff-role boundaries, support-access guardrails, and static preview scope.
4. [Architecture blueprint](architecture/ARCHITECTURE_BLUEPRINT.md) — system boundaries, modules, data ownership, and integration model.
5. [Security baseline](security/SECURITY_BASELINE.md) — threat assumptions, controls, and verification expectations.
6. [Authorization and permission model](security/AUTHORIZATION_PERMISSION_MODEL.md) — accepted customer-role grants, platform boundaries, support access, and enforcement contract.
7. [Stage 2 persistence model](architecture/STAGE_2_PERSISTENCE_MODEL.md) — accepted identity, tenant, session, MFA, support-grant, and audit persistence contract; implementation is staged.
8. [Stage 2 persistence review](architecture/STAGE_2_PERSISTENCE_REVIEW.md) — accepted session-domain, role governance, ownership concurrency, support scope, MFA key protection, and audit separation refinements.
9. [Stage 2.4 schema translation](architecture/STAGE_2_4_SCHEMA_TRANSLATION.md) — accepted relational entities, cardinalities, tenant-safe keys, constraints, transaction protocols, and verification matrix; implementation contract.
10. [Stage 2 schema decision review](architecture/STAGE_2_SCHEMA_DECISION_REVIEW.md) — accepted Stage 2 defaults for invitation/membership lifecycle, sessions, platform roles, owner invariants, support-scope integrity, MFA, audit, RLS, and Prisma ORM v6 migrations.
11. [Authentication token persistence](architecture/AUTHENTICATION_TOKEN_PERSISTENCE.md) — implemented schema proposal for digest-only, single-use email verification and password reset tokens; application workflows remain pending.
12. [Content authoring contract](architecture/CONTENT_AUTHORING_CONTRACT.md) — tenant-owned content types, entries, immutable revisions, editorial transitions, authorization, API semantics, and delivery gates; implementation remains pending.
13. [Implementation roadmap](roadmap/IMPLEMENTATION_ROADMAP.md) — staged delivery and exit criteria.
14. [Brand guidelines](brand/BRAND_GUIDELINES.md) — initial typography-led wordmark direction.
15. [Architecture decision records](decisions/README.md) — how consequential decisions are proposed and recorded.
16. [Platform bootstrap persistence](architecture/PLATFORM_BOOTSTRAP_PERSISTENCE.md) — implemented singleton state and digest-only, one-time bootstrap challenge persistence; ceremony orchestration remains pending.
17. [Platform bootstrap persistence verification](architecture/PLATFORM_BOOTSTRAP_PERSISTENCE_VERIFICATION.md) — PostgreSQL integration coverage for singleton, candidate binding, expiry, one-time consumption, and immutable history.
18. [Platform API client boundary](product/PLATFORM_API_CLIENT_BOUNDARY.md) — same-origin cookie-session client boundary for future Platform Console pages; authenticated endpoints remain pending.
19. [Engineering quality gates](engineering/QUALITY_GATES.md) — required CI checks, test baseline, and verification limits.
20. [CUSTOMER HTTP session boundary](architecture/CUSTOMER_HTTP_SESSION_BOUNDARY.md) — CUSTOMER login/session/rotation/logout endpoints, read-only tenant organization/member endpoints, secure cookie contract, exact Origin checks, audited OWNER/ADMIN permissions, bounded tenant-safe member pagination, trusted-network rate limiting, and remaining mutation/registration/recovery gates.
21. [CUSTOMER WebAuthn MFA and step-up persistence](architecture/CUSTOMER_WEBAUTHN_MFA_PERSISTENCE.md) — user-global public credential records, session/membership-bound challenges, purpose/action-bound one-time step-up evidence, transactional evidence consumption, database-enforced expiry/replay protection, and pending verification/HTTP workflows.

ADR-0007 is accepted as the policy for initial platform trust-root bootstrap and recovery. It does not itself create or authorize immediate creation of an account, credential, or recovery secret; implementation and operational rehearsal remain mandatory gates.

## Document status vocabulary

- **Proposed** — Under discussion; not an implementation contract yet.
- **Accepted** — Direction agreed; implementation may still be pending.
- **Planned** — Sequenced work; not implemented.
- **Implemented** — Code exists; verification may still be pending.
- **Verified** — Evidence-backed tests or operational checks passed.
- **Deprecated** — Superseded; retained for history.

A target-state document is not proof that the described capability exists.

## Governance

- Update relevant documentation in the same PR as behavior, API, schema, security, or operational changes.
- Keep product intent, architecture, and implementation status distinct.
- Record material cross-module or externally visible decisions as ADRs.
- Include migration, rollback, compatibility, and tenant-isolation implications where applicable.
- Prefer explicit contracts and examples over ambiguous prose.
- Never place secrets, real customer data, or production credentials in documentation.

## Current baseline

The initial repository bootstrap and engineering documentation are foundation work. No production-ready capability is implied until implementation and verification evidence are available.
