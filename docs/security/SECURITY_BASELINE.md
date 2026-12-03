# KIVORA Security Baseline

**Status:** Accepted security principles; individual controls become verified only when implemented and backed by evidence.

## 1. Security objectives

Protect tenant confidentiality and integrity, prevent unauthorized publication or mutation, keep public delivery read-only, secure credentials and media, and produce useful audit evidence.

Assume hostile clients, leaked project credentials, compromised dependencies, malicious uploads, cross-tenant identifier probing, and mistakes in asynchronous jobs or cache keys.

## 2. Identity and access

- Use established password hashing and secure session/token practices; never store plaintext passwords or reusable secrets.
- CUSTOMER browser-session requests use the dedicated `__Host-kivora_customer_session` cookie boundary, server-side principal resolution, and exact allowlisted Origin checks for state-changing methods. Internal password session issuance is rate-limited by account and network, revalidates active tenant membership under row locks, stores only a token digest, and audits session creation transactionally. The service is not exposed through an HTTP login route; see [CUSTOMER HTTP Session Boundary](../architecture/CUSTOMER_HTTP_SESSION_BOUNDARY.md).
- Apply least privilege and deny-by-default authorization.
- Validate membership and tenant context on every tenant-scoped operation.
- Keep platform staff roles separate from customer roles.
- Require scoped, approved, time-limited support grants for tenant support access; log grant creation, use, expiry, and revocation.
- Provide credential rotation and revocation.
- Rate-limit authentication, recovery, credential issuance, and sensitive operations.
- Platform staff use WebAuthn/passkeys as the primary MFA method; the internal verifier uses pinned @simplewebauthn/server 14.1.0 with server-verified user verification, exact RP ID/origin validation, and session-bound challenges.
- A persisted MFA assurance label is not proof of a verified or fresh ceremony. Support-grant requests, approvals, rejections, cancellations, revocations, and metadata reads require purpose-bound WebAuthn evidence, bound to the exact staff identity, session, and canonical action digest, expiring within two minutes and consumed once in the protected transaction.
- Never store authenticator private keys, raw WebAuthn assertions, raw challenges, OTPs, or recovery secrets in logs or audit metadata.
- Define MFA enrollment, credential revocation, recovery, and account-compromise procedures before production launch.
- Establish the first PLATFORM_OWNER only through an accepted, one-time, out-of-band, dual-control bootstrap procedure; never through a public setup endpoint, universal seed, or routine role-governance bypass.
- Keep trust-root recovery separate from ordinary role governance and support grants. Recovery requires independent identity proofing, protected recovery custody, transaction-bound audit, and fail-closed behavior.
- WebAuthn challenge issuance/completion, credential lifecycle, bootstrap, and recovery require dedicated abuse controls before any corresponding public route is exposed.
- See [Platform WebAuthn Security](PLATFORM_WEBAUTHN.md) for the platform-staff verification and persistence contract.

## 3. Tenant isolation

Tests must prove both allowed same-tenant behavior and denied cross-tenant behavior for reads, writes, lists, exports, media, search, background work, and delivery endpoints.

Never trust a tenant identifier supplied by the browser without binding it to the authenticated principal or project credential. Cache keys and object-storage paths must include a safe tenant/project boundary. Fail closed if tenant context cannot be established.

## 4. Public delivery

- Expose only published, intentionally public fields.
- Keep drafts, revisions not marked public, private metadata, management data, and secrets inaccessible.
- Public project credentials are read-only and narrowly scoped.
- Validate project/domain association where policy requires it.
- Apply rate limits, response-size limits, input validation, and abuse monitoring.
- Revocation must take effect within a documented and tested bound.

## 5. Content and media

Validate schemas and input lengths; encode output according to the consuming context. Treat rich text and HTML as untrusted input and define a sanitization/rendering contract.

For uploads, validate size, declared and detected content type, file signatures where appropriate, safe names/keys, and authorization. Prevent path traversal and unsafe public execution. Define malware scanning and quarantine behavior before accepting high-risk file types.

## 6. Application and infrastructure

- Validate all external input at API boundaries.
- Use parameterized database access; review raw SQL.
- Apply secure CORS policy, security headers, TLS at deployment boundaries, and safe cookie settings.
- Protect against CSRF where cookie-authenticated browser flows require it.
- Keep secrets out of source, logs, CI artifacts, and untrusted pull-request workflows.
- Use least-privilege database and GitHub Actions permissions.
- Pin third-party GitHub Actions to full commit SHAs and review updates.
- Separate production secrets from fork/untrusted PR jobs.
- Define backup encryption, retention, restore testing, and incident response.

## 7. DevSecOps and quality toolchain

The intended free/open tooling baseline is staged rather than all enabled on day one:

| Area                          | Tool / practice                     |
| ----------------------------- | ----------------------------------- |
| Secret detection              | Gitleaks                            |
| SAST                          | Semgrep CE                          |
| Dependency vulnerabilities    | OSV-Scanner, Dependabot             |
| Container/filesystem scanning | Trivy                               |
| DAST                          | OWASP ZAP                           |
| GitHub Actions security       | zizmor, actionlint                  |
| Supply-chain posture          | OpenSSF Scorecard                   |
| Unit/integration tests        | Jest / Vitest                       |
| Browser E2E                   | Playwright                          |
| API schema/property testing   | Schemathesis                        |
| Accessibility                 | axe-core                            |
| SBOM                          | Syft, staged                        |
| Artifact signing              | Cosign, staged                      |
| Static quality                | ESLint, Prettier, strict TypeScript |
| CI                            | GitHub Actions                      |

Verify maintenance, licensing, runner compatibility, and actual coverage before making a tool a required gate. Free tools do not eliminate GitHub Actions minute or infrastructure limits.

## 8. Required security test scenarios

- Tenant A cannot read, mutate, enumerate, export, or retrieve Tenant B resources.
- A user without a required permission is denied even if the tenant plan includes the feature.
- A tenant without an entitlement is denied even if the user has the relevant role permission.
- Public project credentials cannot mutate content or call management endpoints.
- Draft and unpublished content never appears in delivery responses.
- Revoked or rotated credentials are rejected within the documented revocation bound.
- Domain verification cannot be bypassed or reused across unauthorized projects.
- Invalid, oversized, or unsafe media uploads are rejected or quarantined.
- Rate limits apply to authentication and public delivery.
- Support access is denied without a valid grant and audited when granted.
- Authentication, session, recovery, and brute-force controls behave as specified.

## 9. Coverage targets

Candidate targets for discussion—not yet a ratified release gate:

- Line coverage: at least 80%.
- Branch coverage: at least 75%.
- Function coverage: at least 80%.
- All critical authorization, tenant-isolation, publishing, and credential lifecycle paths have explicit positive and negative tests.

Coverage percentages do not replace meaningful assertions or security review.

## 10. Vulnerability handling

Triage findings by exploitability, exposure, affected tenant boundaries, and data impact. Document accepted risk with owner, rationale, and expiry. Critical/high findings affecting authentication, tenant isolation, public delivery, secrets, or remote code execution block production release until fixed or formally risk-accepted by an authorized owner.

## 11. Production launch gate

Do not declare production-ready until security controls, tenant-isolation tests, backup/restore, monitoring, secret management, incident response, migration rollback strategy, and operational ownership are implemented and verified. This document is a baseline, not a certification.
