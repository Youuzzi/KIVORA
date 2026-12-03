# Content Authoring Contract

**Status:** Accepted product and API design contract; tenant-scoped persistence and immutable revision constraints are implemented. Application services, authenticated APIs, validation, authorization, audit integration, and publishing workflows remain pending.  
**Scope:** Tenant Workspace content types, entries, review, revisions, and publishing.  
**Security status:** This document does not enable authenticated routes or claim that content operations are available.

## Persistence foundation implemented

The initial database foundation adds tenant-owned content types, entries, and immutable revisions. Composite foreign keys bind entries to content types and revisions to their entries within the same organization. Tenant membership references bind the recorded author/editor identity to the owning organization. PostgreSQL enforces sequential revision numbers, current schema-version matching, append-only revision snapshots, explicit entry lifecycle transitions, and a same-entry published-revision reference.

This is persistence only. No authenticated content route, application service, field-schema validation engine, media integration, audit command, or publish/unpublish API is enabled by this foundation.

## 1. Product boundary

Content authoring is a tenant-management capability. It is separate from public content delivery and from Platform Console operations.

- A content type defines the fields and validation rules for a class of entries.
- An entry is a tenant-owned instance of one content type.
- A revision is an immutable snapshot of an entry's editable content and schema version.
- A publication is an explicit transition that makes a validated revision eligible for a future public Delivery API.
- Media references are owned by the Media module; Content stores references and validates that they belong to the same tenant.
- Projects and domains define where content may later be delivered; they do not grant management permissions.

No platform role grants direct access to tenant content. Support access remains limited to the separately approved, scoped, time-limited support-grant contract.

## 2. Resource identity and tenant ownership

Every content type, entry, revision, and publication must have an immutable resource ID and an owning organization ID. Entry-to-content-type references must remain within the same organization. Revisions and publication records inherit tenant ownership from their entry and must not accept an independently supplied tenant ID.

Repository methods must require a validated tenant principal or an explicit transaction-scoped tenant context. A request-supplied organization ID is only a selector to compare against the authenticated principal; it is never proof of membership.

Use composite tenant-safe foreign keys for relationships between tenant-owned records. Cross-tenant references must fail at both application and database boundaries. List, search, count, export, and detail queries must all apply the same tenant predicate.

## 3. Content type contract

A content type has a stable ID, tenant ID, machine key, display name, description, schema version, lifecycle status, and timestamps.

- Machine keys are normalized, unique within a tenant, and immutable after entries exist unless a reviewed migration mechanism is used.
- Schema versions are monotonically increasing. A schema edit creates a new version; it must not silently reinterpret historical revisions.
- Supported field kinds and validation semantics must be explicitly versioned. Initial candidates include short text, long text, rich text, integer, decimal, boolean, date, datetime, single select, multi-select, and media reference.
- Field keys are stable machine identifiers; labels and help text are presentation metadata.
- Requiredness, bounds, allowed values, and default behavior are validated server-side.
- Deleting a content type with entries is not an ordinary delete. Archive it or use a separately designed, audited migration/deletion workflow.
- Schema changes that invalidate existing entries must report affected entries and require an explicit migration plan; never silently discard field values.

The initial implementation must keep the schema format constrained and typed. Arbitrary executable code, user-supplied expressions, and unbounded nested schemas are out of scope.

## 4. Entry and revision lifecycle

An entry has a stable ID, content type ID, tenant ID, current working revision, optional published revision, lifecycle status, and timestamps.

The initial editorial states are:

- **DRAFT** — editable working content not submitted for review.
- **IN_REVIEW** — submitted revision awaiting an authorized review decision.
- **CHANGES_REQUESTED** — review returned the work to its authoring team.
- **PUBLISHED** — a validated revision is designated as the current published version.
- **ARCHIVED** — removed from normal authoring lists; publication must be explicitly withdrawn before archival.

Transitions are explicit application commands, not arbitrary status updates. The service must reject invalid transitions and stale revisions. A revision captures the content type schema version used for validation, author, creation time, and a content snapshot. Revisions are immutable after creation.

A save creates a new revision or updates a draft according to the eventual editor contract; the implementation must choose and document one model before exposing endpoints. Review decisions and publication always reference an exact immutable revision. Publishing must not mutate the revision being published.

Unpublishing is an explicit audited action that removes a revision from public eligibility. Archiving does not implicitly publish or unpublish.

## 5. Authorization contract

The backend permission evaluator is authoritative. Role names are not sufficient authorization evidence; every command checks the current authenticated CUSTOMER principal, active membership, tenant, resource ownership, effective permission, and any required step-up assurance.

Initial capability mapping:

