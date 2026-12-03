# CUSTOMER WebAuthn MFA and Step-Up Persistence

**Status:** CUSTOMER credential, challenge, and purpose-bound step-up evidence persistence, an internal transactional evidence-consumption service, an internal cryptographic verifier, and internal assertion challenge/evidence orchestration are implemented. Credential enrollment, authenticated HTTP ceremony routes, and adoption by high-risk mutation services remain pending.  
**Scope:** CUSTOMER user credentials and tenant/session-bound MFA evidence.  
**Security boundary:** CUSTOMER MFA uses dedicated tables and never reuses PLATFORM credential, challenge, or evidence records.

## 1. Credential ownership

WebAuthn credentials are user-global because a customer identity may belong to multiple organizations. Each credential is bound to one active user and stores only public authenticator material:

- Unique opaque credential identifier.
- Public key bytes.
- Signature counter.
- AAGUID, authenticator device type, backup state, and supported transports.
- Creation, last-used, and revocation timestamps.

Credential identity and public-key claims are immutable. Signature counters and last-used timestamps are monotonic. Revocation is terminal, and records cannot be deleted; credential removal is represented by revocation. The persistence layer never stores authenticator private keys or raw WebAuthn challenges.

## 2. Session- and membership-bound challenges

A CUSTOMER WebAuthn challenge is bound to all of the following:

- Active user.
- Active organization membership.
- CUSTOMER browser session.
- CUSTOMER principal domain.
- Registration or authentication ceremony.
- Digest of the random WebAuthn challenge.
- Expiry no later than five minutes after creation.

Database triggers lock and revalidate the exact active user, organization, membership, and CUSTOMER browser session when a challenge is created or consumed. A challenge cannot be moved between users, organizations, memberships, or sessions. Challenge claims are immutable, consumption is one-time, and challenge history is append-only.

Registration challenges carry no step-up purpose or action digest. Authentication challenges must carry a typed purpose and a SHA-256 action digest. This prevents a generic authentication assertion from being reused for a different sensitive action.

## 3. Purpose-bound step-up evidence

The persistence model supports these high-risk CUSTOMER action purposes:

- `ORGANIZATION_OWNERSHIP_TRANSFER`
- `MEMBER_SUSPEND`
- `MEMBER_REMOVE`
- `ROLE_ASSIGN`
- `CREDENTIAL_CREATE`
- `CREDENTIAL_ROTATE`
- `CREDENTIAL_REVOKE`

A step-up evidence record is accepted only when it references the exact consumed authentication challenge and matches its user, organization, membership, browser session, purpose, and action digest.

The evidence stores only a unique token digest, not a raw bearer secret. Evidence expires within two minutes of verification, can be consumed once, and is append-only. Consumption revalidates the same active CUSTOMER context. A different purpose, action digest, tenant, membership, session, expired challenge, or revoked session is rejected by database enforcement.

The CUSTOMER principal now carries the server-resolved browser session ID internally. It is not returned to the browser and is not accepted from request input.

## 4. Platform separation

PLATFORM WebAuthn continues to use its dedicated platform staff identity, platform challenge, and platform step-up evidence tables. CUSTOMER records have separate enums, models, constraints, and database triggers. A PLATFORM credential or challenge cannot satisfy a CUSTOMER session or membership binding.

## 5. Audit purpose allowlist

The append-only security audit service and PostgreSQL audit trigger accept the closed CUSTOMER MFA purpose set independently from the PLATFORM support-grant purpose set. CUSTOMER audit metadata cannot use PLATFORM-only purposes, and unknown purpose strings remain rejected. This allowlist is maintained alongside the typed CUSTOMER purpose enum so future additions require an explicit schema/service/test change.

## 6. Implemented and pending behavior

Implemented in this increment:

- Dedicated CUSTOMER WebAuthn credential persistence.
- Dedicated CUSTOMER WebAuthn challenge persistence.
- Purpose-bound CUSTOMER step-up evidence persistence.
- Database-level active-session and active-membership revalidation.
- Immutable credential/challenge/evidence claims, monotonic counters, terminal revocation, one-time consumption, and append-only history.
- PostgreSQL integration tests for tenant/session binding, challenge purpose, expiry, counter monotonicity, evidence matching, and replay/concurrency denial.
- Internal `CustomerMfaStepUpService.consume` revalidates the exact active CUSTOMER session and membership, verifies purpose/action digest and authorization policy, consumes evidence once, and writes the audit event in the caller transaction.
- Internal `CustomerWebAuthnVerifier` uses the pinned `@simplewebauthn/server` implementation for registration and assertion cryptographic verification, exact configured RP ID/origin values, mandatory user verification, ES256/RS256 registration algorithms, a 64 KiB response bound, digest-only challenge matching, and validated normalized credential/assertion results.
- CUSTOMER relying-party settings use a separate explicit environment namespace (`KIVORA_CUSTOMER_WEBAUTHN_*`) and fail closed when missing or invalid.
- Internal `CustomerWebAuthnService.beginAuthentication` checks the eventual action permission, issues a short-lived challenge bound to the exact CUSTOMER user, organization, membership, and browser session, and records a purpose/action digest.
- Internal `CustomerWebAuthnService.completeAuthentication` consumes the challenge before verification, verifies the assertion through `CustomerWebAuthnVerifier`, re-locks and revalidates the session and credential state, enforces non-decreasing signature counters, updates authenticator metadata, and issues a two-minute opaque step-up token digest with transactional audit events.
- The orchestration integration tests cover challenge binding, assertion completion, counter rollback, one-time evidence consumption, and replay rejection.

Still pending:

1. CUSTOMER registration ceremony and credential enrollment, including a safe first-passkey authorization/re-authentication gate.
2. Authenticated CUSTOMER WebAuthn HTTP routes with exact Origin and session-cookie protections; no route is mounted by the internal service increment.
3. Adopt the internal consumption service in each high-risk mutation service so evidence consumption, mutation, and audit event commit or roll back together.
4. Customer recovery and credential-loss workflows with independently governed recovery controls.

No CUSTOMER WebAuthn endpoint is mounted by this increment. The internal assertion service does not enroll a credential, create a CUSTOMER MFA session, or expose a high-risk mutation route. The step-up consumption service is transaction-bound. Callers should first read target membership details without locking them, call the service (which locks the session, user, organization, and current membership), then lock and revalidate the target membership before mutating it. This consistent lock order avoids resource/session lock inversion and ensures the action digest is based on the actual target. On denial, callers must commit the denial audit result without performing the mutation, then return the HTTP denial outside the transaction; throwing inside the transaction would roll back the denial audit. On success, the protected mutation and evidence consumption must commit in the same transaction. The existing authorization policy continues to deny high-risk operations unless a trusted server-side step-up decision is supplied; clients cannot assert that evidence themselves.
