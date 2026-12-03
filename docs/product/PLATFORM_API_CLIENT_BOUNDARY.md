# Platform Console API client boundary

**Status:** Client boundary implemented; authenticated Platform HTTP endpoints and production routes remain pending.

The web app now has a dedicated `platformRequest` helper for future Platform Console pages. It is intentionally separate from any customer workspace client.

## Request behavior

- Requests are restricted to same-origin `/api/platform/**` paths.
- Browser credentials are same-origin HttpOnly cookies; the client does not read, persist, or transmit bearer tokens.
- Responses are never cached and redirects are rejected.
- The optional `X-Kivora-Principal-Domain: PLATFORM` header is a routing/context hint only. It is not proof of identity, role, or permission.
- The API must derive the principal from a validated PLATFORM-domain session, resolve effective capabilities server-side, and authorize every operation independently.
- Errors are normalized into `PlatformApiError` with HTTP status, stable error code, request ID, and optional safe details. Raw HTML/proxy error bodies are not surfaced.

## Current limitations

No `/api/platform/**` endpoints or production `/platform/**` pages are enabled by this change. The static `/preview/platform` remains disconnected from this client and continues to use illustrative data only. This boundary does not authenticate users, create sessions, or make navigation visibility an authorization control.

## Path safety

The client validates the normalized URL path before issuing a request. It rejects literal or percent-encoded dot-segment traversal, encoded path separators, cross-origin paths, and fragments so URL normalization cannot escape the `/api/platform/**` namespace. Regression coverage is in [Platform API client boundary verification](PLATFORM_API_CLIENT_BOUNDARY_VERIFICATION.md).

## Integration requirements

Before wiring a page, backend work must provide a versioned endpoint contract, stable resource identifiers, effective capabilities, generic denial semantics, request correlation, pagination/concurrency rules, and audit behavior. Add contract tests for CUSTOMER-session denial, PLATFORM-session success, missing/expired session, and per-operation authorization before enabling production routes.
