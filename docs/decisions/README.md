# Architecture Decision Records

Architecture Decision Records (ADRs) capture consequential decisions that affect module boundaries, data ownership, security, API compatibility, deployment, or long-term maintenance.

## When to write an ADR

Create an ADR when a decision:

- Changes a tenant/security boundary or authorization model.
- Adds or changes a core technology or infrastructure dependency.
- Changes public API or SDK compatibility.
- Establishes persistence ownership or cross-module communication.
- Introduces a new integration, billing, or operational contract.
- Has meaningful trade-offs future contributors should understand.

Small implementation details that do not affect shared contracts do not need an ADR.

## Status

Use one of: **Proposed**, **Accepted**, **Deprecated**, or **Superseded**. An accepted ADR records a decision; it does not prove implementation is complete.

## Naming

Use sequential identifiers and descriptive names, for example: ADR-0001-modular-monolith.md.

Do not reuse an identifier. Link superseding ADRs and retain historical records.

## Template

Every ADR should contain:

- Title and unique identifier.
- Status, date, and decision owners.
- Context and constraints.
- Decision and alternatives considered.
- Consequences, trade-offs, and residual risks.
- Security and tenant-isolation impact.
- Operational, migration, and rollback impact.
- Verification evidence required.

## Records

- [ADR-0001: Identity, Tenant Membership, and Management Sessions](ADR-0001-identity-tenant-membership-sessions.md) — accepted global identity, tenant membership, session, and platform/customer trust boundaries.
- [ADR-0002: Customer Authorization and Platform Staff Governance](ADR-0002-customer-authorization-platform-governance.md) — accepted four customer roles, six separate platform roles, support-grant controls, and MFA requirements.
- [ADR-0003: Stage 2 Schema and Security Decisions](ADR-0003-stage-2-schema-security-decisions.md) — ratified invitation/membership lifecycle, domain-bound sessions, platform role cardinality, active-OWNER integrity, typed support scopes, MFA assurance, audit retention, and RLS sequencing.
- [ADR-0004: Platform WebAuthn Credential and Challenge Persistence](ADR-0004-platform-webauthn-persistence.md) — accepted platform credential registry, session-bound short-lived challenge persistence, and PostgreSQL lifecycle invariants.
- [ADR-0005: Platform WebAuthn Verification Library and Policy](ADR-0005-platform-webauthn-verifier.md) — pins the maintained server verifier and sets strict RP/origin, user-verification, attestation, and algorithm policy.
- [ADR-0006: Purpose-Bound Platform MFA Step-Up Evidence](ADR-0006-purpose-bound-platform-mfa-step-up.md) — binds WebAuthn assertions to exact support-grant actions, sessions, short-lived one-time evidence, and transactional consumption.
- [ADR-0007: Platform Trust-Root Bootstrap and Recovery](ADR-0007-platform-trust-root-bootstrap-and-recovery.md) — accepts one-time out-of-band first-owner bootstrap, credential lifecycle, 2-of-3 offline recovery custody, dual-control review, and WebAuthn abuse protection; implementation and operational rehearsal remain pending.

## Review rules

- Prefer a small, explicit decision over a broad document that hides unresolved choices.
- Link relevant product, architecture, security, and API documentation.
- Update affected docs and implementation in the same change set where practical.
- Never use an ADR to bypass security review or required approval.
