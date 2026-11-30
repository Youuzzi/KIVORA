# KIVORA Module Boundaries

**Status:** Initial implementation guidance; refine through ADRs as modules are built.

## Ownership rules

- Identity & Access owns users, authentication factors, sessions, memberships, roles, and permission evaluation.
- Organizations owns tenant lifecycle and organization configuration.
- Projects & Domains owns website projects, canonical domains, and verification challenges.
- Content owns schemas, entries, revisions, and publication state.
- Media owns upload lifecycle, asset metadata, validation, and storage references.
- Integration owns project credentials, SDK contracts, connector configuration, and diagnostics.
- Delivery owns public read queries and published-content response policy.
- Entitlements owns plan capabilities and quota evaluation.
- Audit owns append-oriented security and business activity records.
- Platform Operations owns staff workflows and support-grant lifecycle.

## Dependency rules

1. Depend on another module's exported application contract, never its private persistence implementation.
2. Avoid circular dependencies; use explicit orchestration or domain events where appropriate.
3. Cross-module writes need an explicit transaction/consistency strategy.
4. Authorization and entitlement decisions must use their owning modules.
5. Delivery must not call management endpoints or expose management-only models.
6. Every tenant-owned repository query must receive validated tenant context.
7. Background jobs carry explicit tenant and actor/system context and revalidate authorization where relevant.

## NestJS organization

Use NestJS modules as composition boundaries. Keep domain logic in application/domain services rather than controllers. Controllers validate transport input and map to application contracts. Do not create a module for every entity or CRUD table.
