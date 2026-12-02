# ADR-0007: Platform Trust-Root Bootstrap and Recovery

**Status:** Proposed  
**Date:** 2026-12-03  
**Decision owners:** KIVORA product owner and designated platform security owner  
**Scope:** Initial `PLATFORM_OWNER` establishment, platform credential lifecycle, and trust-root recovery.  
**Related:** [ADR-0002](ADR-0002-customer-authorization-platform-governance.md), [ADR-0003](ADR-0003-stage-2-schema-security-decisions.md), [ADR-0004](ADR-0004-platform-webauthn-persistence.md), [ADR-0005](ADR-0005-platform-webauthn-verifier.md), [ADR-0006](ADR-0006-purpose-bound-platform-mfa-step-up.md), [Platform WebAuthn Security](../security/PLATFORM_WEBAUTHN.md).

## 1. Context

KIVORA has persistence and internal services for platform staff identity, role assignment governance, WebAuthn credentials and verification, purpose-bound MFA evidence, support-grant lifecycle, and append-only audit events. PR #37 establishes fresh, purpose-bound, single-use WebAuthn evidence for all current support-grant operations.

The system does not yet define a verified operational process for establishing the first `PLATFORM_OWNER`. The existing role-governance service assumes an authorized trust root already exists. A database seed, public setup endpoint, ordinary role-assignment call, or operator-controlled bypass would create an unacceptable privilege-escalation path.

Credential enrollment, revocation, and recovery also need an explicit lifecycle policy. A lost or compromised authenticator must not silently result in a weaker MFA path, an unreviewed replacement, or permanent loss of platform governance.

This ADR proposes the policy and operational boundaries only. It does not authorize creating a real platform staff account, credential, recovery secret, or production key.

## 2. Decision drivers

- Establish the first trust root without a public or remotely callable bootstrap surface.
- Bind the first owner to a pre-existing, eligible, verified global user and a successfully verified WebAuthn credential.
- Make bootstrap one-time under concurrency and durable against retries, restarts, and partial failures.
- Preserve separation between platform staff identity and customer organization membership.
- Prevent self-elevation, silent owner replacement, and bypass of ordinary role governance after bootstrap.
- Provide credential revocation and recovery without treating support access or database access as ordinary authorization.
- Make every privileged transition attributable and transactionally audited.
- Keep secrets, raw challenges, assertions, recovery material, and credential private keys out of persistent logs and audit metadata.

## 3. Proposed decision

### 3.1 Trust-root state and bootstrap eligibility

Introduce an explicit, database-backed platform bootstrap state with a closed lifecycle:

- `UNINITIALIZED`: no trust root has been established; bootstrap may be claimed only by the controlled out-of-band procedure.
- `COMPLETED`: a first `PLATFORM_OWNER` assignment has been committed; bootstrap is permanently closed.
- `RECOVERY_REQUIRED`: governance continuity requires the separately controlled recovery procedure; ordinary bootstrap remains closed.

The state must be protected by database constraints and row-level transaction serialization. There must be exactly one authoritative state record, created by a migration or controlled deployment operation without embedding any account identity or secret. The state record is not itself proof of authorization.

Bootstrap is eligible only when all of the following are true:

1. The state is `UNINITIALIZED`.
2. The selected global `User` already exists, is active, and has a verified canonical email address.
3. The user has been verified through an independently approved out-of-band identity-proofing process documented in an operator runbook.
4. A distinct `PlatformStaffIdentity` can be created or resolved for that same user without crossing the CUSTOMER/PLATFORM session boundary.
5. A fresh WebAuthn registration ceremony completes successfully using the configured RP ID and exact allowed origin, mandatory user verification, and the existing server-side verifier.
6. The credential is persisted as public-key material only and is associated with that exact staff identity.
7. No active platform role assignment already conflicts with the bootstrap policy.

No default email, username, password, seed account, credential ID, public key, challenge, recovery code, or bearer token may be committed to source control, migration SQL, environment examples, CI fixtures, or container images.

### 3.2 Out-of-band bootstrap ceremony

The first-owner bootstrap must be an operator-run, one-time procedure with no HTTP route, public CLI listener, unauthenticated setup page, or customer-facing API.

The proposed ceremony is:

