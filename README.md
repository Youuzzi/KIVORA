# KIVORA

**KIVORA** is a standalone, API-first Headless CMS platform by ZiroCraft.

KIVORA manages structured content and makes published content available to websites and applications through controlled delivery APIs. It does not attempt to replace the frontend, page layout, routing, or application logic owned by each website.

## Product direction

- Standalone SaaS product with its own repository, services, database, identity boundary, tenants, and lifecycle.
- Headless content management for websites and applications built with different technologies.
- Developer-friendly integration through REST APIs and a JavaScript/TypeScript SDK.
- Modular monolith as the initial backend architecture.
- Customer content portability and export are first-class requirements.

## Technology direction

- **Web:** Next.js, React, TypeScript, Tailwind CSS, shadcn/ui
- **API:** NestJS, TypeScript
- **Data:** PostgreSQL, Prisma
- **Integration:** REST, OpenAPI, JavaScript/TypeScript SDK
- **Tooling:** pnpm, Docker Compose, GitHub Actions

These are the agreed technology directions; implementation and operational readiness are tracked separately in the engineering documentation.

## Documentation

The engineering documentation is being established first and will serve as the implementation contract:

- [Documentation index](docs/README.md)
- [Product vision](docs/product/PRODUCT_VISION.md)
- [Architecture blueprint](docs/architecture/ARCHITECTURE_BLUEPRINT.md)
- [Security baseline](docs/security/SECURITY_BASELINE.md)
- [Implementation roadmap](docs/roadmap/IMPLEMENTATION_ROADMAP.md)
- [Architecture decision records](docs/decisions/README.md)

## Project status

KIVORA is in its documentation and foundation-planning stage. The architecture and security documents describe intended direction, not a claim that those capabilities have already been implemented or verified.

## Brand

The initial brand treatment uses a typography-led **KIVORA** wordmark. A standalone symbol may be introduced later without changing the product name or core identity.

---

© ZiroCraft. KIVORA is an independent product.
