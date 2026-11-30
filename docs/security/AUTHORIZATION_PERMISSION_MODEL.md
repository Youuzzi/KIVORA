# Stage 2 Authorization and Permission Model

**Status:** Proposed — policy contract for review; not yet an enforcement contract.  
**Date:** 2026-11-30  
**Related:** [ADR-0001](../decisions/ADR-0001-identity-tenant-membership-sessions.md), [Product vision](../product/PRODUCT_VISION.md), [Security baseline](SECURITY_BASELINE.md)

## 1. Purpose and decision boundary

This document translates the accepted identity architecture into an explicit, reviewable permission vocabulary. It proposes customer-role grants and platform capability boundaries so implementation does not infer authorization from role names.

ADR-0001 is Accepted, but this matrix is still Proposed. Do not implement role grants or expose privileged operations based only on this draft. Ratify the matrix (or record amendments) before enforcement. Authentication, membership state, tenant context, permissions, and entitlements remain separate controls.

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

| Domain | Permission identifiers | Meaning |
| --- | --- | --- |
| Organization | `organization.read`, `organization.update` | Read tenant profile/settings; update non-security tenant metadata. |
| Members | `member.read`, `member.invite`, `member.update`, `member.suspend`, `member.remove` | Manage membership lifecycle. |
| Roles | `role.read`, `role.assign` | Inspect and assign only the predefined tenant roles; no custom role editor in initial scope. |
| Projects | `project.read`, `project.create`, `project.update`, `project.archive` | Manage website projects and their metadata. |
| Domains | `domain.read`, `domain.manage`, `domain.verify` | Register, remove, and verify project domains. Verification must use the challenge protocol. |
| Content model | `content_model.read`, `content_model.create`, `content_model.update`, `content_model.archive` | Manage collection/schema definitions and fields. |
| Content entries | `content.read`, `content.create`, `content.update`, `content.delete` | Read and edit entries, subject to lifecycle and field-level policy. |
| Publishing | `content.publish`, `content.unpublish`, `content.schedule` | Change publication state or schedule publication. Separate from ordinary edit permission. |
| Revisions | `revision.read`, `revision.restore` | Inspect and restore prior revisions. Restore is a mutation and must be audited. |
| Media | `media.read`, `media.upload`, `media.update`, `media.delete` | Manage tenant-owned media and metadata. |
| Delivery credentials | `credential.read`, `credential.create`, `credential.rotate`, `credential.revoke` | Manage project-scoped, read-only delivery credentials. Secret material is shown once where possible. |
| Audit | `audit.read` | Read tenant-visible audit events; never edit or delete them. |
| Usage | `usage.read` | Read usage and entitlement status; does not grant plan changes. |

No wildcard permission is granted to customer roles. New permissions require an explicit matrix update, tests, and review. Bulk, export, impersonation, API-key write access, billing mutation, and custom permission management are not implicitly covered by these identifiers.

## 4. Proposed customer role matrix

Legend: **G** = proposed grant; **—** = no grant. All grants remain constrained by tenant ownership, resource lifecycle, entitlements, and any additional workflow policy.

| Permission group | OWNER | ADMIN | EDITOR | AUTHOR |
| --- |:---:|:---:|:---:|:---:|
| Organization read/update | G | G | — | — |
| Member read/invite/update/suspend/remove | G | G | — | — |
| Tenant role read/assign | G | G | — | — |
| Project read/create/update/archive | G | G | — | — |
| Domain read/manage/verify | G | G | — | — |
| Content model read/create/update/archive | G | G | G | — |
| Content entries read/create/update/delete | G | G | G | G |
| Publish/unpublish/schedule | G | G | G | — |
| Revision read/restore | G | G | G | — |
| Media read/upload/update/delete | G | G | G | G |
| Delivery credential read/create/rotate/revoke | G | G | — | — |
| Audit read | G | G | — | — |
| Usage read | G | G | — | — |

### Role intent

- **OWNER:** accountable customer principal; tenant administration and all customer-level capabilities. Owner status does not imply platform authority. Ownership transfer and last-owner protections require dedicated workflows.
- **ADMIN:** day-to-day tenant administrator with broad operational authority, but cannot transfer ownership or change platform-level controls.
- **EDITOR:** manages content models and editorial workflows, including publishing, but cannot administer members, projects, domains, or delivery credentials.
- **AUTHOR:** creates and edits content and uploads/uses media; cannot publish, change schemas, administer tenant settings, or manage credentials.

This is a starting role model, not a substitute for explicit workflow rules. The product may later support per-collection restrictions or custom roles only through a separately reviewed design.

## 5. Platform role boundaries

Platform roles are a distinct authorization domain. They are not organization memberships and do not grant customer content permissions.

| Platform role | Proposed capability boundary | Explicit exclusions |
| --- | --- | --- |
| `PLATFORM_OWNER` | Trust-root governance; appoint/revoke platform administrators and security authorities; approve exceptional platform-wide governance actions. | No routine direct customer-content access by virtue of role alone. |
| `PLATFORM_ADMIN` | Platform configuration and tenant lifecycle coordination; view tenant operational metadata. | Cannot grant self support access or bypass security/billing controls. |
| `PLATFORM_SUPPORT` | Customer support case handling and request of scoped support grants. | Cannot read tenant content without a valid support grant; cannot approve own grant. |
| `PLATFORM_BILLING_ADMIN` | Plan catalog, subscription, invoice, and billing operations when implemented. | No tenant content access; no security policy administration. |
| `PLATFORM_SECURITY_ADMIN` | Security policy, incident response, credential/session containment, and security investigations. | No unrestricted content access; any exceptional data access needs separately approved scope and audit. |
| `PLATFORM_AUDITOR` | Read-only platform audit and compliance evidence. | No mutation, grant approval, credential issuance, or customer content access by default. |

Platform role assignment itself is a privileged operation and must be protected by separation of duties, audit events, and a controlled bootstrap procedure. A platform role must never be converted into a tenant role implicitly.

## 6. Support access

Support access is a separate, explicit grant, not a permission bundled into `PLATFORM_SUPPORT`.

A grant must include at minimum: requesting staff principal, approving principal (different person), target organization, case/reason, exact capability/resource scope, creation time, expiry, revocation state, and audit correlation ID. It must be time-limited, revocable, and checked at each access. Self-approval is denied. No grant means no tenant content access.

The initial implementation should prefer read-only, resource-scoped access. Write access and break-glass access require a separate security review, explicit approval policy, short expiry, and heightened audit evidence. Support access must be visibly attributable to the staff principal; silent impersonation is prohibited.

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

## 11. Open decisions before ratification

1. Should OWNER and ADMIN both be allowed to invite/remove members, or should OWNER-only actions be narrower (especially owner transfer and last-owner management)?
2. Should EDITOR be allowed to delete content entries, or should deletion be restricted to ADMIN/OWNER?
3. Should AUTHOR be allowed to update entries created by other members, or only entries they authored?
4. Should publishing be available to EDITOR by default, or require a distinct publisher assignment?
5. What is the exact approval and expiry policy for support grants, and will any write/break-glass grant exist in the first release?
6. Which actions require step-up authentication/MFA at launch?

Resolve these questions before converting this proposal into an accepted permission contract or enforcing the matrix in code.
