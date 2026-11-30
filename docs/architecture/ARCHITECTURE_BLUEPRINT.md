# KIVORA Architecture Blueprint

**Status:** Accepted high-level direction. Module internals, schema details, and deployment topology are refined through implementation ADRs.

## 1. Architectural direction

Start with a **modular monolith** in a standalone monorepo. Keep modules cohesive and enforce boundaries in code; do not split into microservices before operational or scaling evidence justifies it.

The API and management web application are separately deployable applications. Shared contracts and SDK packages are versioned within the monorepo.

## 2. Technology baseline

| Concern           | Direction                                      |
| ----------------- | ---------------------------------------------- |
| Language          | TypeScript, strict mode                        |
| Management web    | Next.js, React                                 |
| UI                | Tailwind CSS, shadcn/ui                        |
| API               | NestJS                                         |
| Database          | PostgreSQL                                     |
| ORM               | Prisma, with reviewed raw SQL when justified   |
| API contract      | REST + OpenAPI                                 |
| SDK               | JavaScript/TypeScript                          |
| Package manager   | pnpm                                           |
| Object storage    | Cloudflare R2 or S3-compatible storage         |
| Cache/queue       | Redis only when a concrete need is established |
| Local environment | Docker Compose                                 |
| CI/CD             | GitHub Actions                                 |

## 3. Repository shape

The intended structure is:

- apps/api — NestJS modular monolith.
- apps/web — Next.js management application.
- packages/sdk-js — public integration SDK.
- packages/api-contracts — shared generated or validated contracts.
- packages/ui — shared UI only when multiple consumers exist.
- packages/config — shared tooling config only when justified.
- infrastructure/docker and infrastructure/deployment.
- docs/product, architecture, api, security, integration, operations, roadmap, and decisions.

Do not create placeholder packages without a real consumer. This is a target shape, not a requirement to create every directory immediately.

## 4. API separation

### Management API

Authenticated API for organization members and authorized platform operators. It handles administration, authoring, publishing, projects, domains, media management, credentials, membership, entitlements, and audit operations.

### Content Delivery API

Read-oriented API for consuming websites and applications. It returns only content that is published and visible to the requesting project/tenant under delivery policy. It must never expose drafts, internal notes, management credentials, user data, or administrative secrets.

Management and delivery surfaces should have separate authentication/authorization policies, rate limits, observability, and OpenAPI documentation where useful.

## 5. Proposed domain modules

| Module                     | Responsibility                                             |
| -------------------------- | ---------------------------------------------------------- |
| Identity & Access          | Users, sessions, authentication, memberships, RBAC         |
| Organizations              | Tenant lifecycle and organization settings                 |
| Projects & Domains         | Website projects, canonical domains, verification          |
| Content                    | Pages, entries, schemas, revisions, publishing             |
| Media                      | Upload lifecycle, metadata, validation, storage references |
| Navigation & Site Settings | Navigation trees and website metadata                      |
| Integration                | API keys, SDK support, connectors, mapping, diagnostics    |
| Delivery                   | Published-content query and response policies              |
| Entitlements               | Plans, quotas, feature gates                               |
| Audit                      | Security-relevant and business activity records            |
| Platform Operations        | Restricted staff workflows and support grants              |

Modules own their domain logic and persistence access. Cross-module communication should use explicit application interfaces/events rather than reaching into another module's tables or internals.

## 6. Tenant boundary

The organization/tenant is the primary customer security boundary. Every tenant-owned record and operation must be associated with an unambiguous tenant context.

Tenant context must be derived from authenticated membership or a verified project credential—not trusted from an arbitrary client-supplied tenant ID. Enforce tenant scope in application services and persistence queries; consider PostgreSQL row-level security as defense in depth only after connection pooling, migration, and operational behavior are tested.

Cross-tenant access must be denied by default. Background jobs, exports, media access, search, caches, and audit queries require the same tenant-scope review as HTTP endpoints.

## 7. Content lifecycle

The content domain should support schema-aware content, drafts, revisions, explicit publishing state, and predictable delivery visibility. A draft must never become publicly readable because of a missing filter or guessed identifier.

Publishing should be an explicit domain transition with authorization, validation, audit evidence, and a defined effect on delivery caches. Unpublishing and deletion semantics, scheduled publishing, localization, and revision retention need explicit policies before shipping.

## 8. Media lifecycle

Store binary objects in S3-compatible object storage and keep ownership, metadata, validation state, and references in PostgreSQL. Do not expose raw storage credentials. Uploads require size/type constraints, safe object keys, authorization, and a malware-scanning strategy appropriate to launch risk. Public delivery should use controlled URLs or a delivery layer with deliberate cache policy.

## 9. Credentials and integration

Use separate credential types for management users and consuming projects. Public delivery credentials must be read-only and project-scoped; they must not authorize management mutations. Store only secure credential verifiers where feasible, display secrets only at issuance, support rotation/revocation, and audit lifecycle events.

Domain verification proves control of a domain; it does not itself grant access to tenant management or unpublished content.

## 10. Entitlements and authorization

Authorization answers whether an actor may perform an action. Entitlements answer whether the tenant's plan includes a capability or quota. Enforce both independently at appropriate application boundaries. Do not encode plan names as permission roles.

## 11. Audit and observability

Record security-sensitive actions with actor, tenant, action, target, outcome, timestamp, and relevant correlation context. Avoid logging secrets or unnecessary content payloads. Provide structured logs, request correlation, health/readiness checks, and metrics before production launch.

## 12. Deployment and evolution

Keep API, web, database, object storage, and optional cache configuration explicit and environment-driven. Separate local, CI, staging, and production settings. Define backup/restore, schema migration, secret rotation, rollback, and incident procedures before production use.

Microservices, event streaming, multi-region active-active, and a mandatory Redis dependency are not initial requirements. Introduce them only with documented drivers and an ADR.