1. An authorized deployment operator places the application into a controlled maintenance window and verifies the expected deployment, database, backup, and audit sink.
2. A second authorized reviewer independently verifies the candidate's identity and eligibility using the approved out-of-band identity-proofing procedure. The operator and reviewer must be distinct people.
3. The candidate authenticates through a controlled administrative channel and proves control of the selected verified global user. The process must not accept an email address alone as identity proof.
4. The candidate completes WebAuthn registration through a trusted, configured platform origin with required user verification. Raw challenge and attestation/assertion data are transient and must not be logged.

This first-owner ceremony must use a dedicated bootstrap-bound WebAuthn flow, not the ordinary credential-enrollment service. The current enrollment flow requires an already active PLATFORM session and role, which cannot exist before the first trust root is established. The bootstrap flow must bind its one-time challenge to the exact eligible global user, unique bootstrap attempt, configured RP ID/origin, and short expiry; if a staff identity already exists, the attempt must also bind to that exact identity; it must verify the registration with the existing server-side WebAuthn verifier and consume the challenge once. Because ordinary WebAuthn challenges are bound to an existing PLATFORM browser session, bootstrap challenge persistence must explicitly bind the candidate global user and unique bootstrap attempt (and any already-resolved staff identity) without weakening or making optional the ordinary session binding. It must not fabricate a PLATFORM session, trust a persisted MFA assurance label, weaken the ordinary session/role checks, or expose a reusable enrollment bypass. The exact restricted operator invocation and independent access logging remain open decisions.

5. An internal bootstrap coordinator starts one database transaction, locks the singleton bootstrap-state row, and rechecks every eligibility condition against current database state.
6. In that same transaction, it creates/resolves the platform staff identity, persists the first credential, creates the `PLATFORM_OWNER` role assignment, writes the required security/governance audit event, and transitions bootstrap state to `COMPLETED`.
7. The transaction commits only if every invariant and audit write succeeds. Any failure rolls back all database changes and leaves the state `UNINITIALIZED`; the operator must investigate before retrying.
8. After commit, the operator verifies the owner assignment, credential ownership, audit evidence, and closed bootstrap state using read-only verification procedures. Temporary maintenance access is removed.

The database transaction is the atomicity boundary for credential, role, state, and audit persistence. External identity proofing and WebAuthn interaction occur before the transaction; the coordinator must revalidate all mutable database claims after acquiring locks. The service must reject a stale or mismatched ceremony rather than attempting to repair it implicitly.

### 3.3 One-time and concurrency guarantees

- A unique singleton state record and row lock serialize all bootstrap attempts.
- The coordinator rechecks `UNINITIALIZED` after acquiring the lock; only one concurrent attempt can succeed.
- A database-level guard prevents a transition from `COMPLETED` back to `UNINITIALIZED` and prevents a second initial-owner assignment through the bootstrap path.
- The completed state is terminal for bootstrap. Credential loss, owner suspension, or role revocation must never reopen bootstrap.
- Replayed requests, stale ceremony results, and retries after an uncertain commit must read the durable state and return a non-secret status; they must never create a second owner or credential.
- The procedure must not depend on a hardcoded singleton account identifier or a permanent magic environment flag.

### 3.4 Normal platform role governance after bootstrap

After bootstrap completes, all platform role assignment and revocation must use the existing internal governance service and its current `PLATFORM_OWNER` authorization, row-lock revalidation, separation-of-duties checks, final trust-root protection, and atomic audit behavior.

The bootstrap coordinator must be unavailable to ordinary application callers after completion. It must not become an alternate role-assignment API. No staff member may self-assign or self-elevate through ordinary governance. The six platform roles remain separate from customer roles, and platform roles do not grant tenant content access.

### 3.5 Credential lifecycle

Platform WebAuthn credentials are individually owned by one `PlatformStaffIdentity`; only public credential material is stored. The following lifecycle rules are proposed:

