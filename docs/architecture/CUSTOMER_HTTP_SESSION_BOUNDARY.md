# CUSTOMER HTTP Session Boundary

**Status:** Implemented guard and request-principal adapter; route activation and session issuance remain pending.  
**Scope:** Browser-authenticated CUSTOMER management requests.  
**Security status:** This increment introduces no HTTP controller, public login route, or production workspace endpoint.

## 1. Trust boundary

The CUSTOMER HTTP boundary accepts only an opaque browser session cookie and resolves it through the existing server-side session principal resolver. It does not accept bearer tokens, organization IDs, membership roles, or principal claims from the request body or query string.

The resolved principal is attached to the request only after the resolver verifies the active user, active organization, active membership, CUSTOMER session domain, session binding, revocation state, and idle/absolute expiry.

The request principal is a server-derived authorization input. It is not a replacement for service-layer permission evaluation or resource-level tenant checks.

## 2. Session cookie contract

The reserved cookie name is `__Host-kivora_customer_session`. The exported cookie options require:

- `HttpOnly` so browser scripts cannot read the session secret.
- `Secure` so the cookie is sent only over secure transport.
- `SameSite=Lax` as a baseline cross-site request restriction.
- `Path=/` and no `Domain` attribute, as required by the `__Host-` prefix.

The cookie value is an opaque 32-byte base64url token represented by 43 canonical characters. The database stores only its SHA-256 digest. Duplicate cookies with the reserved name, missing values, malformed values, and oversized Cookie headers are rejected.

The guard does not issue or clear cookies. A future session-issuance/logout service must use these exact cookie options and must never expose the raw token to logs or persistent browser storage.

## 3. Origin and CSRF boundary

The guard loads the exact allowed browser origins from `CORS_ORIGINS`, using the same bare-origin constraints as the runtime configuration.

- For `GET`, `HEAD`, and `OPTIONS`, an Origin header is optional; if supplied, it must match the allowlist.
- For every other method, a single exact allowlisted Origin header is mandatory.
- Missing, malformed, duplicated, or untrusted Origin values are rejected before session resolution.
- Referer fallback is intentionally not supported for unsafe methods.

This origin check protects cookie-authenticated state-changing browser requests against cross-site submission. It does not replace backend authorization, CORS configuration, secure cookie deployment, or future request-specific CSRF protections if a workflow requires them.

## 4. Request principal usage

Protected CUSTOMER controllers must apply `CustomerSessionGuard` explicitly and obtain the authenticated principal through `CurrentCustomerPrincipal`. The decorator rejects requests where the guard did not attach a principal.

The guard is exported by `AuthorizationModule` for explicit controller use. It is not registered as a global guard and does not implicitly protect every API route.

Every application service must still call the accepted authorization decision/policy layer with the required permission and tenant/resource context. Client-supplied tenant selectors must be compared with the principal; they are never authentication evidence.

## 5. Implemented behavior and verification

The guard rejects missing, malformed, duplicate, and bearer-only credentials; rejects unsafe requests without a trusted Origin; rejects cross-origin requests before database resolution; resolves only CUSTOMER principals; and attaches the validated principal to the request.

Unit coverage is provided for those behaviors. The underlying session resolver retains its PostgreSQL-backed tests for active membership, tenant binding, revocation, expiry, and CUSTOMER/PLATFORM domain separation.

## 6. Explicitly pending work

This guard is a boundary component, not a complete authentication system. The following remain pending:

1. Customer login and password verification workflow.
2. Atomic CUSTOMER browser-session issuance with digest-only persistence.
3. Session rotation, logout/revocation, idle renewal, and absolute-expiry policy.
4. Registration and email-verification activation flow.
5. Password recovery and credential-reset session invalidation at HTTP level.
6. Response cookie issuance/clearing and end-to-end browser tests.
7. Controller-by-controller adoption, rate-limit integration, and deployment verification.

No CUSTOMER controller or authenticated `/workspace/**` route should be exposed until the issuance and lifecycle requirements are implemented and verified. Platform session behavior remains separate and is not modified by this guard.
