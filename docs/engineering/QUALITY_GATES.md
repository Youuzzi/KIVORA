# Engineering Quality Gates

**Status:** Implemented baseline; each gate remains subject to its recorded CI evidence.

## Workflow triggers

GitHub Actions runs the quality workflow for pull requests and for pushes to `main`, `feat/**`, `fix/**`, and `chore/**` branches. Feature-branch push validation provides a pre-PR gate; pull-request validation remains required before merge.

## Required CI checks

The GitHub Actions workflow runs these checks in order:

1. Frozen pnpm workspace installation.
2. Verify the pinned Prettier version and check formatting for every changed, supported file.
3. Prisma schema validation.
4. Prisma Client generation.
5. Apply all committed migrations to a disposable PostgreSQL 16 database.
6. Workspace lint.
7. TypeScript typecheck.
8. Production builds for workspaces that define a build script.
9. Workspace tests, including PostgreSQL-backed integration tests when the CI database is configured.

The PostgreSQL service and connection string are CI-only. They do not provision or connect to a developer or production database.

## Formatting standard

New and modified files must follow the repository-wide Prettier configuration:

- The root package pins Prettier to exactly `3.10.1`; `pnpm-lock.yaml` must agree and CI installs with `--frozen-lockfile`.
- `.prettierrc.json` is the single shared formatting configuration. Do not add local formatter overrides for individual features without an explicit engineering decision.
- `.gitattributes` normalizes tracked text files to LF so Windows and Linux checkouts do not produce line-ending-only formatting failures.
- Before committing or opening/updating a PR, run `pnpm format:fix` (or `pnpm format`) and then `pnpm format:check`. Run the check again after the final code or documentation edit.
- `pnpm format:check` is a read-only repository-wide check for local use. CI uses the same pinned Prettier binary in read-only mode against every file changed between the event base SHA and the current commit; the workflow fetches full history to make that comparison reliable.
- For pull requests, CI compares the GitHub-generated merge commit with its first parent (the current target branch), avoiding stale event base SHAs. For pushes, CI compares the pushed commit with the event's before SHA.
- CI must not auto-format or commit changes. A failed check must identify the exact changed file and be fixed in the feature branch before merge.
- The workspace `lint` scripts currently duplicate repository formatting checks rather than running a configured static-analysis linter. CI therefore uses the changed-file Prettier gate as its formatting check; do not treat the legacy full-directory lint scripts as a separate CI gate until a real lint configuration is introduced.
- Do not add temporary self-mutating formatter workflows. Diagnose the failing file with the repository's pinned formatter and shared config.

### Existing formatting debt

The first repository-wide read-only check identified 25 pre-existing files outside the formatting-only change that do not currently match Prettier 3.10.1. They are not silently rewritten by CI. Track and clean them in a dedicated formatting-only change; until then, CI enforces formatting on every file changed by each PR or push. A future cleanup can restore a fully repository-wide CI check after the debt is eliminated.

Recommended local sequence:

```sh
pnpm install --frozen-lockfile
pnpm format:fix
pnpm format:check
```

## API test baseline

API tests use Node.js built-in `node:test` and run against the compiled API output. The suite includes focused unit tests and PostgreSQL-backed integration tests for schema constraints, transaction behavior, lifecycle services, authorization, and audit persistence.

A passing test suite is evidence for the tested behaviors and fixtures only; it does not imply that unimplemented HTTP authentication, authorization, or business workflows are complete.

## Scope and limitations

- The current health endpoint is a process-level health check, not a database readiness check.
- Applying migrations to disposable PostgreSQL verifies that the committed migration chain can be applied from an empty database; it does not prove production migration safety, rollback strategy, or upgrade behavior for every historical database state.
- PostgreSQL integration tests verify only the covered persistence and service contracts; they do not establish complete tenant isolation across future business modules.
- Production deployment, secret management, observability, and database lifecycle remain future work.

## Evidence

A successful workflow run for the exact head commit is the authoritative CI evidence. A previous successful run does not validate later commits. Branch-push CI should be green before opening or marking a pull request ready for review; pull-request CI must also complete successfully before merge. Do not mark a gate verified until the workflow for the current commit has completed successfully.