- **Normal enrollment after bootstrap:** require an authenticated active PLATFORM session, current active role, a fresh purpose-bound WebAuthn step-up, and a registration ceremony with required user verification. A new credential must not be added solely on the basis of email possession or a persisted MFA assurance label. The first-owner credential is established only by the dedicated bootstrap-bound ceremony in section 3.2; it is not an exception path in this normal enrollment service. The current ADR-0006 purpose allowlist covers support-grant actions only; credential enrollment and revocation must receive their own closed, action-bound step-up purposes and verification contract before related endpoints are exposed. Support-grant evidence must never be reused for credential lifecycle actions.
- **Additional authenticator:** require the same authenticated, step-up-protected flow. Encourage at least two independently recoverable authenticators for privileged staff, but do not silently treat the second credential as a recovery bypass.
- **Self-revocation:** allow a staff member to revoke one of their own credentials only after fresh WebAuthn step-up from another active credential, or through the approved recovery process if no other credential remains.
- **Administrative containment:** credential revocation by another staff member is not a routine PLATFORM_OWNER convenience. It is a security incident action restricted to the approved security-containment policy, with independent authorization, reason/case reference, and audit. It must not permit credential replacement or role elevation by itself.
- **Revocation:** terminal and irreversible. Retain the minimal credential metadata and revocation evidence needed for audit; never reactivate a revoked credential.
- **Counter and ownership:** preserve immutable credential ownership and monotonic counter protections. Revalidate staff, user, session, and role state under row locks before any lifecycle mutation.
- **Session containment:** credential compromise triggers session revocation/rotation and risk review; credential revocation must not be assumed to revoke every session unless the transaction explicitly performs and audits that action.

### 3.6 Recovery and loss of trust-root access

Recovery is a distinct, exceptional operational process, not ordinary role governance and not a support grant.

Proposed requirements:

1. Recovery may be initiated only through a documented incident/ticket with a reason, evidence, and named incident owner.
2. The candidate's identity must be re-established out-of-band by at least two independent authorized human reviewers. Neither reviewer may be the candidate. The evidence standard and accepted identity-proofing methods must be approved before production use.
3. Recovery must use a pre-established, separately protected recovery mechanism (for example, a sealed offline recovery package or equivalent controlled infrastructure credential). Its secret material must not be stored in the application database, source repository, CI, or ordinary staff password manager shared with support operators.
4. The recovery mechanism may authorize only the narrowly scoped recovery transaction. It must not create a general-purpose platform session, impersonate the candidate, or bypass WebAuthn for routine operations.
5. Recovery must re-establish a valid credential for the verified candidate, revoke compromised/lost credentials and affected sessions as appropriate, and restore governance continuity through an explicitly authorized role transition.
6. Recovery actions require dual control, transaction-bound audit events, post-action verification, notification to designated security stakeholders, and immediate retirement/rotation of any one-time recovery material.
7. If no approved recovery material or sufficient independent evidence exists, fail closed and escalate to the documented infrastructure/database disaster-recovery authority. Do not invent an application-level bypass.

Recovery must not silently replace the original trust root or remove the last active `PLATFORM_OWNER`. Any owner succession or last-owner exception requires an explicit, separately approved governance transition with a complete audit trail. The exact recovery credential format, custody model, reviewer roles, and succession policy remain open decisions until an operational threat model and runbook are approved.

### 3.7 Rate limits and WebAuthn abuse protection

Before any public authentication or credential lifecycle endpoint is exposed, implement and verify WebAuthn-specific abuse controls. These must cover at least:

- Registration and authentication challenge issuance by staff identity, session, and canonical client network.
- Challenge completion attempts, including invalid signatures, malformed payloads, expired challenges, and purpose/action mismatches.
- Credential enrollment and revocation attempts.
- Bootstrap and recovery coordinator invocation attempts, even though these are out-of-band/internal.
- Bounded concurrent work and request/body sizes before cryptographic verification.
- Generic externally observable failures that do not disclose account, staff, credential, or bootstrap-state enumeration.
- Atomic counters with bounded windows, key rotation, expiry cleanup, and fail-closed behavior when security state cannot be read or updated.

Reuse the existing HMAC-based rate-limit primitives only after confirming their keying model and failure semantics are suitable for WebAuthn. Do not assume email-verification/password-reset counters protect WebAuthn ceremonies. Do not implement network-based controls behind an untrusted proxy or derive client identity from arbitrary request headers.

## 4. Alternatives considered

### Database seed or migration-created owner

Rejected. It embeds identity or privilege into deployment artifacts, risks reusable default credentials, and bypasses identity proofing and WebAuthn enrollment.

### Public first-run setup endpoint

Rejected. It creates a remotely reachable privilege-establishment path whose safety depends on fragile deployment timing and can be rediscovered or replayed.

### Ordinary role-governance service with a bootstrap bypass flag

Rejected. It mixes trust-root creation with normal governance and risks leaving a permanent alternate authorization path.

### Manual SQL insertion

