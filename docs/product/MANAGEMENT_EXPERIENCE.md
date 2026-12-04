# KIVORA Management Experience

**Status:** Accepted product/UI direction; implementation is incremental.  
**Scope:** Tenant Workspace, Platform Console, and the shared management-web foundation.

## 1. Product experience boundaries

KIVORA has three distinct web experiences:

1. **Public website** — product information and customer acquisition; no management capabilities.
2. **Tenant Workspace** — organization members manage projects, content, media, integrations, and organization settings.
3. **Platform Console** — authorized ZiroCraft staff operate platform governance, support grants, billing operations, security controls, and audit review.

Tenant Workspace and Platform Console are separate security contexts. They may share low-level visual primitives, but must not share authorization assumptions, navigation models, session context, or data-fetching shortcuts. A platform role never implies tenant membership or unrestricted tenant-content access. A customer role never implies platform access.

## 2. Tenant Workspace

Primary navigation: Overview; Content (Entries, Collections/Content types, Reviews and publishing queue); Media; Projects (Websites and applications, Domains, Delivery credentials); Integrations; Team and access; Organization settings; Plan and usage.

Customer roles remain OWNER, ADMIN, EDITOR, and AUTHOR. Every active customer role may read only the minimal current-workspace identity (tenant ID, slug, display name, and active status) needed to label the workspace; this does not grant organization administration or member-list access. AUTHOR may read content model definitions so the editor can render permitted fields, but remains limited to their own entries and cannot review or publish. The frontend must not infer permissions from role names alone. It consumes effective capabilities from the authenticated backend contract and handles explicit denial responses. Navigation visibility is a usability aid only; every action and resource must still be authorized by the backend for the active tenant and resource scope.

## 3. Platform Console

The Platform Console is a distinct application surface under a separate platform session context. Its static information architecture and preview boundary are specified in [Platform Console Foundation](PLATFORM_CONSOLE_FOUNDATION.md).

| Platform role           | Primary console area                                                   |
| ----------------------- | ---------------------------------------------------------------------- |
| PLATFORM_OWNER          | Platform governance and owner succession controls                      |
| PLATFORM_ADMIN          | Platform operations and tenant lifecycle coordination                  |
| PLATFORM_SUPPORT        | Approved, time-limited support grants and scoped support work          |
| PLATFORM_BILLING_ADMIN  | Plans, subscriptions, invoices, and future payment operations          |
| PLATFORM_SECURITY_ADMIN | Security policy, incidents, credential containment, and abuse controls |
| PLATFORM_AUDITOR        | Read-only audit and compliance evidence                                |

The UI must not provide direct tenant-content browsing as a general platform feature. Support access is available only through an approved, scoped, time-limited grant and backend-enforced projection. Navigation is permission-filtered, but backend authorization remains authoritative.

## 4. Shared interaction and visual system

- Use a restrained, light-first administrative interface with neutral surfaces, strong typography, and a single KIVORA accent color.
- Prioritize information hierarchy, readable tables, clear status labels, predictable forms, and useful empty/error/loading states over decoration.
- Keep navigation persistent on desktop and compact/collapsible on smaller screens.
- Support keyboard navigation, visible focus, semantic landmarks, accessible labels, sufficient contrast, and reduced-motion preferences.
- Make tables usable on narrow screens through deliberate column prioritization or responsive card presentation.
- Establish consistent spacing, radii, typography, borders, and status semantics through CSS tokens before adding a component library.
- Avoid adding UI dependencies until component needs and design-system choice are reviewed.

## 5. Frontend/backend parallel delivery contract

Each feature must agree on resource identity and tenant ownership; request/response schemas and API versioning; authentication context and session requirements; effective capabilities and resource-level authorization; validation, conflict, rate-limit, and generic error behavior; pagination/filtering/sorting/concurrency semantics; loading/empty/success/partial/denied UI states; and audit/privacy requirements.

Frontend prototypes may use clearly labeled fixtures while the API is under development. Fixtures must not be presented as live tenant or platform data. Replace them with a typed API adapter only after the corresponding contract is agreed and implemented. Do not add fake authentication, local role switching, or client-side authorization as a substitute for backend controls.

## 6. Route and session boundaries

- `/` remains the public product landing page.
- `/workspace/**` is reserved for the authenticated Tenant Workspace.
- `/platform/**` is reserved for the authenticated Platform Console.
- `/preview/workspace` and `/preview/platform` are static design previews using sample data only.
- `/preview/workspace/content` is a static Tenant Workspace content-library preview. Its entry list, content-type cards, metrics, search field, and filters are illustrative only; they do not read or mutate tenant data.
- No route under `/preview/**` may display real account, staff, tenant, or security-event data.
- Before protected routes are enabled, implement server-side session resolution and route protection consistent with the backend CUSTOMER/PLATFORM domain boundary. Do not rely on middleware-only UI hiding or client-side role checks.

