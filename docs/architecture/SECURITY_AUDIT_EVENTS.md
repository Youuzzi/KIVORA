# Security Audit Events

**Status:** Append-only persistence and transaction-bound writer implemented in PR #28; organization lifecycle audit integrated in PR #29; identity-token issuance and successful consumption integrated in PR #30; reusable authorization decision auditing added in PR #31. Platform role assignment/revocation governance is added in PR #32; support-grant lifecycle and per-request organization-metadata access auditing are implemented in PR #34; WebAuthn challenge, credential registration, and authentication auditing are implemented in PR #36; purpose-bound MFA step-up issuance, consumption, and denial auditing are implemented in PR #37. Wider business-service adoption and later business mutation audits remain pending.
**Related:** [ADR-0002](../decisions/ADR-0002-customer-authorization-platform-governance.md), [Authorization and permission model](../security/AUTHORIZATION_PERMISSION_MODEL.md), [Session principal resolution](SESSION_PRINCIPAL_RESOLUTION.md).

## Purpose

Security audit events are durable evidence of security-relevant actions and outcomes. They are separate from application logs and must not contain credentials, bearer tokens, email addresses, request bodies, or raw network addresses.

The persistence layer is append-only. Each event records an actor trust domain, immutable actor identifiers, optional tenant/session context, a namespaced event type, target identity, outcome, bounded reason/request identifiers, allowlisted metadata, and a database-generated occurrence timestamp.

## Actor domains

- CUSTOMER events require an actor user ID and prohibit a platform staff identity ID.
- PLATFORM events require both the global actor user ID and platform staff identity ID.
- SYSTEM events prohibit user and staff actor IDs.
- Actor and target identifiers are stored as immutable UUID/string snapshots without cascading foreign keys, so deleting or anonymizing a user, tenant, session, or staff identity does not erase historical evidence.
- Tenant context is optional at the storage layer because identity and platform events may occur outside a tenant. Customer business services must supply the organization ID.

## Safe event payloads

- Event types are namespaced uppercase identifiers, for example ORGANIZATION.MEMBERSHIP_ROLE_CHANGED.
- Outcomes are SUCCEEDED, DENIED, or FAILED.
- Reason codes and request IDs are bounded machine-readable values, not free-form narratives.
- Metadata is a flat JSON object with scalar values only, a 4 KiB database bound, and an explicit key allowlist.
- The allowlist covers role/status transitions, session revocation counts, support-grant identifiers/scopes, authentication method, failure category, the closed MFA purpose enum, tenant status, entitlement key, and changed field names.
- Email-like values, nested objects, unsupported keys, raw tokens, passwords, cookies, authorization headers, and arbitrary payloads are rejected by the service or database trigger.

## WebAuthn event contract

PR #36 records platform WebAuthn registration/authentication challenge creation and consumption, successful credential registration, successful authentication, and rejected/failed ceremonies. PR #37 records `PLATFORM.MFA_STEP_UP_ISSUED`, `PLATFORM.MFA_STEP_UP_CONSUMED`, and `PLATFORM.MFA_STEP_UP_DENIED`; the scalar `mfaPurpose` metadata value is restricted to the six closed support-grant purposes. Challenge consumption is audited when the one-time challenge is claimed, before cryptographic verification; a separate failure event records an invalid response. Step-up issuance and consumption events include only `authMethod` and the closed `mfaPurpose` value; evidence tokens, token digests, action digests, reasons, and request bodies are excluded. Credential creation or counter/last-use updates and their success audit event commit in the same transaction. Authorization decisions include the resolved platform session ID.

WebAuthn audit metadata is restricted to `authMethod`, `failureCategory`, and the closed `mfaPurpose` enum on purpose-bound authentication/step-up events. Never record raw challenges, challenge digests, authenticator assertions, attestation objects, credential IDs, public-key bytes, signatures, client data, origin values, or response bodies. Target identifiers refer to internal challenge/credential row UUIDs, not authenticator credential IDs.

## Transaction and immutability contract

- SecurityAuditService.record requires a caller-owned Prisma transaction. It never starts a separate transaction.
- A business mutation and its audit event must commit or roll back together.
- Database constraints enforce actor-domain consistency and stable event shapes.
- A database trigger rejects UPDATE, DELETE, and TRUNCATE. The application service also exposes no update/delete methods.
- Indexes support organization, actor, event type, and request-correlation timelines.

## Integration gates

PR #28 supplies the persistence model and writer. PR #29 integrates it into organization bootstrap and invitation acceptance: the CUSTOMER actor, organization, target, outcome, and allowlisted role/status metadata are recorded in the same transaction as each mutation. PR #30 integrates audit events for email-verification/password-reset token issuance and successful consumption. Token identifiers are audit targets; raw tokens, digests, email addresses, and network identifiers are never recorded. Password-reset completion records the count of revoked sessions using the existing scalar metadata allowlist. Audit-write failure rolls back the associated token/outbox or identity/session mutation. Unknown-account reset requests and unidentifiable invalid-token attempts intentionally produce no user-attributed event, preserving generic account responses and avoiding untrusted audit flooding; rate-limit controls remain responsible for abuse throttling. Authorization decisions, platform-governance, and support-grant paths now have internal audited service integrations. PR #34 records support-grant requests, approval/rejection, cancellation, revocation, successful metadata access, and explicit access denials. Each successful metadata read writes its append-only access event and security audit event in the same transaction; unexpected database or audit failures propagate and do not masquerade as denied-access events. Wider business-service adoption and business mutation audits remain required before public routes or high-risk operations are enabled. PR #31 adds an explicit AuthorizationDecisionService wrapper around the pure policy evaluator. It records customer/platform permission outcomes in a dedicated transaction, identifies the attempted permission through a bounded reason code, and fails closed if audit persistence fails. A decision event is evidence that policy evaluation allowed or denied an attempt, not evidence that the downstream business mutation committed. Missing or cross-domain principals are not assigned a fabricated actor; unauthenticated-attempt telemetry belongs to the future HTTP authentication boundary. The platform role-governance service separately restricts assignment/revocation to a currently active PLATFORM_OWNER, revalidates authority under row locks, and writes the role mutation and corresponding audit event in one transaction. Tests must prove both success and rollback evidence. Business services must adopt the authorization wrapper at their service boundary before protected operations are exposed. Audit reads must be separately authorized and tenant-scoped; retention, export, and operational alerting require a later policy decision.
