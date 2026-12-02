# Stage 2 Authorization and Permission Model

**Status:** Accepted — Stage 2 authorization policy baseline; implementation contract must preserve these boundaries.
**Implementation status:** PR #26 adds the internal fail-closed customer/platform role evaluator; PR #27 adds live session-principal resolution; PRs #28–#31 add append-only audit persistence, lifecycle/authorization decision auditing; PR #32 adds platform role governance; PR #33 adds support-grant persistence; PR #34 implements the internal support-grant lifecycle service and per-request organization-metadata access enforcement; PRs #35–#36 persist and verify platform WebAuthn credentials; PR #37 enforces purpose-bound, two-minute, one-time MFA evidence for every support-grant operation. No public HTTP authentication or support-grant endpoints are exposed. Initial trust-root bootstrap, credential enrollment/revocation/recovery, rate limits, live entitlement integration, and adoption by all business services remain separate implementation gates.  
**Date:** 2026-11-30  
**Related:** [ADR-0001](../decisions/ADR-0001-identity-tenant-membership-sessions.md), [Product vision](../product/PRODUCT_VISION.md), [Security baseline](SECURITY_BASELINE.md)

## 1. Purpose and decision boundary

This document defines the accepted authorization policy baseline for KIVORA. It separates customer organization roles from ZiroCraft platform staff roles and defines the permission boundaries that implementation must enforce. Authentication, membership state, tenant context, permissions, and entitlements remain separate controls.

There are two independent authorization domains: four customer roles (`OWNER`, `ADMIN`, `EDITOR`, `AUTHOR`) and six platform roles (`PLATFORM_OWNER`, `PLATFORM_ADMIN`, `PLATFORM_SUPPORT`, `PLATFORM_BILLING_ADMIN`, `PLATFORM_SECURITY_ADMIN`, `PLATFORM_AUDITOR`). Platform roles are never organization memberships; customer roles never grant platform authority.

## 2. Authorization evaluation contract

For every management operation, authorization must establish all applicable conditions:

1. A valid authenticated principal and non-revoked session.
2. A server-resolved active organization membership for the selected organization.
3. The required permission granted to that membership's role (or explicit scoped grant, where designed).
4. The resource belongs to the resolved organization; resource identifiers supplied by clients never establish ownership.
5. The requested operation is allowed by the tenant's current entitlements and resource state.
6. Any required workflow condition (for example, publication approval or support grant) is satisfied.

The decision is **allow only when every required condition is positively established**. Missing, stale, conflicting, or unavailable identity, membership, tenant, permission, entitlement, or policy data denies the operation. Do not fall back to a broader role or cached allow decision after an authorization lookup failure.

Conceptually:

`ALLOW = authenticated ∧ active_membership ∧ permission_granted ∧ tenant_match ∧ entitlement_allows ∧ workflow_policy_allows`

Not every operation needs an entitlement check; when it does not, that condition is not applicable rather than implicitly granted.

## 3. Permission vocabulary

Permission identifiers are stable, namespaced strings. They describe actions, not UI visibility. Hiding a button is not authorization.

| Domain               | Permission identifiers                                                                        | Meaning                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Organization         | `organization.read`, `organization.update`                                                    | Read tenant profile/settings; update non-security tenant metadata.                                   |
| Members              | `member.read`, `member.invite`, `member.update`, `member.suspend`, `member.remove`            | Manage membership lifecycle.                                                                         |
| Roles                | `role.read`, `role.assign`                                                                    | Inspect and assign only the predefined tenant roles; no custom role editor in initial scope.         |
| Projects             | `project.read`, `project.create`, `project.update`, `project.archive`                         | Manage website projects and their metadata.                                                          |
| Domains              | `domain.read`, `domain.manage`, `domain.verify`                                               | Register, remove, and verify project domains. Verification must use the challenge protocol.          |
| Content model        | `content_model.read`, `content_model.create`, `content_model.update`, `content_model.archive` | Manage collection/schema definitions and fields.                                                     |
| Content entries      | `content.read`, `content.create`, `content.update`, `content.delete`                          | Read and edit entries, subject to lifecycle and field-level policy.                                  |
| Publishing           | `content.publish`, `content.unpublish`, `content.schedule`                                    | Change publication state or schedule publication. Separate from ordinary edit permission.            |
| Revisions            | `revision.read`, `revision.restore`                                                           | Inspect and restore prior revisions. Restore is a mutation and must be audited.                      |
| Media                | `media.read`, `media.upload`, `media.update`, `media.delete`                                  | Manage tenant-owned media and metadata.                                                              |
| Delivery credentials | `credential.read`, `credential.create`, `credential.rotate`, `credential.revoke`              | Manage project-scoped, read-only delivery credentials. Secret material is shown once where possible. |
| Audit                | `audit.read`                                                                                  | Read tenant-visible audit events; never edit or delete them.                                         |
| Usage                | `usage.read`                                                                                  | Read usage and entitlement status; does not grant plan changes.                                      |
| Platform MFA         | `platform.mfa.credential.manage`                                                              | Register and authenticate the current staff member's own WebAuthn credentials only.                  |

