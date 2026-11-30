# Engineering Quality Gates

**Status:** Implemented baseline; each gate remains subject to its recorded CI evidence.

## Required pull-request checks

The GitHub Actions workflow runs these checks in order:

1. Frozen pnpm workspace installation.
2. Prettier formatting check.
3. Workspace lint.
4. TypeScript typecheck.
5. Production builds for workspaces that define a build script.
6. Workspace tests.
7. Prisma schema validation using a disposable CI-only connection string.

The Prisma validation step parses and validates the schema; it does not connect to or provision a database.

## API test baseline

API unit tests use Node.js built-in `node:test` and run against the compiled API output. The initial suite verifies runtime configuration parsing:

- Default API port and local CORS origin.
- Valid custom port and multiple allowed origins.
- Rejection of non-integer and out-of-range ports.
- Rejection of empty, malformed, non-HTTP, path-bearing, or credential-bearing CORS values.

Runtime configuration is validated before NestJS starts listening. Invalid configuration must fail startup rather than silently falling back to an unsafe value.

## Scope and limitations

- The current health endpoint is a process-level health check, not a database readiness check.
- Prisma schema validation does not prove database connectivity, migration safety, or tenant isolation.
- The initial API tests do not constitute authentication, authorization, or integration coverage.
- Production deployment, secret management, observability, and database lifecycle remain future work.

## Evidence

The pull-request CI run is the authoritative evidence for the exact commit under review. A previous successful run does not validate later commits. Do not mark a gate verified until the workflow for the current commit has completed successfully.
