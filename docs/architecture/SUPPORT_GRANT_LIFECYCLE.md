# Platform Support Grant Lifecycle

**Status:** Persistence and PostgreSQL invariants are merged in PR #33; the internal lifecycle service and per-request organization-metadata access enforcement are merged in PR #34. Platform WebAuthn credential/challenge persistence is merged in PR #35. Cryptographic verification is being implemented in PR #36; purpose-bound fresh step-up remains pending. No support-grant HTTP endpoints or tenant-content access are exposed.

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
- Both request and approval require MFA-authenticated platform sessions. A session assurance flag is not fresh step-up evidence. Purpose-bound WebAuthn verification must produce a one-time proof bound to the exact staff identity, session, and action before any grant approval or access endpoint is exposed.
- Platform WebAuthn credential and challenge persistence is defined separately in [Platform WebAuthn Security](../security/PLATFORM_WEBAUTHN.md); persisted challenge state alone is not proof of a valid authenticator response.
- The internal read service returns only `id`, `slug`, `displayName`, `status`, `createdAt`, and `updatedAt`; returning a full Prisma Organization record is prohibited.
- The lifecycle service revalidates current staff status and role assignments from PostgreSQL under row locks and writes mutation/access audit events transactionally.
- No HTTP endpoint is exposed until purpose-bound fresh MFA step-up is enforced by the trusted authentication boundary.
- Content, media, and project support scopes remain unavailable until their domain models, typed scope tables, and field-redaction policies exist.
