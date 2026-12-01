# Transactional Email Outbox

**Status:** Persistence foundation, AES-256-GCM encryption core, and transactional outbox application service are implemented. The service is not yet invoked by identity/invitation workflows and no delivery worker/provider is active; production KMS integration remains pending.

## Purpose

Authentication and invitation workflows must commit their state changes without depending on an SMTP/provider network call. They write an encrypted email message to this outbox in the same database transaction as the workflow state. A separate worker will claim messages, deliver them, and record retry or terminal outcomes.

## Persisted contract

Each row contains a canonical recipient address, a constrained template key, authenticated-encryption ciphertext, encryption-key version, delivery state, attempt limits, scheduling time, optional lease, provider message identifier, and a bounded error code.

- Only encrypted payload bytes are stored. The application must encrypt template variables and any bearer verification/reset/invitation URL before insertion using authenticated encryption (AEAD), with a managed key and explicit key version.
- Encryption keys must come from a secret/KMS boundary, never source control or the database. Rotation must retain decryption support for pending rows until they are delivered or dead-lettered.
- Never persist raw SMTP/provider credentials or log decrypted payloads, bearer tokens, full URLs, ciphertext, or encryption keys.
- Template keys are identifiers, not arbitrary templates supplied by callers. Template rendering and recipient policy belong to the application layer.
- The outbox row must be inserted in the same database transaction as the identity/invitation mutation that requires the email. Do not call an external provider inside that transaction.

## Delivery lifecycle

Allowed transitions are PENDING -> PROCESSING -> SENT, PROCESSING -> PENDING for a retry, and PROCESSING -> DEAD when attempts are exhausted. A processing row requires both a lease timestamp and an unpredictable lock token. Non-processing rows cannot retain a lease. A worker must claim rows with a short transaction and row-level locking (FOR UPDATE SKIP LOCKED), increment attempts atomically, and use the lock token in conditional completion updates so a stale worker cannot overwrite a newer lease.

- Retry scheduling uses bounded exponential backoff with jitter and a maximum attempt count.
- A lease expiry permits recovery after worker crashes; the next worker must replace the lease token before delivery.
- SENT and DEAD are terminal. Provider message IDs and bounded error codes are operational metadata, not message content.
- Provider delivery is at-least-once: a crash after provider acceptance but before marking SENT can cause a duplicate. Use provider idempotency keys where supported and design templates/flows to tolerate duplicate delivery. Do not claim exactly-once email delivery.

## Explicit non-goals in this increment

This migration does not add a worker, SMTP provider, scheduling loop, template renderer, rate limiter, or public authentication endpoints. The separate encryption core is tested but is not yet wired into persistence. Production KMS integration and secret injection, transactional application-service wiring, and provider delivery remain required before the outbox is used for real messages. The persistence tests validate database invariants and state transitions against PostgreSQL; the encryption tests validate the standalone AEAD core, not end-to-end delivery.

## Verification required before production use

- AEAD encrypt/decrypt tests, tamper detection, key version rotation, and no plaintext persistence/logging (standalone core tests now exist; integration verification remains pending).
- Concurrent worker claim tests proving one active lease per message and stale-worker completion rejection.
- Retry/backoff, lease expiry/recovery, max-attempt dead-letter, and provider timeout tests.
- Transactional integration tests proving workflow mutation and outbox insertion commit or roll back together.
- Provider idempotency behavior and duplicate-delivery documentation.
- Monitoring for queue age, retries, dead-letter count, and worker health.
