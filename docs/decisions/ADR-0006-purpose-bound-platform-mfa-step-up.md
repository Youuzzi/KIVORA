# ADR-0006: Purpose-Bound Platform MFA Step-Up Evidence

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decision owners:** Product owner and engineering owner
- **Related documents:** [ADR-0005](ADR-0005-platform-webauthn-verifier.md), [Platform WebAuthn Security](../security/PLATFORM_WEBAUTHN.md), [Support Grant Lifecycle](../architecture/SUPPORT_GRANT_LIFECYCLE.md), [Security Audit Events](../architecture/SECURITY_AUDIT_EVENTS.md)

## Context

ADR-0005 and PR #36 establish real server-side WebAuthn registration and assertion verification. A valid WebAuthn assertion proves control of an enrolled authenticator, but a generic successful assertion must not authorize an arbitrary privileged action. A persisted `BrowserSession.assuranceLevel = MFA_WEBAUTHN` value is also not evidence that a fresh ceremony was completed for the action currently being attempted.

Support-grant operations are privileged platform actions. Their authorization must be bound to the exact staff identity, browser session, action purpose, and normalized action payload. Evidence must be short-lived, one-time, replay-resistant, auditable, and checked against current database authority at consumption time.

## Decision

1. **Use a closed purpose allowlist.** The initial purposes are `SUPPORT_GRANT_REQUEST`, `SUPPORT_GRANT_APPROVE`, `SUPPORT_GRANT_REJECT`, `SUPPORT_GRANT_CANCEL`, `SUPPORT_GRANT_REVOKE`, and `SUPPORT_GRANT_METADATA_READ`. Approval and rejection are distinct purposes. No wildcard or caller-defined purpose is accepted.
2. **Bind the WebAuthn challenge to the action.** Authentication challenges persist both the purpose and a SHA-256 digest of a canonical, validated action payload. Completion must present the same purpose and action digest. A mismatch consumes the challenge and fails without issuing step-up evidence.
3. **Issue opaque evidence only after successful verification.** After signature verification, RP ID/origin checks, required user verification, credential-counter validation, and live session/role revalidation, generate a cryptographically random 256-bit token. Return the raw token once; persist only its domain-separated SHA-256 digest.
4. **Bind evidence to the exact principal.** Each evidence row is bound to one active platform staff identity, one exact PLATFORM browser session, one closed purpose, and one action digest. Composite foreign-key and PostgreSQL trigger invariants enforce the staff/session relationship and current active session context.
5. **Use a two-minute maximum lifetime.** Evidence expiry is evaluated against PostgreSQL time. The database rejects evidence whose lifetime exceeds two minutes or whose verification timestamp is in the future.
6. **Consume once in the business transaction.** The support-grant service locks the active platform session and evidence row, revalidates the current user, staff identity, role assignment, expiry, purpose, and action digest, then marks evidence consumed. Consumption, the protected support-grant operation/access event, and their success audit events commit in the same transaction. A failed transaction commits neither the action nor evidence consumption.
7. **Fail closed.** Missing, malformed, expired, consumed, wrong-session, wrong-staff, wrong-purpose, or changed-action evidence denies the operation. Authentication-data read failures and audit persistence failures abort the transaction. Denials produce bounded audit events without storing tokens or action payloads.
8. **Recheck action permissions.** The WebAuthn challenge flow maps each purpose to its required platform permission. The support-grant service independently performs its normal permission check and live database role revalidation at action time.
9. **Keep audit metadata bounded.** Record the closed `mfaPurpose` value and `authMethod=WEBAUTHN` for issuance, consumption, and denial. Never record raw evidence tokens, token digests, action digests, challenges, assertions, public-key bytes, reasons, or request bodies.
10. **Do not expose endpoints yet.** This increment adds internal services only. Public login, credential enrollment/revocation, recovery, MFA, and support-grant endpoints remain blocked until initial trust-root bootstrap, enrollment/recovery lifecycle, rate limits, abuse controls, and end-to-end HTTP security tests are complete.

## Canonical action binding

- Request: organization ID, case reference, reason, and requested duration.
- Approve/reject: request ID and decision reason, with a separate purpose for each decision.
- Cancel: request ID and cancellation reason.
- Revoke: grant ID and revocation reason.
- Metadata read: grant ID.

Canonicalization validates and normalizes values before hashing. The evidence table stores only the digest; it does not duplicate free-form action values.

## Consequences and trade-offs

- A valid WebAuthn assertion cannot be reused for a different operation or modified payload.
- Two-minute evidence reduces the window for stolen-token use; users must repeat MFA if the action is not completed in time.
- Evidence consumption is atomic with the protected action. If the business transaction rolls back, the token remains unconsumed until expiry because no protected action committed.
- Multiple separately verified evidence tokens may exist for the same purpose/action; each token is independently one-time. Business lifecycle constraints remain responsible for preventing invalid duplicate state transitions.
- Credential bootstrap, credential recovery, and credential revocation require their own explicit operational and step-up contracts before endpoint exposure.

## Verification required

- PostgreSQL enforces purpose/action pairing on authentication challenges, immutable evidence claims, exact staff/session binding, two-minute expiry, one-time consumption, and append-only evidence.
- Tests cover exact action binding, wrong purpose/action, expiry, replay, cross-session use, revoked session/role, concurrent consumption, and audit-failure rollback.
- Support-grant tests prove that request, approve/reject, cancel, revoke, and metadata-read operations reject missing or mismatched evidence.
- WebAuthn tests use real generated ES256 assertions and prove that only a successfully verified assertion can issue evidence.
- No public HTTP route is introduced by this ADR.