Rejected as the supported operating procedure. Direct database access may remain part of disaster recovery under separately governed infrastructure controls, but it is not a normal bootstrap or recovery workflow and must not bypass audit/evidence requirements.

### Automatic fallback or break-glass role

Deferred. ADR-0002 already permits an active `PLATFORM_OWNER` to delegate another `PLATFORM_OWNER`; multiple simultaneous owners are therefore part of the accepted role-governance model. This ADR does not add a global singleton-owner constraint. Automatic fallback and break-glass role semantics remain deferred and require a separate explicit decision.

## 5. Security and tenant-isolation impact

- Platform identity remains separate from customer membership and organization context.
- Bootstrap requires verified identity plus WebAuthn user verification; email verification alone is insufficient.
- Credential, role, bootstrap-state, and audit persistence commit atomically.
- Failures in authorization data, bootstrap state, credential persistence, or audit persistence deny and roll back.
- No raw WebAuthn material, private keys, bearer tokens, or recovery secrets enter logs or audit metadata.
- No platform role grants implicit customer-content access; support access remains governed by independent scoped grants.
- Bootstrap completion is irreversible through application workflows; recovery is separately controlled and audited.

## 6. Operational, migration, and rollback impact

This proposal may require a singleton bootstrap-state persistence model, database constraints/triggers, an internal coordinator, a restricted operator entry point, a recovery custody mechanism, and WebAuthn rate-limit dimensions. These must be implemented in dependency-ordered PRs with PostgreSQL integration and concurrency tests.

The bootstrap state must be initialized as `UNINITIALIZED` by schema migration without creating a user, staff identity, role assignment, credential, or secret. A migration rollback must never silently reopen bootstrap after a completed owner assignment. Production rollback after completion requires a forward-only, explicitly reviewed recovery plan.

No production bootstrap should occur until the operational runbook, identity-proofing procedure, dual-control assignments, recovery custody, incident handling, and post-bootstrap verification checklist are approved and rehearsed in a non-production environment.

## 7. Verification evidence required

- Concurrent bootstrap attempts result in exactly one successful owner and one credential.
- Missing, inactive, unverified, or mismatched users cannot bootstrap.
- Missing/invalid WebAuthn user verification, wrong RP ID/origin, stale challenge, wrong staff/session, or revoked credential cannot bootstrap.
- Credential, role, bootstrap state, and audit event all commit or all roll back.
- Audit failure leaves no owner, credential, or completed state.
- Completed bootstrap cannot be reopened or repeated, including after process restart, deployment rollback, or replay.
- Ordinary role governance remains the only post-bootstrap assignment path.
- Credential enrollment/revocation tests cover self-service, lost-authenticator recovery, compromise containment, terminal revocation, and session handling.
- Recovery requires dual control and cannot issue an unrestricted session or routine authorization bypass.
- Rate-limit tests cover concurrent issuance/completion, invalid attempts, network dimensions, key rotation, cleanup, and fail-closed storage errors.
- No public HTTP route or universal seeded owner exists.
- Runbook rehearsal verifies custody, approvals, audit correlation, and post-action cleanup without using production identities or secrets.

## 8. Open decisions before acceptance

1. Exact out-of-band identity-proofing standard and acceptable evidence.
2. Which operational roles may serve as the two bootstrap/recovery reviewers, and how reviewer eligibility is established before the first PLATFORM_OWNER exists.
3. Recovery material format, custody, access quorum, rotation, and disaster-recovery ownership.
4. The exact last-owner succession and emergency continuity procedure, including the case where all active `PLATFORM_OWNER` identities are unavailable. Multiple simultaneous `PLATFORM_OWNER` assignments are already permitted by accepted ADR-0002 and are not reopened by this proposal.
5. The approved restricted operator invocation mechanism and how its access is logged independently of the application audit database.
6. WebAuthn rate-limit thresholds, canonical network keying, and retention windows based on threat modeling and expected operational traffic.

These decisions must be resolved before implementation is treated as production-operational. Until then, bootstrap and recovery remain unavailable.

## 9. Implementation boundary

This ADR is **Proposed** and records a policy direction for review. It does not implement schema, migrations, coordinator services, operator tooling, credential lifecycle endpoints, recovery material, rate limits, public APIs, or a real PLATFORM_OWNER account. No production account or credential may be created under this proposal until the ADR is accepted and the operational controls are separately approved and verified.
