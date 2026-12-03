# Platform API client boundary verification

**Status:** Client-level security boundary tests implemented. Backend authentication and authorization integration tests remain pending until Platform HTTP endpoints are introduced.

The web test suite exercises `apps/web/lib/platform-api.ts` directly under Node's built-in test runner:

- rejects paths outside `/api/platform/**`;
- rejects literal and percent-encoded dot-segment traversal, encoded path separators, cross-origin paths, and fragments before issuing a request;
- verifies same-origin cookie credentials, no-store caching, redirect rejection, and the PLATFORM routing hint;
- confirms that no bearer Authorization header is synthesized;
- normalizes structured forbidden responses and handles successful no-content responses.

These tests verify client behavior only. They do not establish identity, authenticate a user, authorize a platform operation, or replace server-side session, CSRF, origin, permission, and audit enforcement.
