# Platform WebAuthn Security

**Status:** Credential and challenge persistence is merged in PR #35. PR #36 adds internal server-side ceremony verification using the pinned @simplewebauthn/server 14.1.0 package. Purpose-bound step-up and public authentication endpoints remain unimplemented. This document does not claim that the entire MFA release gate is complete.

## Security boundary

Platform staff use WebAuthn/passkeys as the primary MFA method. User verification is mandatory and must be validated by a trusted server-side verifier. SMS is not an accepted platform MFA method. TOTP is out of scope for this increment and cannot silently satisfy the strongest governance assurance.

The existing BrowserSession.assuranceLevel = MFA_WEBAUTHN field is persisted session metadata, not proof of a fresh ceremony or purpose-bound authorization evidence. PR #36's internal service requires a currently active PLATFORM session and revalidates the exact session, user, staff identity, and role from PostgreSQL under row locks; it does not issue sessions. No public platform login, enrollment, MFA, recovery, or support-grant route may be exposed based on the current label alone.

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

## Required server-side verification

Before creating a credential or consuming a challenge, the future verifier must validate at minimum:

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

## Purpose-bound step-up is a separate gate

A valid authentication ceremony is not automatically authorization for every privileged action. The next increment must issue short-lived, one-time step-up evidence bound to the exact staff identity, session, and closed purpose/action identifier. At minimum, support-grant request, approval/rejection, revoke, and metadata-read use must have distinct purposes. Consumption must revalidate session, user, staff status, current role, and purpose under transaction locks; replay, cross-session use, expiry, and audit failure must fail closed.

## Audit and exposure

Credential registration, credential revocation, successful authentication, failed verification, and step-up issuance/consumption require security audit events in the same transaction as the relevant state change where applicable. Audit metadata must never include raw challenges, credential assertions, attestation objects, public-key bytes, tokens, OTPs, or recovery secrets.

This persistence increment adds no HTTP routes and does not enable support-grant use. Do not relax the current release gate until cryptographic verification and purpose-bound step-up have passed positive, negative, replay, concurrency, and PostgreSQL integration tests.
