# CUSTOMER HTTP Session Boundary

**Status:** CUSTOMER login, session inspection, rotation, and logout HTTP endpoints are implemented with a digest-backed host-only cookie; registration, recovery, browser-level E2E, and business workspace routes remain pending.  
**Scope:** Browser-authenticated CUSTOMER identity and future management requests.  
**Security status:** Only the authentication lifecycle routes are exposed. No content, project, media, or other authenticated workspace API is mounted by this increment.

## 1. Trust boundary

The CUSTOMER HTTP boundary accepts only an opaque browser session cookie and resolves it through the existing server-side session principal resolver. It does not accept bearer tokens, organization IDs, membership roles, or principal claims from the request body or query string.

The resolved principal is attached to the request only after the resolver verifies the active user, active organization, active membership, CUSTOMER session domain, session binding, revocation state, and idle/absolute expiry.

The request principal is a server-derived authorization input. It is not a replacement for service-layer permission evaluation or resource-level tenant checks.

## 2. Session cookie contract

The reserved cookie name is `__Host-kivora_customer_session`. The HTTP controller issues and clears it using these options:

- `HttpOnly` so browser scripts cannot read the session secret.
- `Secure` so the cookie is sent only over secure transport.
- `SameSite=Lax` as a baseline cross-site request restriction.
- `Path=/` and no `Domain` attribute, as required by the `__Host-` prefix.
- Absolute session expiry is used as the cookie expiry; the idle timeout remains enforced server-side.

The cookie value is an opaque 32-byte base64url token represented by 43 canonical characters. The database stores only its SHA-256 digest. Duplicate cookies with the reserved name, missing values, malformed values, and oversized Cookie headers are rejected by authenticated session routes.

The internal password session-issuance and rotation services create 32-byte opaque tokens and persist only their SHA-256 digests. Rotation locks and revalidates the active CUSTOMER session and tenant membership, atomically revokes the predecessor with reason `ROTATED`, creates exactly one linked successor, preserves the original absolute expiry and assurance level, and writes its audit event in the same transaction. Logout revocation and audit are atomic and idempotent. Raw tokens are returned only to the HTTP controller and are emitted only as the cookie value; they are never returned in JSON or logged.

Every authentication response sets `Cache-Control: no-store` and `Pragma: no-cache`.

## 3. Origin and CSRF boundary

Login and logout require one exact Origin header present in the configured `CORS_ORIGINS` allowlist. The CUSTOMER session guard applies the same allowlist to authenticated requests:

- For `GET`, `HEAD`, and `OPTIONS`, an Origin header is optional; if supplied, it must match the allowlist.
- For every other method, a single exact allowlisted Origin header is mandatory.
- Missing, malformed, duplicated/non-string, or untrusted Origin values are rejected before session resolution or credential mutation.
- Referer fallback is intentionally not supported for unsafe methods.

Password login is rate-limited to five attempts per account and fifteen-minute window, and thirty attempts per network and fifteen-minute window. The controller obtains the client IP from Express `request.ip`, with proxy trust constrained by `KIVORA_TRUSTED_PROXY_CIDRS`, then reduces it to a canonical IPv4 /24 or IPv6 /64 network before rate-limit HMAC processing. It never reads arbitrary `X-Forwarded-For` values directly.

Origin validation protects cookie-authenticated browser requests against cross-site submission. It does not replace backend authorization, CORS configuration, secure cookie deployment, or future request-specific CSRF protections if a workflow requires them.

## 4. HTTP contract

All paths are under the global `/api/v1` prefix:

| Method | Path                     | Behavior                                                                                                 |
| ------ | ------------------------ | -------------------------------------------------------------------------------------------------------- |
| POST   | `/auth/customer/login`   | Validates credentials/workspace, rate-limits, issues CUSTOMER session cookie                             |
| GET    | `/auth/customer/session` | Returns the server-resolved current CUSTOMER principal summary                                           |
| POST   | `/auth/customer/rotate`  | Requires a valid CUSTOMER cookie and trusted Origin; atomically rotates and replaces the cookie          |
| POST   | `/auth/customer/logout`  | Requires trusted Origin, revokes a valid cookie session when present, and clears the cookie idempotently |

Login accepts only `email`, `password`, and `organizationSlug`; unknown body fields are rejected by the global validation pipe. The login response never includes the raw session token. Session inspection returns only the current user, organization, membership, role, and membership status resolved by the server.

The logout route intentionally remains usable when a cookie is missing, malformed, expired, or already revoked: it clears the browser cookie without revealing whether a session existed. A database failure is not swallowed and does not falsely report successful revocation.

## 5. Request principal and authorization usage

Protected CUSTOMER controllers must apply `CustomerSessionGuard` explicitly and obtain the authenticated principal through `CurrentCustomerPrincipal`. The decorator rejects requests where the guard did not attach a principal.

The guard is exported by `AuthorizationModule` for explicit controller use. It is not registered as a global guard and does not implicitly protect every API route.

Every application service must still call the accepted authorization decision/policy layer with the required permission and tenant/resource context. Client-supplied tenant selectors must be compared with the principal; they are never authentication evidence.

## 6. Implemented behavior and verification

The HTTP controller and DTO are mounted through `CustomerAuthenticationModule`. Controller tests cover exact-Origin rejection, trusted network identifier use, cookie attributes and expiry, token non-disclosure, rotation, logout, and cookie clearing. Existing guard tests cover missing/malformed/duplicate cookies, bearer rejection, Origin enforcement, and CUSTOMER-only principal resolution. PostgreSQL integration tests cover issuance, rotation, concurrent rotation, logout, session digest persistence, and transactional audit behavior.

## 7. Explicitly pending work

1. Registration and email-verification activation flow.
2. Password recovery and credential-reset session invalidation at HTTP level.
3. Browser-level end-to-end tests through the deployed reverse-proxy/TLS topology, including cookie behavior and session fixation.
4. Controller-by-controller authorization adoption, tenant/resource isolation tests, and business-service enforcement.
5. Production deployment verification for trusted proxy CIDRs, HTTPS, CORS origins, rate-limit HMAC keys, and cookie behavior.

No authenticated content, project, media, or workspace business route is exposed by this increment. Do not mount those routes until service-layer permission enforcement and cross-tenant isolation tests exist. Platform session behavior remains separate and is not modified by this controller.
