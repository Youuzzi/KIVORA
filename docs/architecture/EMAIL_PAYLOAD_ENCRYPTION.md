# Email Payload Encryption

**Status:** AES-256-GCM application encryption core implemented; production key-management integration and delivery wiring remain pending.

## Cryptographic contract

- Use Node.js' cryptographic implementation of AES-256-GCM with a fresh, cryptographically random 96-bit nonce for every encryption and a 128-bit authentication tag.
- The binary envelope is format-version byte, nonce, authentication tag, then ciphertext. The format version is independent of the key version stored in the outbox row.
- Authenticated additional data binds the envelope to the outbox message ID, canonical recipient, template key, envelope format, and encryption key version. Copying ciphertext to another message or changing its routing metadata therefore fails authentication.
- Only JSON-serializable payloads up to 256 KiB are accepted. Decryption accepts Uint8Array values, including Prisma PostgreSQL Bytes results. Plaintext is not returned in errors and must never be logged.
- Decryption fails closed for malformed envelopes, unknown key versions, modified ciphertext, invalid tags, or mismatched associated data. Do not add plaintext fallback or attempt unauthenticated decryption.

## Key provider and rotation

The encryption service depends on an EmailEncryptionKeyProvider contract, not directly on environment variables or a cloud vendor. The included environment adapter reads:

- EMAIL_OUTBOX_ACTIVE_KEY_VERSION: the key version used for new messages.
- EMAIL_OUTBOX_ENCRYPTION_KEYS: a JSON object mapping version identifiers to base64-encoded, exactly 32-byte keys.

The adapter validates the complete key ring and active version and returns defensive copies of key bytes. Keep old keys available for decryption until every message encrypted with that version has been sent or securely retired. Rotation adds a new key version and changes the active version; it does not rewrite ciphertext in place.

The environment adapter is a configuration adapter, not a KMS. Production deployment must inject keys from a managed secret/KMS boundary, restrict access to the API/worker identities, support rotation and audit, and never place actual key material in source control, database rows, logs, or ordinary application telemetry. A dedicated KMS-backed provider can implement the same interface without changing the AEAD service.

## Integration boundary

The current increment is a tested cryptographic core only. It is not yet wired to EmailOutboxMessage persistence, authentication workflows, or a delivery worker. The future outbox application service must generate the message UUID before encryption, canonicalize the recipient and template key, encrypt with those exact values as authenticated context, then insert ciphertext and key version in the same database transaction as the workflow mutation.

The delivery worker must load the recorded key version, decrypt only after acquiring a valid lease, validate the template payload shape, render from trusted templates, and avoid logging plaintext or bearer URLs. Key access failures must leave the message retryable or fail the worker closed; they must never trigger plaintext delivery.

## Verification

The API test suite covers round-trip encryption, nonce uniqueness, tamper detection, associated-data binding, key-version rotation, unavailable key versions, invalid configuration, canonical context, and payload size/serialization limits. These tests do not establish KMS integration, secret-injection policy, operational key rotation, or end-to-end provider delivery.
