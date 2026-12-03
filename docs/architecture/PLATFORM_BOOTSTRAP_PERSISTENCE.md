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

This is not the bootstrap ceremony implementation. No browser session is created or accepted as a bootstrap substitute. The future operator-controlled flow must independently verify identity proofing, use the existing WebAuthn cryptographic verifier with configured RP ID/origins and user verification, bind the assertion to the exact candidate and attempt, then atomically create the credential, first `PLATFORM_OWNER` assignment, completed state, and audit event. Concurrency, rollback, replay, and denial tests are required before operational use.

Recovery custody and reviewer quorum remain governed by ADR-0007 and are not represented as application-held secrets by this migration.
