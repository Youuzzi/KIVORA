# Platform bootstrap persistence

**Status:** Persistence contract implemented; ceremony orchestration and operator invocation remain pending.

This migration establishes database-enforced persistence primitives for the accepted [ADR-0007](../decisions/ADR-0007-platform-trust-root-bootstrap-and-recovery.md). It deliberately does not create an account, credential, recovery secret, production owner, public route, or operator command.

## Persisted state

- A singleton `platform_bootstrap_state` row is inserted as `UNINITIALIZED`; the primary key and check constraint permit only key `1`.
- State can progress to `COMPLETED` or `RECOVERY_REQUIRED`. A completed state is terminal and cannot be reset or edited.
- Completion requires a timestamp and the resulting owner staff identity. The row is intended to be locked by the future bootstrap coordinator in the same transaction as credential creation, owner role assignment, and audit insertion.
- `platform_bootstrap_challenges` stores only a SHA-256 challenge digest, candidate global user, matching platform staff identity, unique attempt identifier, expiry, and one-time consumption timestamp. Raw WebAuthn challenges are never persisted.
- Challenge insertion requires an active user with verified email and an active PlatformStaffIdentity belonging to that exact user. Challenges expire within five minutes, cannot be changed after insertion, and can be consumed only once while bootstrap remains uninitialized.

## Deliberate non-goals and next gates

This is not the bootstrap ceremony implementation. No browser session is created or accepted as a bootstrap substitute. The future operator-controlled flow must independently verify identity proofing, use the existing WebAuthn cryptographic verifier with configured RP ID/origins and user verification, bind the assertion to the exact candidate and attempt, then atomically create the credential, first `PLATFORM_OWNER` assignment, completed state, and audit event. Concurrency, rollback, replay, and denial tests are required before operational use.

Recovery custody and reviewer quorum remain governed by ADR-0007 and are not represented as application-held secrets by this migration.