No wildcard permission is granted to customer roles. New permissions require an explicit matrix update, tests, and review. Bulk, export, impersonation, API-key write access, billing mutation, and custom permission management are not implicitly covered by these identifiers.

## 4. Accepted customer role matrix

Legend: **G** = granted by the accepted initial-release policy; **—** = not granted. All grants remain constrained by tenant ownership, resource lifecycle, entitlements, and any additional workflow policy.

| Permission group                                                                             | OWNER | ADMIN | EDITOR | AUTHOR |
| -------------------------------------------------------------------------------------------- | :---: | :---: | :----: | :----: |
| Organization read/update                                                                     |   G   |   G   |   —    |   —    |
| Member read/invite/update/suspend/remove (non-owner members)                                 |   G   |   G   |   —    |   —    |
| Tenant role read/assign (ADMIN may assign EDITOR/AUTHOR only)                                |   G   |   G   |   —    |   —    |
| Project read/create/update/archive                                                           |   G   |   G   |   —    |   —    |
| Domain read/manage/verify                                                                    |   G   |   G   |   —    |   —    |
| Content model read/create/update/archive                                                     |   G   |   G   |   G    |   —    |
| Content entries read/create/update/delete (AUTHOR: own entries only; EDITOR: tenant content) |   G   |   G   |   G    |   G    |
| Publish/unpublish/schedule                                                                   |   G   |   G   |   G    |   —    |
| Revision read/restore                                                                        |   G   |   G   |   G    |   —    |
| Media read/upload/update/delete                                                              |   G   |   G   |   G    |   G    |
| Delivery credential read/create/rotate/revoke                                                |   G   |   G   |   —    |   —    |
| Audit read                                                                                   |   G   |   G   |   —    |   —    |
| Usage read                                                                                   |   G   |   G   |   —    |   —    |

### Role intent

- **OWNER:** accountable customer principal; tenant administration and all customer-level capabilities. Owner status does not imply platform authority. Ownership transfer and last-owner protections require dedicated workflows.
- **ADMIN:** day-to-day tenant administrator with broad operational authority, but cannot transfer ownership or change platform-level controls.
- **EDITOR:** manages content models and editorial workflows, including publishing, but cannot administer members, projects, domains, or delivery credentials.
- **AUTHOR:** creates and edits content and uploads/uses media; cannot publish, change schemas, administer tenant settings, or manage credentials.

**Ratified workflow constraints:**

- OWNER alone may initiate and confirm ownership transfer. Transfer is a dedicated, re-authenticated workflow; it cannot be performed through ordinary role assignment.
- ADMIN may manage ordinary members and assign EDITOR/AUTHOR, but cannot create, assign, remove, suspend, or transfer an OWNER membership. ADMIN cannot remove the last active OWNER.
- OWNER may manage tenant roles and membership lifecycle, subject to last-owner protection and explicit ownership-transfer safeguards.
- EDITOR may manage content models and tenant content, including publishing. Destructive content deletion is limited to eligible unpublished/draft entries; published content must be unpublished or archived through an explicit audited lifecycle first.
- AUTHOR may read and edit entries they authored (plus content explicitly shared/assigned to them) and may create entries. AUTHOR cannot edit another author's draft or publish/unpublish/schedule content.
- Revision restore is available to OWNER, ADMIN, and EDITOR and is audited as a content mutation.
- These are fixed predefined roles for the initial release. Custom roles and per-collection role builders require a separate reviewed design.