## 7. Delivery sequence

1. Establish design tokens, responsive application shells, navigation primitives, and accessibility baseline.
2. Complete backend session/principal and effective-permission contracts.
3. Integrate Tenant Workspace and Platform Console shells with real session context.
4. Deliver projects, content, media, team, and platform operations feature-by-feature with matching API contracts.
5. Add end-to-end tests for domain separation, tenant isolation, denied access, responsive behavior, and critical workflows.

A preview page is not a production workspace or console. A completed screen is not a completed feature until backend integration, authorization, tests, documentation, and CI evidence are present.

## CUSTOMER security settings preview

A static, unauthenticated design preview is available at `/preview/workspace/security`.

The screen illustrates the intended customer-facing account security area: password sign-in, passkey enrollment status, and a separately governed account-recovery state. It is explicitly marked as preview-only and uses synthetic account data. It does not register credentials, invoke WebAuthn, expose recovery actions, or claim live account security status.

The preview is intentionally honest about unavailable capabilities. Passkey enrollment remains unavailable until the first-credential re-authentication gate, registration ceremony, and secure HTTP routes are implemented. The internal assertion orchestration does not enroll credentials or expose an authenticated settings API. Account recovery must not be replaced by a password-only shortcut when a customer loses all authenticators.

The page is a frontend design deliverable only; no authenticated settings route or production API contract is introduced.

## CUSTOMER content editor preview

An interactive entry-editor design preview is available at `/preview/workspace/content/new`, linked from the content library. It demonstrates the intended authoring hierarchy: title and slug, excerpt, body, publishing state, content type, author, revision context, and search metadata. Sample title, slug, excerpt, body, and SEO fields can be edited in local component state, with a live sample rendering. No data is persisted, and save/publish controls are deliberately disabled. No account, session, permission check, scheduling, revision creation, or backend request is performed.

The preview is a UX artifact only. Tenant-scoped persistence, immutable revision history, typed schema validation, internal authoring services, tenant/RBAC checks, and transactional audit behavior are being delivered as backend foundations. Authenticated CUSTOMER authoring API and frontend integration are being delivered. Media ownership checks, media APIs/uploads, and browser-level end-to-end tests remain pending.


## CUSTOMER authenticated workspace integration

The authenticated customer workspace is implemented under `/workspace/**` and uses the server-issued `__Host-kivora_customer_session` cookie. The `/login` route submits credentials to the CUSTOMER login endpoint; the browser never stores or sends a bearer token. The workspace shell resolves the current session and minimal workspace identity through authenticated API endpoints before rendering tenant data. A missing or expired session redirects to login, and logout delegates revocation and cookie clearing to the API.

The first live workspace surfaces are:

- `/workspace` — organization context, content metrics, and recently updated entries.
- `/workspace/content` — tenant-scoped content entry list with API pagination and status/type filters.
- `/workspace/content-types` — tenant content model library.
- `/workspace/content-types/new` — schema builder for supported typed fields (not available to AUTHOR).
- `/workspace/content/new` — schema-driven entry creation.
- `/workspace/content/[entryId]` — revision-aware editing and editorial workflow actions.

All browser requests use the typed cookie API adapter, `credentials: include`, `cache: no-store`, and redirect rejection. A separately configured API origin must be HTTPS outside localhost development. API path validation prevents origin escape and traversal. Backend permission decisions remain authoritative; frontend role-based action visibility is only a usability aid. Writes send expected revision numbers. Published entries must be explicitly unpublished before editing.

The `/preview/workspace/**` routes remain clearly separated, static sample-data previews. They are not aliases for the authenticated workspace and must not be used to represent live tenant data.


## CUSTOMER API adapter contract tests

The web test suite now verifies the authenticated CUSTOMER request boundary directly: cookie credentials are forced to `include`, requests use `no-store` and reject redirects, login sends credentials only in the request body, session and minimal organization context use their intended endpoints, and non-JSON proxy failures are normalized without exposing upstream HTML. Content adapter tests cover tenant-relative content type and entry routes, list filters/pagination, safe UUID path handling, create/save methods, and expected revision preconditions for editorial transitions.

These tests exercise the browser API adapter in Node with a mocked Fetch transport. The content adapter uses an explicit TypeScript module extension so Node's native ESM test runner resolves the shared request module consistently with the Next.js build. They do not replace browser E2E coverage or deployed TLS/CORS/cookie verification; those remain explicit follow-up validation.


## CUSTOMER content revision history

The authenticated entry editor provides a paginated, read-only revision history panel. Revision lists return only revision number, schema version, and creation time. Selecting a historical revision fetches that single snapshot on demand and previews its field values without replacing the active editing buffer or changing the current revision. Saving still creates a new immutable revision using the current expected revision number. The API returns only the latest revision from the entry detail endpoint; history is retrieved separately in bounded pages.
