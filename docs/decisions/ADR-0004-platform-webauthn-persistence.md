# ADR-0004: Platform WebAuthn Credential and Challenge Persistence

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decision owners:** Product owner and engineering owner
- **Related documents:** [ADR-0003](ADR-0003-stage-2-schema-security-decisions.md), [Platform WebAuthn Security](../security/PLATFORM_WEBAUTHN.md), [Support Grant Lifecycle](../architecture/SUPPORT_GRANT_LIFECYCLE.md)

## Context

ADR-0003 establishes WebAuthn/passkeys as the primary MFA method for privileged platform staff, requires server-side user verification, and requires purpose-bound fresh step-up for high-risk governance actions. The existing platform session schema has an MFA_WEBAUTHN assurance label, but the repository does not yet contain a credential registry or a server-side ceremony verifier. A persisted assurance label is not evidence that a WebAuthn ceremony was cryptographically verified.

The first implementation increment must establish durable, tenant-independent platform credential and ceremony state without exposing endpoints or pretending that persistence is verification.

## Decision

1. **Platform-only credential ownership.** Store WebAuthn credentials against one PlatformStaffIdentity. Credential identifiers are globally unique within the platform registry. A credential cannot be reassigned to another staff identity.
2. **Public material only.** Persist the credential identifier, COSE public key bytes, signature counter, AAGUID, authenticator device/back-up metadata, supported transports, and lifecycle timestamps. Never persist private keys, raw attestation objects, raw authenticator assertions, or client response bodies.
3. **Short-lived challenge persistence.** Store only a SHA-256 digest of a cryptographically random challenge. Bind each challenge to the exact platform staff identity, exact PLATFORM browser session, and one ceremony type (REGISTRATION or AUTHENTICATION). A challenge expires within five minutes and can be consumed once.
4. **Database-enforced lifecycle.** Credential identity/public-key claims are immutable; signature counters cannot decrease; last-use timestamps are monotonic; credential revocation is terminal. Challenge claims are immutable; consumption is a one-time transition that rechecks the bound session and active staff/user state while holding row locks.
5. **No premature verification claim.** Database constraints do not verify WebAuthn signatures, attestation, origin, RP ID, challenge response, authenticator flags, or user verification. Only a trusted server-side verifier may create a credential or consume a challenge after validating the full ceremony.
6. **No HTTP surface.** This persistence increment introduces no registration, login, MFA, recovery, or support-grant routes. Public endpoints remain blocked until cryptographic verification, purpose-bound step-up evidence, authorization integration, audit behavior, and abuse controls are implemented and reviewed.

## Consequences and trade-offs

- Credential material is public-key material, but remains security-sensitive and is protected from reassignment and mutation.
- A zero signature counter is valid for some synced/multi-device passkeys. Persistence therefore prevents counter decreases but does not independently reject equal or zero counters. The verifier must apply WebAuthn counter semantics and risk policy.
- A challenge is session-bound to prevent cross-session and cross-staff replay. Ceremony validation must also bind the configured RP ID and exact allowed origin.
- Expired/consumed challenge cleanup is operational hygiene only; expiry and consumption checks must deny use even if cleanup has not run.
- Purpose binding is deliberately separate from the WebAuthn ceremony challenge. A later step-up evidence record must additionally bind the verified result to an exact action/purpose and enforce short freshness and one-time consumption.

## Verification required

- PostgreSQL migration and Prisma schema validation.
- Positive credential and challenge persistence tests.
- Negative tests for inactive staff, duplicate credential IDs, immutable key claims, counter rollback, terminal revocation, cross-staff/session binding, excessive challenge lifetime, immutable challenge claims, expired/replayed consumption, revoked session, and concurrent consumption.
- CI migration, formatting, lint, typecheck, build, and workspace test success.
- Separate security review of cryptographic verifier behavior before any HTTP endpoint is introduced.