## 5. Platform role boundaries

Platform roles are a distinct authorization domain. They are not organization memberships and do not grant customer content permissions.

| Platform role             | Proposed capability boundary                                                                                                                                              | Explicit exclusions                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `PLATFORM_OWNER`          | Trust-root governance; appoint/revoke platform administrators and security authorities; approve exceptional platform-wide governance actions; manage own MFA credentials. | No routine direct customer-content access by virtue of role alone.                                     |
| `PLATFORM_ADMIN`          | Platform configuration and tenant lifecycle coordination; view tenant operational metadata; manage own MFA credentials.                                                   | Cannot grant self support access or bypass security/billing controls.                                  |
| `PLATFORM_SUPPORT`        | Customer support case handling, request of scoped support grants, and own MFA credential management.                                                                      | Cannot read tenant content without a valid support grant; cannot approve own grant.                    |
| `PLATFORM_BILLING_ADMIN`  | Plan catalog, subscription, invoice, and billing operations when implemented; manage own MFA credentials.                                                                 | No tenant content access; no security policy administration.                                           |
| `PLATFORM_SECURITY_ADMIN` | Security policy, incident response, credential/session containment, security investigations, and own MFA credential management.                                           | No unrestricted content access; any exceptional data access needs separately approved scope and audit. |
| `PLATFORM_AUDITOR`        | Read-only platform audit and compliance evidence; manage own MFA credentials.                                                                                             | No business mutation, grant approval, other-staff credential management, or customer content access.   |

Platform role assignment itself is a privileged operation and must be protected by separation of duties, audit events, and a controlled bootstrap procedure. A platform role must never be converted into a tenant role implicitly. The `platform.mfa.credential.manage` permission is granted to all six platform roles solely for self-service WebAuthn registration/authentication; it never grants access to another staff member's credentials or authority to revoke them.

## 6. Support access

Support access is a separate, explicit grant, not a permission bundled into `PLATFORM_SUPPORT`.

A grant must include at minimum: requesting staff principal, approving principal (different person), target organization, case/reason, exact capability/resource scope, creation time, expiry, revocation state, and audit correlation ID. It must be time-limited, revocable, and checked at each access. Self-approval is denied. `PLATFORM_SUPPORT` has no direct `platform.tenant.metadata.read` permission; it may read organization metadata only through `platform.support.grant.use` and a valid grant. No grant means no tenant-specific data access.

**Initial-release policy:** support grants are read-only, limited to explicitly selected resources and capabilities, and expire after no more than 60 minutes. The requester and approver must be different platform staff members; approval must be recorded before access. Every read is attributable to the actual staff principal and audited. Grants are revocable immediately and revalidated on every access. No write access, silent impersonation, self-approval, standing access, or break-glass bypass is permitted in the initial release. Any later exception requires a separate security ADR and approval.

The first supported scope is `ORGANIZATION_METADATA_READ` for one active organization. The service returns only `id`, `slug`, `displayName`, `status`, `createdAt`, and `updatedAt`; it must never return the full Organization record. A different active `PLATFORM_ADMIN` or `PLATFORM_SECURITY_ADMIN` approves; `PLATFORM_OWNER` does not approve. The requester may revoke their own grant; `PLATFORM_OWNER`, `PLATFORM_ADMIN`, and `PLATFORM_SECURITY_ADMIN` may revoke any grant. `PLATFORM_SUPPORT` may request, use, and revoke only its own grant.

## 7. Separation from entitlements

RBAC answers **who may attempt an action**. Entitlements answer **whether the tenant's plan includes the capability or quota**. Neither grants the other.

Examples:

- An AUTHOR cannot publish even if the plan supports publishing.
- An EDITOR with `content.publish` is still denied if the tenant lacks the publishing entitlement.
- An entitlement never grants a user permission to administer members or credentials.

Quota enforcement must be atomic or concurrency-safe at the persistence boundary; UI counters are informational only.

## 8. Resource and workflow constraints

