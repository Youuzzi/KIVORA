# Platform Console Foundation

**Status:** Implemented as a static design preview; production console and platform HTTP APIs remain pending.

**Route:** `/preview/platform`

**Related:** [Management experience](MANAGEMENT_EXPERIENCE.md), [Authorization model](../security/AUTHORIZATION_PERMISSION_MODEL.md), [Session principal resolution](../architecture/SESSION_PRINCIPAL_RESOLUTION.md).

## Purpose and security boundary

The Platform Console is the operational surface for authorized ZiroCraft staff. It is separate from the customer Tenant Workspace in route hierarchy, session domain, principal resolution, navigation, and authorization. A platform role never creates tenant membership or unrestricted tenant-content access.

The preview at `/preview/platform` is static and uses illustrative sample data. It does not connect to an API, authenticate a staff member, issue a session, authorize an action, expose tenant content, or perform operational mutations. It must not be linked as a production sign-in destination.

## Console information architecture

- **Overview:** platform-level operational signals and recent auditable events.
- **Tenants:** tenant lifecycle and metadata administration. This is not a tenant-content browser.
- **Staff & roles:** platform staff identity and role-governance workflows.
- **Support grants:** request, independent approval, scoped activation, use, and revocation of time-limited grants.
- **Billing:** plans, subscriptions, invoices, reconciliation, and future payment operations.
- **Security:** credential containment, incidents, abuse controls, and privileged security workflows.
- **Audit log:** read-only review of platform security and governance events.

Navigation is illustrative. Production navigation must be derived from server-returned effective capabilities, but visibility never substitutes for backend authorization.

## Platform role boundaries

| Role                      | Primary responsibility                                |
| ------------------------- | ----------------------------------------------------- |
| `PLATFORM_OWNER`          | Platform trust-root governance and owner succession   |
| `PLATFORM_ADMIN`          | Platform operations and tenant lifecycle coordination |
| `PLATFORM_SUPPORT`        | Approved support cases and scoped support grants      |
| `PLATFORM_BILLING_ADMIN`  | Billing operations                                    |
| `PLATFORM_SECURITY_ADMIN` | Security policy and incident response                 |
| `PLATFORM_AUDITOR`        | Read-only audit and compliance evidence               |

The interface must not assume that every role can access every navigation item. Backend policy is authoritative for every read and mutation. Privileged actions require step-up assurance where policy specifies it and transaction-bound audit evidence.

## Support-access guardrails

- No general platform-to-tenant content browsing or staff impersonation.
- A support operator can access only the approved projection and scope of an active grant.
- Requester, approver, operator, tenant, purpose, expiry, and action scope must be independently validated by backend services.
- Grant approval must preserve separation of duties; support-grant MFA evidence is purpose-bound and single-use.
- Revocation and expiry must prevent subsequent reads and writes, not merely hide navigation.

## Frontend integration contract

Production pages must consume a PLATFORM-domain server session and server-resolved platform principal. They must never reuse a CUSTOMER session or infer authority from client-supplied role claims. API responses must expose effective capabilities and stable resource identifiers, with generic denial behavior and request correlation. Every page must represent loading, empty, error, denied, and success states.

No production `/platform/**` route is enabled by this preview. Route protection, session issuance/rotation/revocation, request token extraction, platform principal resolution, authorization, and audit integration remain prerequisites. The preview must remain free of real staff, tenant, or security-event data.

## Verification requirements

- Responsive layout and keyboard-accessible semantic navigation.
- Static preview banner and no live API/session dependencies.
- No fake login, role switcher, or client-side authorization logic.
- Build, lint/format, typecheck, and tests pass in CI.
- Documentation status distinguishes this preview from production capability.

## Trust-root bootstrap and recovery preview

The Platform Console preview includes an informational panel for the accepted trust-root bootstrap and recovery policy. It is not an operational workflow and must not imply live readiness. Bootstrap remains an out-of-band, one-time ceremony with independent identity proofing, two reviewers, verified WebAuthn user verification, and atomic credential/role/audit/state persistence. Recovery custody remains outside KIVORA under the accepted 2-of-3 quorum. No in-console action, public setup route, or operator command is exposed by this preview.

### Bootstrap implementation tracking in the preview

The static console preview distinguishes policy definition from implementation readiness. It may show that the evidence-provider interface is defined while trusted proofing/reviewer adapters, the transactional coordinator, and the controlled operator ceremony/independent audit sink are not yet implemented or configured. These labels are authored project-status copy, not runtime health checks, deployment telemetry, or permission to begin bootstrap. They must be updated alongside the corresponding merged implementation and must never be presented as live readiness.

The panel remains informational: no bootstrap mutation, public route, operator invocation, or production account/session is available from the frontend.


### Operator and reviewer workflow boundary

The bootstrap preview tracks operator authorization separately from identity proofing and reviewer verification. A future controlled workflow must verify the operator against an independently governed deployment-control system, bind that operator to a single attempt, and verify that two reviewers were appointed before the attempt and are distinct from the candidate and operator. A typed evidence reference or a name entered into a form is not verification.

The preview does not collect identity documents, reviewer decisions, operator credentials, or bootstrap evidence. It exposes no action or API for starting the ceremony. The project-status list is static copy and must remain explicit that operator authorization, proofing/reviewer adapters, the transactional coordinator, and independent audit integration are not configured or implemented until verified by merged backend work.