- **OWNER / ADMIN:** Read all tenant content, manage content types, create and edit entries, submit and review changes, publish/unpublish, and archive entries. ADMIN remains subject to the accepted policy restrictions on ownership transfer and privileged member/role governance.
- **EDITOR:** Read content, manage content types, create/edit entries, submit and review changes, and publish/unpublish or archive only when the tenant's effective permission policy grants those capabilities.
- **AUTHOR:** Read content within granted scope, create entries, edit and submit own entries, and access only media capabilities explicitly granted by policy. AUTHOR cannot review, publish, unpublish, or archive entries by default.
- **All roles:** The backend permission evaluator is authoritative. Every command checks the current authenticated CUSTOMER principal, active membership, tenant, resource ownership, effective permission, and any required step-up assurance.

This is a product baseline, not a replacement for the accepted authorization policy evaluator. Any more restrictive tenant-specific capability policy must be represented as effective permissions, not client-side role inference. AUTHOR ownership must be checked against the resource's author identity. No author may publish merely because the navigation exposes a publish control.

Platform staff have no implicit content permissions. An approved support grant is not a general content-management session and must not be widened by this feature.

## 6. API shape and semantics

The future management API is versioned under `/api/v1/workspace` and is protected by a validated CUSTOMER session. The following are target resource operations, not currently enabled routes:

- `GET /content-types`, `POST /content-types`, `GET /content-types/:id`, `PATCH /content-types/:id`, and an explicit archive command.
- `GET /entries`, `POST /entries`, `GET /entries/:id`, and `PATCH /entries/:id`.
- Explicit commands for submit-for-review, approve/request-changes, publish, unpublish, and archive.
- `GET /entries/:id/revisions` and `GET /entries/:id/revisions/:revisionId` for immutable history.

All detail and mutation operations must resolve the resource through the authenticated tenant boundary. Do not return a different error shape that reveals whether a foreign-tenant ID exists.

Collection endpoints must define bounded pagination, stable ordering, allowlisted filters/sorts, and consistent total-count semantics. Initial page size must be bounded server-side. Search must be tenant-scoped and must not accept arbitrary database fields or raw query fragments.

Mutation requests must carry an expected revision/version token. Stale writes return a conflict response with a safe indication that the resource changed; they must not overwrite newer content. State-transition commands are idempotent only where their exact command semantics make that safe.

## 7. Validation and error behavior

Validate DTO shape, field keys, types, lengths, numeric bounds, allowed values, rich-text limits, and media references at the API boundary and again in the domain application service where necessary. Reject unknown fields rather than silently dropping them.

Use stable machine-readable error codes for validation failure, permission denial, not found, invalid transition, schema incompatibility, stale revision, and rate limiting. Do not return stack traces, SQL details, or cross-tenant existence information.

Rich text and HTML are untrusted input. Define a sanitization and rendering policy before allowing HTML-capable fields or public delivery. Media references must be checked for tenant ownership, allowed media status, and permitted usage.

## 8. Audit and transaction boundaries

Audit at least content-type creation/update/archive; entry creation and edits; review submission and decisions; publish/unpublish; archive; schema migration; and denied privileged transitions where the security policy requires it.

Audit events must include actor domain, actor identity, tenant ID, resource ID, action, outcome, correlation/request ID, and safe scalar metadata. Never include full content bodies, secrets, access tokens, or sensitive media payloads in audit metadata.

For each mutation, persist the domain change and required audit event in the same database transaction. A failed audit write must roll back the protected mutation. Publishing must atomically designate the immutable revision and append its audit event.

## 9. Frontend contract

The Tenant Workspace may develop static, clearly labeled previews with synthetic fixtures while backend contracts are implemented. The preview must not imply live data, authentication, permissions, or successful mutations.

The eventual UI must represent loading, empty, validation, conflict, denied, unavailable, and success states. It may hide actions using effective capabilities returned by the backend, but the backend must independently authorize every request. Never implement local role switching or local-only permission enforcement.

The editor should preserve unsaved changes, communicate schema validation at field level, and make review/publish transitions explicit. Responsive tables should degrade to prioritized cards or a deliberate narrow-screen layout.

## 10. Delivery gates

Before authenticated content routes are enabled:

1. Complete and verify the CUSTOMER session/authentication HTTP boundary, CSRF/origin policy, cookie policy, and request principal resolution.
2. Implement content-type and entry persistence with tenant-safe constraints and PostgreSQL integration tests.
3. Implement server-side authorization and AUTHOR ownership checks with positive and negative cross-tenant tests.
4. Implement immutable revisions, optimistic concurrency, and explicit transition invariants.
5. Implement transaction-bound audit coverage and rollback tests.
6. Agree the typed API contract with the frontend and add end-to-end tests for denied access, tenant isolation, and editorial workflows.
7. Update the roadmap and operational documentation with actual evidence; do not mark the stage complete from preview screens alone.

Until these gates are met, no authenticated `/workspace/**` route or production content endpoint should be exposed.
