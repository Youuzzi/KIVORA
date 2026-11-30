# KIVORA

**KIVORA** is a standalone, API-first Headless CMS platform by ZiroCraft.

It manages structured content and delivers published content to websites and applications through controlled APIs. The consuming website remains responsible for its layout, design, routing, rendering, and application behavior.

## Technology

- Management web: Next.js, React, TypeScript.
- API: NestJS, TypeScript, modular monolith.
- Data: PostgreSQL and Prisma.
- Integration: REST, OpenAPI, JavaScript/TypeScript SDK.
- Workspace: pnpm monorepo.

## Repository layout

- `apps/api` — NestJS management and delivery API foundation.
- `apps/web` — Next.js management application foundation.
- `packages/` — shared packages added when there is a real consumer.
- `docs/` — product, architecture, security, roadmap, and decision records.

## Local development

1. Install Node.js 22.14+ and pnpm 10.12+ (Corepack is recommended).
2. Copy `.env.example` to `.env` and adjust local values if needed.
3. Start PostgreSQL with `docker compose up -d postgres`.
4. Install dependencies with `pnpm install`.
5. Start the API with `pnpm dev:api`.
6. Start the management web app with `pnpm dev:web`.

The local database password in the Compose file is for development only. Never reuse it outside a local environment. Database models and migrations will be introduced with the relevant domain and tenant-isolation design.

## Current status

KIVORA is in foundation development. The initial health endpoint and landing screen are scaffolding, not production-ready business capabilities. See [the roadmap](docs/roadmap/IMPLEMENTATION_ROADMAP.md) and [documentation index](docs/README.md).
