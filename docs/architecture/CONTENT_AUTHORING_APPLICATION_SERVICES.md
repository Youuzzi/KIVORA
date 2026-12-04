# CUSTOMER Content Authoring Application Services

## Status

This document describes the internal application-service layer for CUSTOMER content authoring. It does not claim that authenticated HTTP authoring endpoints, a production management UI, media handling, or public content delivery are available.

## Tenant and session boundary

Every operation receives a server-resolved CUSTOMER principal. The service:

- rejects principals without an active CUSTOMER domain, organization, membership, and session context;
- re-locks and revalidates the current session, account, organization, membership, and role in the same PostgreSQL transaction as the mutation;
- scopes all content-type, entry, revision, and publication queries to the principal's organization;
- returns the same not-found response for an entry outside the caller's tenant or AUTHOR ownership boundary;
- does not accept a tenant identifier from a request body as an authority source.

The module is internal and is not mounted as an HTTP controller by this change. The existing CUSTOMER cookie/Origin guard remains the future controller boundary.

## Content type schema

A content type has a tenant-unique kebab-case key, display name, optional description, schema version, and validated JSON field schema. A schema contains 1–50 fields. Supported field kinds are:

- short_text, long_text, and rich_text (the current rich-text kind is deliberately text-only; HTML/markup is not enabled);
- integer and decimal;
- boolean;
- date and canonical UTC datetime;
- single_select and multi_select.

Field definitions support required values, defaults, text-length or numeric bounds, and bounded allowed-value sets. Unknown schema properties, duplicate/invalid field keys, invalid defaults, invalid values, and unknown entry fields are rejected. Each entry payload is limited to 256 KiB.

Schema updates require the caller's expected schema version and a matching current version. They are serialized with row locking and are rejected once entries exist; data-bearing schema evolution requires a separately designed explicit migration operation. Archived content types cannot be changed or reactivated.

## Entry and revision behavior

Creating an entry creates its first immutable revision in the same transaction. Saving an entry requires the expected current revision number, validates the payload against the active content type schema, and appends a new revision. A published entry must first be explicitly withdrawn; the service never silently unpublishes content as a side effect of saving. The database advances the entry revision and lock versions through its persistence trigger.

Revision records are append-only. The service never updates or deletes a prior revision. Concurrent stale saves fail with CONTENT_REVISION_CONFLICT.

## Editorial lifecycle

Supported service transitions are:

- DRAFT → IN_REVIEW;
- CHANGES_REQUESTED → IN_REVIEW;
- IN_REVIEW → CHANGES_REQUESTED;
- IN_REVIEW → PUBLISHED;
- PUBLISHED → DRAFT (withdraw/unpublish);
- DRAFT or CHANGES_REQUESTED → ARCHIVED, after publication has been withdrawn.

Authors can create and edit their own entries and submit them for review. Editors can review, request changes, publish, withdraw, and archive within their tenant. OWNER and ADMIN retain the permissions defined by the CUSTOMER authorization policy. Platform roles do not grant CUSTOMER content access.

A content type can be archived only after all its entries have been archived and no published revision remains. This avoids silently hiding active tenant content by archiving its schema.

## Audit and transaction guarantees

Content type creation, schema update, content type archive, entry creation, revision creation, entry saves, review transitions, publication, withdrawal, and entry archive record redacted security audit events in the same database transaction as the corresponding mutation. An audit failure rolls the mutation back.

Audit metadata contains bounded field names and lifecycle metadata only; content values, credentials, raw session tokens, and submitted content bodies are not copied into audit events.

## Deliberate remaining gaps

- Media field references, tenant-scoped media ownership, upload pipeline, and cleanup.
- Explicit schema migration/version compatibility once entries exist.
- Scheduled publishing, public delivery, cache invalidation, and SDK integration.
- Customer workspace API integration and browser E2E coverage.

Do not describe the content management experience as operational until the HTTP/API, media, frontend integration, and end-to-end gates are complete.
