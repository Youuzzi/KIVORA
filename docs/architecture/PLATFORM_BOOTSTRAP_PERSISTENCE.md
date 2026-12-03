# Platform bootstrap persistence

**Status:** Persistence contract implemented; ceremony orchestration and operator invocation remain pending.

This migration establishes database-enforced persistence primitives for the accepted [ADR-0007](../decisions/ADR-0007-platform-trust-root-bootstrap-and-recovery.md). It deliberately does not create an account, credential, recovery secret, production owner, public route, or operator command.

## Persisted state

- A singleton `platform_bootstrap_state` row is inserted as `UNINITIALIZED`; the primary key and check constraint permit only key `1`.
- State can progress to `COMPLETED` or `RECOVERY_REQUIRED`. A completed state is terminal and cannot be reset or edited.
- Completion requires a timestamp and the resulting owner staff identity. The row is intended to be locked by the future bootstrap coordinator in the same transaction as credential creation, owner role assignment, and audit insertion.
- `platform_bootstrap_challenges` stores only a SHA-256 challenge digest, candidate global user, matching platform staff identity, unique attempt identifier, expiry, and one-time consumption timestamp. Raw WebAuthn challenges are never persisted.
- Challenge insertion requires an active user with verified email and an active PlatformStaffIdentity belonging to that exact user. Challenges expire within five minutes, cannot be changed after insertion, and can be consumed only once while bootstrap remains uninitialized.

## Role assignment provenance

The initial owner assignment has no pre-existing platform staff actor. It must not fabricate an assigner, reuse the candidate as their own assigner, or weaken ordinary governance checks.

The role-assignment model therefore distinguishes two immutable sources:

- `STAFF_GOVERNANCE` is the default for all ordinary role changes. It requires a non-null, distinct, active assigning staff identity.
- `TRUST_ROOT_BOOTSTRAP` is reserved for the first `PLATFORM_OWNER` assignment. It requires a null staff assigner, an active email-verified global user, the matching active staff identity, an uninitialized singleton state, and a recently consumed challenge bound to that exact candidate and staff identity.

A partial unique index permits at most one `TRUST_ROOT_BOOTSTRAP` assignment in the lifetime of the database. The source and assignment claims are immutable. The database now rejects transition to `COMPLETED` unless the same candidate has a fresh consumed challenge, an active `TRUST_ROOT_BOOTSTRAP` owner assignment, a non-revoked WebAuthn credential, and a matching SYSTEM audit event correlated by the challenge attempt ID. The bootstrap role row, credential, audit event, consumed challenge, and state transition must be committed in the same coordinator transaction. The bootstrap assignment's actor attribution is `SYSTEM` plus the separately captured operator/reviewer evidence; it is not a general role-assignment bypass.

After bootstrap, ordinary `STAFF_GOVERNANCE` remains the only permitted role-assignment source. Multiple `PLATFORM_OWNER` identities may still be delegated through normal governance under ADR-0002.

## Deliberate non-goals and next gates

This is not the bootstrap ceremony implementation. A reusable `PlatformBootstrapWebAuthnVerifier` now performs server-side registration verification against the configured RP ID and exact allowed origins, requires user verification, bounds response size, validates credential material, and compares the challenge digest in constant time. Ordinary enrollment uses the same verifier, but still retains its existing active-session, authorization, challenge-consumption, and audit requirements. The verifier deliberately performs no persistence, session creation, authorization, or challenge consumption. The future operator-controlled flow must independently verify identity proofing and reviewer approval, bind its challenge to the exact candidate and attempt, then atomically create the credential, first `PLATFORM_OWNER` assignment, completed state, and audit event. Concurrency, rollback, replay, and denial tests are required before operational use.

Recovery custody and reviewer quorum remain governed by ADR-0007 and are not represented as application-held secrets by this migration.

## Shared WebAuthn registration verifier

`PlatformBootstrapWebAuthnVerifier` is an internal cryptographic boundary shared by normal platform enrollment and the future trust-root ceremony. It verifies the registration response with the configured RP ID and allowed origins, requires authenticator user verification, enforces a 64 KiB response ceiling, validates the credential identifier/public key/counter/AAGUID fields, and compares the SHA-256 challenge digest using a constant-time comparison.

The verifier is intentionally not a coordinator: it does not issue or consume a challenge, authorize a caller, create a browser session, persist a credential, or write audit events. Normal enrollment continues to enforce its active PLATFORM session and role checks before and after verification. The future bootstrap coordinator must independently prove the candidate/reviewer/operator evidence and consume the candidate-bound database challenge in the same transaction that persists the credential, trust-root role, SYSTEM audit event, and completed state.

## Trusted external evidence boundary

The API now defines an internal `PlatformBootstrapEvidenceProvider` contract for identity-proofing verification, two-reviewer approval verification, and durable independent audit recording. The contract returns verified, candidate- and attempt-bound evidence rather than allowing a future coordinator to interpret caller-supplied booleans or reference strings as proof.

`FailClosedPlatformBootstrapEvidenceProvider` is the safe default implementation for environments without approved integrations. Every operation rejects; in particular, it cannot report that identity proofing, reviewer approval, or independent audit recording succeeded. It is not registered as a production ceremony or exposed through HTTP. The coordinator must not be enabled until concrete adapters validate evidence against independently controlled authoritative systems and durably record operator identity, reviewer identities, candidate, attempt, outcome, timestamp, and reason outside the application database.

The two reviewer identities are represented as a fixed pair in the verified result. The future coordinator must additionally enforce that both identities are distinct from one another and from the candidate, and that their appointments were valid before the attempt. This provider contract is an integration boundary, not proof that such an external service currently exists.


## Operator authorization and controlled invocation contract

The evidence-provider boundary also requires verification of the operator's authorization for a specific attempt. A future implementation must establish that the invocation originates from an approved controlled deployment environment and bind the verified operator identity to the same attempt used for candidate proofing, reviewer approvals, challenge issuance, and independent audit records. A caller-provided operator name or environment label is not proof.

The fail-closed provider rejects operator verification just as it rejects proofing, reviewer approval, and independent audit operations. Consequently, adding an internal challenge issuer before this adapter exists would create an invocation path without an authenticated operator trust boundary. Challenge issuance remains blocked until a concrete adapter can validate operator authorization and the independent audit sink can durably record the attempt lifecycle. Reviewer adapters must validate prior appointment and separation of duties, including distinct reviewers who are neither the candidate nor the operator.
