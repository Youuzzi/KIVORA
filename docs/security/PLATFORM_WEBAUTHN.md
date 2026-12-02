# Platform WebAuthn Security

**Status:** Credential/challenge persistence is merged in PR #35; server-side WebAuthn verification is merged in PR #36; PR #37 implements internal purpose-bound, one-time MFA step-up for support-grant actions. ADR-0007 is accepted as the policy for controlled trust-root bootstrap, credential lifecycle, dual-control recovery, and WebAuthn abuse protection. No public authentication, enrollment, recovery, or support-grant endpoints are exposed. No real PLATFORM_OWNER account or credential has been created by this proposal; bootstrap, credential lifecycle, rate limits, and abuse controls remain release gates. Rate-limit thresholds are deferred until threat modeling; controls must use atomic counters across identity, session, and canonical network dimensions and fail closed.

## Security boundary

Platform staff use WebAuthn/passkeys as the primary MFA method. User verification is mandatory and must be validated by a trusted server-side verifier. SMS is not an accepted platform MFA method. TOTP is out of scope for this increment and cannot silently satisfy the strongest governance assurance.

The existing BrowserSession.assuranceLevel = MFA_WEBAUTHN field is persisted session metadata, not proof of a fresh ceremony or purpose-bound authorization evidence. PR #36's internal service requires a currently active PLATFORM session and revalidates the exact session, user, staff identity, and role from PostgreSQL under row locks; it does not issue sessions. No public platform login, enrollment, MFA, recovery, or support-grant route may be exposed based on the current label alone.

The current credential-registration service is an authenticated enrollment path for staff who already have an active PLATFORM session and role. It cannot establish the first PLATFORM_OWNER credential because no PLATFORM session or role exists yet. Ordinary challenges are also bound to an existing PLATFORM browser session; bootstrap therefore needs dedicated challenge persistence bound to the verified candidate global user and one bootstrap attempt (plus any already-resolved staff identity), without weakening ordinary session binding. ADR-0007 requires a separate, one-time bootstrap-bound registration ceremony. That ceremony must reuse the trusted server-side cryptographic verifier without fabricating a PLATFORM session, accepting an assurance label as proof, weakening normal enrollment checks, or creating a reusable bypass. ADR-0006 currently defines step-up purposes only for support-grant actions; credential enrollment/revocation need separate closed, action-bound purposes and must not reuse support-grant evidence. The accepted operator invocation is a one-shot command in a controlled deployment environment with separately recorded approval and independent audit logging. Credential lifecycle step-up purposes remain a separate implementation requirement; no bootstrap flow or credential-lifecycle step-up contract is implemented.

## Runtime configuration

The internal verifier requires explicit deployment configuration:

- `KIVORA_WEBAUTHN_RP_ID`: a bare relying-party domain (for example, `platform.example.com`); use `localhost` only for local development.
- `KIVORA_WEBAUTHN_ALLOWED_ORIGINS`: a comma-separated allowlist of canonical HTTPS origins. HTTP is accepted only for localhost development origins. Each origin must be the RP ID itself or a subdomain of it.
- `KIVORA_WEBAUTHN_RP_NAME`: optional display name, defaulting to `KIVORA Platform` and limited to 64 characters.

The verifier fails closed when configuration is absent or malformed. It never derives RP ID or allowed origins from request headers. The configuration is read when an internal ceremony is started or completed; missing values do not prevent unrelated application modules from starting.

## Credential registry

platform_webauthn_credentials stores credentials owned by one PlatformStaffIdentity:

- Canonical base64url credential identifier, globally unique in the platform registry.
- COSE public key bytes only; never a private key.
- Signature counter as a 64-bit integer.
- Optional AAGUID, credential device type, backup-state flag, and allowlisted transports.
- Creation, last-use, and terminal revocation timestamps.

Credential identity, owner, public key, AAGUID, device type, transports, and creation time are immutable. Signature counters cannot decrease. Last-use timestamps cannot move backward. A revoked credential cannot be used or modified, and revocation cannot be reversed. Credential lifecycle operations should revoke rather than delete; historical retention and privileged database maintenance remain operational controls.

A zero or unchanged signature counter can be legitimate for synced passkeys. The database only prevents rollback; the cryptographic verifier must interpret counter behavior according to WebAuthn and authenticator characteristics.

