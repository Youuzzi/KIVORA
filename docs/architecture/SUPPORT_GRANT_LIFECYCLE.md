# Platform Support Grant Lifecycle

**Status:** Support-grant persistence and lifecycle enforcement are merged in PRs #33–#34; WebAuthn persistence and verification are merged in PRs #35–#36; PR #37 adds purpose-bound, one-time fresh MFA enforcement to every internal support-grant operation. No support-grant HTTP endpoints or tenant-content access are exposed.

## Security boundary

A `PLATFORM_SUPPORT` role never grants tenant access by itself. A support grant is a separate, explicit, approved, time-limited authorization artifact. It does not create a customer membership, impersonate a customer, or convert a platform principal into a customer principal.

The initial persisted scope is deliberately limited to `ORGANIZATION_METADATA_READ` for one active organization. It does not include content entries, schemas, media, project configuration, credentials, billing data, user identity data, authentication/recovery data, exports, or writes. Future resource types require their own typed scope tables with tenant-safe foreign keys and an approved field-redaction policy; do not add a generic polymorphic resource ID.

`PLATFORM_SUPPORT` has no direct `platform.tenant.metadata.read` permission. It must use `platform.support.grant.use` with a currently effective grant created for that exact requester. Support staff may revoke only their own grants; `PLATFORM_OWNER`, `PLATFORM_ADMIN`, and `PLATFORM_SECURITY_ADMIN` may revoke any grant. Approval is limited to a different active `PLATFORM_ADMIN` or `PLATFORM_SECURITY_ADMIN`; `PLATFORM_OWNER` is not an approver.

## Lifecycle

1. A currently active `PLATFORM_SUPPORT` staff identity submits a request for one organization, one case reference, a reason, the fixed read-only scope, and an expiry.
2. The request is `PENDING`. The requester may cancel only their own pending request.
3. A different active `PLATFORM_ADMIN` or `PLATFORM_SECURITY_ADMIN` approves or rejects it. The immutable approval decision transitions the request to `APPROVED` or `REJECTED`.
4. An approved request may create exactly one grant. The grant expiry cannot exceed the requested expiry or 60 minutes from activation.
5. The requester may revoke their own grant. `PLATFORM_OWNER`, `PLATFORM_ADMIN`, or `PLATFORM_SECURITY_ADMIN` may revoke any grant. Revocation is terminal.
6. Every access must revalidate the current requester identity and role, organization state, approved request, grant scope, effective time, expiry, and revocation state. Each successful access creates an append-only access event and a security audit event in the same transaction.

## Time policy

- Default requested duration: 30 minutes (applied by the lifecycle service).
- Maximum requested or granted duration: 60 minutes.
- A grant is effective immediately after approval and grant creation; it is never future-dated.
- Expiry is evaluated against database time on every access. No background cleanup is required for expiry to deny access.
- Revocation is immediate because access is checked on every request; no cached grant decision may outlive the request.

## Purpose-bound MFA requirements

Every support-grant operation requires a fresh WebAuthn step-up token bound to the exact action payload:

| Operation     | Required purpose              | Bound action data                              |
| ------------- | ----------------------------- | ---------------------------------------------- |
| Request       | `SUPPORT_GRANT_REQUEST`       | Organization, case reference, reason, duration |
| Approve       | `SUPPORT_GRANT_APPROVE`       | Request ID, decision reason                    |
| Reject        | `SUPPORT_GRANT_REJECT`        | Request ID, decision reason                    |
| Cancel        | `SUPPORT_GRANT_CANCEL`        | Request ID, cancellation reason                |
| Revoke        | `SUPPORT_GRANT_REVOKE`        | Grant ID, revocation reason                    |
| Metadata read | `SUPPORT_GRANT_METADATA_READ` | Grant ID                                       |

Evidence is bound to the exact active platform staff identity and browser session. The raw 256-bit token is returned once; only its digest is stored. Evidence expires no later than two minutes after verification and can be consumed once. The service revalidates the session, user, staff status, active role, purpose, action digest, expiry, and consumption state under PostgreSQL row locks.

Evidence consumption, the support-grant mutation or access event, and success audit events share one transaction. Invalid evidence writes a bounded denial event and denies the operation. If authorization data or audit persistence cannot be read or written, the transaction fails closed. The persisted session assurance flag is never accepted as fresh action-specific proof.

## Persistence invariants

- Request claims (tenant, requester, case reference, reason, scope, requested expiry) are immutable after insertion.
- A request can leave `PENDING` only once: approval, rejection, or requester cancellation.
- One immutable approval row exists per request; requester and approver must differ.
- Approval is restricted to active `PLATFORM_ADMIN` or `PLATFORM_SECURITY_ADMIN` staff identities.
- One grant can exist per approved request; its request and approval must refer to the same request.
- Grant claims and expiry are immutable. Revocation requires an active, attributable actor and a non-empty reason, and cannot be rewritten.
- Access events are append-only and must match the grant's organization, scope, and requesting actor. They are rejected after expiry, revocation, organization suspension, or requester role loss.
- Organization, requester, approver, revoker, and access-actor foreign keys use restrictive deletion so lifecycle evidence cannot be orphaned.

## Audit contract

Request, approval/rejection, cancellation, grant creation, revocation, and successful access each require a corresponding `SecurityAuditEvent` written in the same transaction as the lifecycle mutation or access event. Access audit metadata is limited to the approved `supportGrantId` and `supportGrantScope` keys. Do not record customer content, raw credentials, email addresses, request bodies, or free-form case descriptions in audit metadata.

## Release gates and current limitations

- The persistence increment adds no HTTP routes and does not authorize tenant-content access.
- The support-grant lifecycle service must use the audited platform authorization wrapper and revalidate live database authority under row locks.
- Every request, approval, rejection, cancellation, revocation, and metadata read requires the matching purpose-bound WebAuthn evidence described above; a session assurance flag is not fresh step-up evidence.
- Platform WebAuthn credential and challenge persistence is defined separately in [Platform WebAuthn Security](../security/PLATFORM_WEBAUTHN.md); persisted challenge state alone is not proof of a valid authenticator response.
- The internal read service returns only `id`, `slug`, `displayName`, `status`, `createdAt`, and `updatedAt`; returning a full Prisma Organization record is prohibited.
- The lifecycle service revalidates current staff status and role assignments from PostgreSQL under row locks and writes mutation/access audit events transactionally.
- PR #37 enforces purpose-bound fresh MFA in the internal service layer. No HTTP endpoint is exposed until initial trust-root bootstrap, credential enrollment/revocation/recovery, rate limits, abuse controls, and end-to-end HTTP security tests are complete.
- Content, media, and project support scopes remain unavailable until their domain models, typed scope tables, and field-redaction policies exist.