- Every query and mutation must bind the organization key from trusted server context and include it in persistence predicates.
- Never fetch by resource ID and authorize later if the query can be tenant-scoped at the database boundary.
- Parent-child relationships (project/domain, collection/entry, entry/media) must be checked within the same tenant.
- Publishing requires a valid state transition, schema validation, and `content.publish`; scheduling requires `content.schedule`.
- Deletion/archive, ownership transfer, last-owner removal, credential rotation, and domain verification require explicit lifecycle rules and audit events.
- Cache keys and background-job payloads must preserve tenant context and re-check authorization or trusted service policy when executed.

## 9. Audit requirements

At minimum, emit attributable audit events for authentication/session lifecycle, membership and role changes, organization/project/domain changes, content publish/unpublish/restore/delete, credential create/rotate/revoke, support grant request/approval/use/revocation, and platform role changes.

Audit records should capture actor, actor domain (customer/platform), organization when applicable, action, target type and identifier, outcome, timestamp, request/correlation ID, and safe change metadata. Never include passwords, session secrets, raw tokens, or other credential material. Audit data is append-oriented and not editable by tenant administrators.

## 10. Required test matrix before enforcement

- Each role: positive tests for intended grants and negative tests for every excluded privileged domain.
- Tenant isolation: cross-tenant reads, writes, lists, exports, media references, search, and background work are denied.
- Platform/customer separation: customer OWNER cannot access platform operations; platform staff cannot access tenant content without a valid support grant.
- Support: missing, expired, revoked, wrong-tenant, wrong-scope, self-approved, and over-broad grants are denied; valid access is attributable and audited.
- Entitlements: permission without entitlement and entitlement without permission are both denied.
- Fail closed: unavailable permission store, stale membership, missing tenant context, and policy evaluation errors deny access.
- Lifecycle: last OWNER protection, ownership transfer, suspended/removed memberships, session revocation, and concurrent role changes are covered.
- Persistence: tenant key is included in database predicates and foreign-key relationships prevent cross-tenant parent-child associations.

## 11. Authentication assurance and privileged actions

- MFA is mandatory for every platform staff account, covering all six platform roles. Platform staff must complete MFA before receiving an authenticated platform session. The resolved platform principal's `mfaVerified` value represents session assurance only; it is not fresh, purpose-bound proof and must never replace the step-up evidence contract in ADR-0006.
- Tenant OWNER and ADMIN must complete step-up authentication for high-risk operations, including ownership transfer, role elevation, credential rotation/revocation, member suspension/removal, and sensitive security-setting changes.
- Session creation, privilege changes, recovery, and step-up completion must be audited. Session and recovery controls remain governed by ADR-0001.
- Service boundaries must use the audited AuthorizationDecisionService rather than calling the policy evaluator directly when making an access decision. Allowed and denied customer/platform decisions are recorded with actor domain, tenant (for customer), membership/staff target, permission reason code, outcome, and optional request correlation. Audit persistence failure denies the operation. Decision evidence is distinct from evidence that a subsequent business mutation succeeded.
- Platform role assignment and revocation must go through PlatformRoleGovernanceService. Only a currently active PLATFORM_OWNER may grant or revoke roles; actor and target must be distinct active staff identities, each staff identity may hold one active role, self-revocation is denied, and the final trust root cannot be removed. Current authority is revalidated from PostgreSQL under row locks. The role mutation and its audit event are atomic. MFA-authenticated platform sessions are required; fresh step-up enforcement remains a prerequisite before exposing any role-governance endpoint.
- MFA does not replace authorization: a strongly authenticated actor without the required permission, tenant scope, support grant, or entitlement is denied. PR #37 requires a separately verified, two-minute, one-time purpose/action-bound WebAuthn evidence token for each support-grant request, approval/rejection, cancellation, revocation, and metadata read. Customer OWNER/ADMIN step-up and platform role-governance step-up remain separate implementation gates.

## 12. Ratified initial-release decisions

The following policy choices are accepted for the initial release: OWNER-only ownership transfer; ADMIN operational member management but no OWNER lifecycle control; EDITOR may publish and manage content models; AUTHOR is restricted to own/assigned content and cannot publish; support access is read-only, independently approved, resource-scoped, revocable, and limited to 60 minutes; platform staff MFA is mandatory; tenant OWNER/ADMIN step-up is required for high-risk operations.

Any change to these boundaries requires an explicit architecture/security review and corresponding documentation, tests, and audit requirements before implementation.
