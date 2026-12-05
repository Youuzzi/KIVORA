# CUSTOMER Content Authoring HTTP API

## Status and boundary

The authenticated CUSTOMER authoring API is mounted under the versioned prefix /api/v1 and is consumed by the authenticated `/workspace/**` frontend. These routes are not public content-delivery endpoints. Every route is protected by the existing CUSTOMER session guard and derives tenant scope exclusively from the resolved CUSTOMER principal.

The browser must send the host-only CUSTOMER session cookie. Bearer tokens are not accepted. State-changing methods require an exact allowlisted Origin. All responses use Cache-Control: private, no-store. The frontend must not send an organization identifier as an authority source.

## Content types

| Method | Route | Purpose |
| --- | --- | --- |
| GET | /organizations/current/content-types | List the current tenant's content types |
| POST | /organizations/current/content-types | Create a content type and validated field schema |
| PATCH | /organizations/current/content-types/:contentTypeId/schema | Update schema with expectedSchemaVersion |
| POST | /organizations/current/content-types/:contentTypeId/archive | Archive a type after all entries are archived and unpublished |

Create content type request fields: key, displayName, optional description, and fieldSchema. The service validates schema structure and field definitions. Schema updates require expectedSchemaVersion and are rejected when entries already exist; no implicit data migration is performed.

## Content entries

| Method | Route | Purpose |
| --- | --- | --- |
| GET | /organizations/current/content-entries | List tenant entries with optional contentTypeId/status and page/pageSize |
| POST | /organizations/current/content-entries | Create a draft and its first immutable revision |
| GET | /organizations/current/content-entries/:entryId | Read an entry with its current revision and published snapshot |
| GET | /organizations/current/content-entries/:entryId/revisions | Read paginated immutable revision metadata (page/pageSize) |
| GET | /organizations/current/content-entries/:entryId/revisions/:revisionNumber | Read one immutable revision snapshot on demand |
| PUT | /organizations/current/content-entries/:entryId | Save a new immutable revision using expectedRevisionNumber |
| POST | /organizations/current/content-entries/:entryId/submit-review | Submit DRAFT or CHANGES_REQUESTED for review |
| POST | /organizations/current/content-entries/:entryId/request-changes | Move IN_REVIEW to CHANGES_REQUESTED |
| POST | /organizations/current/content-entries/:entryId/publish | Publish the selected current revision from IN_REVIEW |
| POST | /organizations/current/content-entries/:entryId/unpublish | Withdraw a publication to DRAFT |
| POST | /organizations/current/content-entries/:entryId/archive | Archive an unpublished DRAFT or CHANGES_REQUESTED entry |

Content JSON payloads are capped at 256 KiB by the service; the API JSON parser has a bounded 300 KiB request limit to accommodate the envelope without accepting unbounded bodies. Create entry request fields: contentTypeId, slug, and content. Save request fields: expectedRevisionNumber and content. Published entries must be explicitly unpublished before they can be edited. Editorial transition requests require expectedRevisionNumber. Stale schema or revision versions return conflict responses; invalid field definitions or values return validation errors.

## Authorization

- OWNER and ADMIN follow the CUSTOMER authorization policy for tenant content operations.
- EDITOR can manage content models, review, publish, withdraw, and archive entries within the current tenant.
- AUTHOR can create and edit their own entries and submit them for review; AUTHOR cannot review or publish.
- Every entry and revision-history read and mutation is tenant-scoped. AUTHOR access is additionally scoped to the owning user. Revision history is paginated (default 10, maximum 50 per page) and returns metadata only. A separate route returns one selected snapshot on demand; the entry detail response returns only the current revision and published snapshot to avoid unbounded history payloads.
- Platform staff roles do not imply CUSTOMER content access.
- UI navigation and client-side state are not authorization controls.

## Error and concurrency behavior

The global ValidationPipe rejects unknown request properties and transforms numeric query/body values before validation. Route identifiers are UUID-parsed. Service-level schema validation remains authoritative for JSON field schema and content payloads.

Expected revision/schema versions are mandatory on writes that can race. Stale writes return HTTP 409 with a stable conflict code. Tenant/ownership misses return not found without revealing another tenant's content. Policy denials return forbidden. Missing or invalid CUSTOMER sessions return unauthorized; untrusted/missing Origin on unsafe browser methods is rejected by the session guard.

## HTTP integration verification

The API test suite boots the real Nest application against the CI PostgreSQL service and sends HTTP requests through the configured `/api/v1` routes. It seeds isolated CUSTOMER sessions using only token digests and verifies unauthenticated denial, cookie-derived session and tenant context, content type/entry creation, bounded revision metadata and on-demand snapshots, AUTHOR ownership, cross-tenant not-found behavior, private no-store responses, and logout revocation. This exercises the backend HTTP boundary; it is not a browser E2E test and does not prove deployed HTTPS, browser cookie enforcement, CORS, or reverse-proxy behavior.

## Deliberate remaining gaps

- Media fields, media ownership, upload, and cleanup.
- Explicit schema migration once a type has entries.
- Scheduled publishing and public published-only delivery API.
- Browser-level E2E across the web/API origin and cookie boundary, including tenant-denial and role-permission cases.
- API rate-limit policy for content authoring after abuse/threat modeling.

Do not use these management endpoints as a public delivery API. Drafts and revisions must remain private until a separate published-only delivery contract is implemented.
