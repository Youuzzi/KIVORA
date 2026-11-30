# KIVORA Product Vision

**Status:** Accepted product direction; detailed commercial and feature policies remain subject to ADRs.

## 1. Product definition

KIVORA is a standalone, API-first **Headless Content Management System (Headless CMS)** delivered as SaaS. It lets organizations manage structured content centrally and deliver published content to websites and applications built with different frontend technologies.

KIVORA owns content management, content governance, media metadata, and delivery contracts. The consuming website owns its layout, visual design, routing, rendering, and application behavior.

## 2. Problem and value

Businesses often need to update copy, product descriptions, prices, images, articles, contact information, navigation, and other content without asking a developer to redeploy an otherwise unchanged website.

KIVORA separates frequently changing content from presentation. If a website fetches content dynamically or implements appropriate cache invalidation/revalidation, eligible updates can appear without redeploying the website. New page layouts, routes, components, or application behavior still require frontend development.

KIVORA must not promise that every arbitrary website can be integrated with zero developer work. Each consuming application needs a supported integration point.

## 3. Customer scenarios

The product must support one consistent tenant, project, plan, entitlement, and integration model for these scenarios:

1. A customer buys a website from ZiroCraft, receives the agreed source-code deliverable, hosts it independently, and later subscribes to KIVORA.
2. A customer buys a website and KIVORA together.
3. A customer already has a website built by another developer or technology and subscribes to KIVORA.

KIVORA must not require a ZiroCraft website-maintenance contract. A customer should be able to continue operating a compatible integration independently.

## 4. Product principles

- **Headless by design:** content is managed independently from frontend presentation.
- **API-first:** documented, versioned contracts are the integration foundation.
- **Developer-friendly:** provide SDKs, clear examples, diagnostics, and predictable errors.
- **Portable:** customers own their content and need practical export/backup paths.
- **Secure by default:** tenant isolation and least privilege are foundational.
- **Honest automation:** detect technology where possible, but provide manual configuration and explain limitations.
- **Progressive complexity:** simple workflows for small teams; deeper controls for advanced integrations.

## 5. Integration methods

The Integration Hub should guide a customer through:

1. Account and organization setup.
2. Website project creation and canonical domain registration.
3. Domain ownership verification (DNS TXT, HTML file, or meta tag, as appropriate).
4. Best-effort technology detection with manual fallback.
5. Recommended integration method.
6. Issuance of appropriately scoped credentials.
7. Connector or SDK installation.
8. Connection test and diagnostics.
9. Schema and field mapping where needed.
10. Explicit activation.

Supported approaches:

- REST Content Delivery API and JavaScript/TypeScript SDK; the developer maps schemas and renders data.
- Platform plugins for explicitly supported platforms (a WordPress plugin may be considered later).
- Embeddable widgets for bounded, self-contained content blocks—not arbitrary editing of a customer's DOM or page layout.
- Custom adapters for unusual stacks.

## 6. Core product capabilities

- Dashboard and organization administration.
- Authentication, identity, memberships, roles, and permissions.
- Website project and domain management.
- Page content and structured content collections.
- Media library and asset metadata.
- Navigation and website-level settings/SEO metadata.
- API credentials, integration configuration, and diagnostics.
- Plans, quotas, and entitlements.
- Audit and activity history.
- Public Content Delivery API for published content.

## 7. Identity and authorization concepts

Keep these concepts separate:

- **User:** a human identity.
- **Organization/Tenant:** customer security and billing boundary.
- **Membership:** a user's relationship to an organization.
- **Role/Permission:** what a member may do.
- **Plan/Entitlement:** which capabilities and quotas are available.
- **Website Project:** a website or application connected to the tenant.

Initial customer role direction: OWNER, ADMIN, EDITOR, AUTHOR.

Platform staff roles are separate from customer roles:

- PLATFORM_OWNER
- PLATFORM_ADMIN
- PLATFORM_SUPPORT
- PLATFORM_BILLING_ADMIN
- PLATFORM_SECURITY_ADMIN
- PLATFORM_AUDITOR

Platform staff must not receive unrestricted tenant-content access by default. Support access must use approved, scoped, time-limited grants with audit evidence. Detailed permission matrices and break-glass procedures require security design and ADRs before implementation.

## 8. Commercial model

Plans and entitlements should be modeled independently from authorization. A user may be authorized to perform an action while the tenant's plan does not include the capability; conversely, an entitlement must never grant a user permission they do not hold.

Payment gateway selection and billing-provider integration are not yet committed. Initial design should avoid coupling core content workflows to a particular payment provider.

## 9. Non-goals

KIVORA is not intended to be:

- A universal no-code website builder.
- A replacement for a customer's frontend framework or source repository.
- A general-purpose hosting or deployment platform for customer websites.
- A POS or WMS module, shared database, or shared identity system.
- A mechanism that requires customers to surrender ownership of website source code.

## 10. Success criteria

Product success requires reliable authoring and publishing, predictable public delivery, practical integration for different stacks, tenant-safe administration, clear onboarding diagnostics, and customer-accessible export/backup. Each criterion must become testable acceptance criteria during implementation.