## Ceremony challenges

platform_webauthn_challenges stores only a SHA-256 digest of a cryptographically random challenge. The raw challenge is returned to the trusted client and must not be persisted or logged.

Each challenge is bound to:

- One platform staff identity.
- One exact PLATFORM browser session belonging to that staff identity.
- One ceremony: REGISTRATION or AUTHENTICATION.
- An expiry no later than five minutes after creation. The current service issues a four-minute challenge to leave clock-skew and transaction margin.

Challenge claims cannot be changed. The internal service claims and audits a challenge in a transaction before attempting cryptographic verification; therefore invalid responses also consume the challenge and cannot be retried. Consumption is terminal and must occur once, before expiry, while the exact session and staff/user identities remain active. PostgreSQL row locks serialize concurrent consumption. Expired or consumed challenges are rejected even if cleanup has not run.

## Server-side verification contract

PR #36 enforces the following checks before accepting registration or authentication ceremonies:

1. Exact ceremony type and one-time challenge match.
2. Exact configured RP ID and strict allowed-origin match.
3. WebAuthn client-data type and challenge binding.
4. Authenticator data RP ID hash and required user-presence/user-verification flags.
5. Attestation/registration structure and credential public-key extraction for registration.
6. Signature verification against the stored public key for authentication.
7. Credential ownership, active status, and authenticator counter/backup semantics.
8. Active user, active platform staff identity, exact active platform session, and current authorization state.
9. Atomic challenge consumption and credential mutation with required security audit writes.

The verifier uses the maintained @simplewebauthn/server package pinned to 14.1.0. The package documents support for Node.js LTS 22 and higher, matching the repository runtime. Registration and authentication call the package verification functions with an expected-challenge digest callback, explicit RP ID, allowed origin(s), and requireUserVerification=true. Registration options require user verification and a discoverable credential; attestation is set to none to avoid collecting authenticator identity while still validating credential structure and user-verification flags. The supported credential algorithms are explicitly limited to ES256 and RS256. RP ID and allowed origins come from validated deployment configuration, never request headers supplied by an untrusted client.

## Purpose-bound step-up evidence (ADR-0006 / PR #37)

A successful assertion now issues an opaque 256-bit evidence token only after the verifier validates the assertion, required user verification, exact RP ID/origin, credential counter, and live session/role context.

- The authentication challenge stores a closed purpose and digest of the canonical action payload. Completion must repeat the exact same purpose and action; mismatch consumes the challenge but issues no evidence.
- The raw evidence token is returned once. PostgreSQL stores only its domain-separated SHA-256 digest.
- Evidence binds the exact staff identity, exact PLATFORM browser session, purpose, and action digest. Its lifetime is at most two minutes.
- The supported purposes are `SUPPORT_GRANT_REQUEST`, `SUPPORT_GRANT_APPROVE`, `SUPPORT_GRANT_REJECT`, `SUPPORT_GRANT_CANCEL`, `SUPPORT_GRANT_REVOKE`, and `SUPPORT_GRANT_METADATA_READ`.
- The canonical action digest covers the organization/case/reason/duration for requests; request/decision/reason for approval or rejection; request/reason for cancellation; grant/reason for revocation; and grant ID for metadata reads.
- The support-grant service consumes evidence exactly once in the same transaction as the protected action/access event and success audit. It locks and revalidates the active session, user, staff identity, and current role.
- Missing, expired, replayed, cross-session, wrong-purpose, changed-action, revoked-session, and revoked-role evidence is denied. Auth-data or audit persistence failures fail closed.

The evidence service is internal only. It does not make a session assurance label a substitute for fresh proof and does not add public routes.

## Audit and exposure

Credential registration, successful authentication, failed verification, step-up issuance, step-up consumption, and step-up denial require security audit events in the same transaction as the relevant state change where applicable. Audit metadata must never include raw challenges, credential assertions, attestation objects, public-key bytes, tokens, OTPs, or recovery secrets.

PR #37 adds no HTTP routes. Support-grant service operations now require purpose-bound evidence internally, but no support-grant HTTP route may be exposed until initial trust-root bootstrap, credential enrollment/revocation/recovery, rate limits, abuse controls, and end-to-end HTTP security tests are complete.
