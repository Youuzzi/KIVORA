import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  OrganizationStatus,
  PlatformRole,
  Prisma,
  SupportGrantDecision,
  SupportGrantRequestStatus,
  SupportGrantScope,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';
import { AuthorizationDecisionService } from './authorization-decision.service';
import { PlatformMfaStepUpService } from './platform-mfa-step-up.service';
import type { PlatformMfaStepUpAction } from './platform-mfa-step-up.action';
import type { PlatformAuthorizationPrincipal } from './authorization-policy.service';

interface LockedPlatformStaff {
  id: string;
  user_id: string;
  staff_status: string;
  user_status: string;
}

interface ActivePlatformRole {
  role: PlatformRole;
}

interface LockedOrganization {
  id: string;
  status: OrganizationStatus;
}

interface LockedSupportGrantRequest {
  id: string;
  organization_id: string;
  requester_staff_identity_id: string;
  scope: SupportGrantScope;
  status: SupportGrantRequestStatus;
  requested_expires_at: Date;
}

interface LockedSupportGrant {
  id: string;
  organization_id: string;
  requester_staff_identity_id: string;
  scope: SupportGrantScope;
  revoked_at: Date | null;
}

interface SupportGrantAccessRow {
  grant_id: string;
  request_id: string;
  organization_id: string;
  requester_staff_identity_id: string;
  scope: SupportGrantScope;
  request_status: SupportGrantRequestStatus;
  effective_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  organization_status: OrganizationStatus;
  organization_slug: string;
  organization_display_name: string;
  organization_created_at: Date;
  organization_updated_at: Date;
}

interface DatabaseClock {
  now: Date;
}

export interface RequestSupportGrantInput {
  organizationId: string;
  caseReference: string;
  reason: string;
  durationMinutes?: number;
  requestId?: string;
}

export interface SupportGrantOrganizationMetadata {
  id: string;
  slug: string;
  displayName: string;
  status: OrganizationStatus;
  createdAt: Date;
  updatedAt: Date;
}

const SUPPORT_GRANT_SCOPE: SupportGrantScope = 'ORGANIZATION_METADATA_READ';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CASE_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

@Injectable()
export class PlatformSupportGrantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationDecisionService,
    private readonly audit: SecurityAuditService,
    private readonly stepUp: PlatformMfaStepUpService,
  ) {}

  async requestGrant(
    principal: PlatformAuthorizationPrincipal,
    input: RequestSupportGrantInput,
    stepUpToken: string,
  ): Promise<{ requestId: string; status: 'PENDING'; requestedExpiresAt: Date }> {
    const requestId = this.validateRequestId(input.requestId);
    await this.authorization.authorizePlatform(principal, 'platform.support.grant.request', {
      requestId,
    });

    const organizationId = this.validateUuid(input.organizationId, 'organizationId');
    const caseReference = this.validateCaseReference(input.caseReference);
    const reason = this.validateReason(input.reason, 'A support case reason');
    const durationMinutes = this.validateDuration(input.durationMinutes);

    const result = await this.prisma.$transaction(async (transaction) => {
      const organization = await this.lockOrganization(transaction, organizationId);
      if (!organization || organization.status !== 'ACTIVE') {
        throw new NotFoundException('The requested organization is unavailable.');
      }

      const action: PlatformMfaStepUpAction = {
        purpose: 'SUPPORT_GRANT_REQUEST',
        organizationId,
        caseReference,
        reason,
        durationMinutes,
      };
      if (!(await this.stepUp.consume(transaction, principal, stepUpToken, action))) {
        return { denied: true as const };
      }

      await this.assertCurrentPlatformRole(transaction, principal, ['PLATFORM_SUPPORT']);
      const now = await this.databaseNow(transaction);
      const requestedExpiresAt = new Date(now.getTime() + durationMinutes * 60_000);

      const request = await transaction.supportGrantRequest.create({
        data: {
          organizationId,
          requesterStaffIdentityId: principal.staffIdentityId,
          caseReference,
          reason,
          scope: SUPPORT_GRANT_SCOPE,
          requestedExpiresAt,
        },
        select: { id: true, requestedExpiresAt: true },
      });

      await this.audit.record(transaction, {
        ...this.auditActor(principal),
        organizationId,
        eventType: 'PLATFORM.SUPPORT_GRANT_REQUESTED',
        targetType: 'SUPPORT_GRANT_REQUEST',
        targetId: request.id,
        outcome: 'SUCCEEDED',
        reasonCode: 'SUPPORT_GRANT_REQUESTED',
        requestId,
        metadata: { supportGrantScope: SUPPORT_GRANT_SCOPE },
      });

      return {
        denied: false as const,
        value: {
          requestId: request.id,
          status: 'PENDING' as const,
          requestedExpiresAt: request.requestedExpiresAt,
        },
      };
    });

    if (result.denied) {
      throw new ForbiddenException('Fresh purpose-bound MFA step-up is required.');
    }
    return result.value;
  }

  async decideRequest(
    principal: PlatformAuthorizationPrincipal,
    requestId: string,
    decision: SupportGrantDecision,
    decisionReason: string,
    stepUpToken: string,
    requestCorrelationId?: string,
  ): Promise<{ requestId: string; status: 'APPROVED' | 'REJECTED'; grantId: string | null }> {
    const correlationId = this.validateRequestId(requestCorrelationId);
    await this.authorization.authorizePlatform(principal, 'platform.support.grant.approve', {
      requestId: correlationId,
    });

    const id = this.validateUuid(requestId, 'requestId');
    const reason = this.validateReason(decisionReason, 'A support grant decision reason');
    if (decision !== 'APPROVED' && decision !== 'REJECTED') {
      throw new BadRequestException('A support grant decision must be APPROVED or REJECTED.');
    }

    const result = await this.prisma.$transaction(async (transaction) => {
      const request = await this.lockSupportGrantRequest(transaction, id);
      if (!request) {
        throw new NotFoundException('The support grant request was not found.');
      }
      const now = await this.databaseNow(transaction);
      if (request.status !== 'PENDING' || request.requested_expires_at <= now) {
        throw new ConflictException('Only a live pending support grant request can be decided.');
      }

      const organization = await this.lockOrganization(transaction, request.organization_id);
      if (!organization || organization.status !== 'ACTIVE') {
        throw new ConflictException('The requested organization is no longer active.');
      }

      await this.assertActiveSupportRequester(transaction, request.requester_staff_identity_id);
      if (request.requester_staff_identity_id === principal.staffIdentityId) {
        throw new ForbiddenException('A support grant requester cannot approve their own request.');
      }

      const action: PlatformMfaStepUpAction = {
        purpose: decision === 'APPROVED' ? 'SUPPORT_GRANT_APPROVE' : 'SUPPORT_GRANT_REJECT',
        requestId: id,
        decisionReason: reason,
      };
      if (!(await this.stepUp.consume(transaction, principal, stepUpToken, action))) {
        return { denied: true as const };
      }

      await this.assertCurrentPlatformRole(transaction, principal, [
        'PLATFORM_ADMIN',
        'PLATFORM_SECURITY_ADMIN',
      ]);
      const decisionNow = await this.databaseNow(transaction);
      if (request.requested_expires_at <= decisionNow) {
        throw new ConflictException(
          'The support grant request expired before the decision committed.',
        );
      }

      const approval = await transaction.supportGrantApproval.create({
        data: {
          requestId: id,
          approverStaffIdentityId: principal.staffIdentityId,
          decision,
          decisionReason: reason,
        },
        select: { id: true },
      });

      let grantId: string | null = null;
      if (decision === 'APPROVED') {
        const grant = await transaction.supportGrant.create({
          data: {
            requestId: id,
            approvalId: approval.id,
            expiresAt: request.requested_expires_at,
          },
          select: { id: true },
        });
        await transaction.supportGrantOrganizationMetadataScope.create({
          data: {
            grantId: grant.id,
            requestId: id,
            organizationId: request.organization_id,
          },
        });
        grantId = grant.id;
      }

      await this.audit.record(transaction, {
        ...this.auditActor(principal),
        organizationId: request.organization_id,
        eventType:
          decision === 'APPROVED'
            ? 'PLATFORM.SUPPORT_GRANT_APPROVED'
            : 'PLATFORM.SUPPORT_GRANT_REJECTED',
        targetType: 'SUPPORT_GRANT_REQUEST',
        targetId: id,
        outcome: 'SUCCEEDED',
        reasonCode: decision === 'APPROVED' ? 'SUPPORT_GRANT_APPROVED' : 'SUPPORT_GRANT_REJECTED',
        requestId: correlationId,
        metadata: {
          supportGrantScope: SUPPORT_GRANT_SCOPE,
          ...(grantId ? { supportGrantId: grantId } : {}),
        },
      });

      if (grantId) {
        await this.audit.record(transaction, {
          ...this.auditActor(principal),
          organizationId: request.organization_id,
          eventType: 'PLATFORM.SUPPORT_GRANT_CREATED',
          targetType: 'SUPPORT_GRANT',
          targetId: grantId,
          outcome: 'SUCCEEDED',
          reasonCode: 'SUPPORT_GRANT_CREATED',
          requestId: correlationId,
          metadata: { supportGrantId: grantId, supportGrantScope: SUPPORT_GRANT_SCOPE },
        });
      }

      return {
        denied: false as const,
        value: {
          requestId: id,
          status: decision,
          grantId,
        },
      };
    });

    if (result.denied) {
      throw new ForbiddenException('Fresh purpose-bound MFA step-up is required.');
    }
    return result.value;
  }

  async cancelRequest(
    principal: PlatformAuthorizationPrincipal,
    requestId: string,
    cancellationReason: string,
    stepUpToken: string,
    requestCorrelationId?: string,
  ): Promise<void> {
    const correlationId = this.validateRequestId(requestCorrelationId);
    await this.authorization.authorizePlatform(principal, 'platform.support.grant.request', {
      requestId: correlationId,
    });

    const id = this.validateUuid(requestId, 'requestId');
    const reason = this.validateReason(cancellationReason, 'A support grant cancellation reason');

    const denied = await this.prisma.$transaction(async (transaction) => {
      const request = await this.lockSupportGrantRequest(transaction, id);
      if (!request) {
        throw new NotFoundException('The support grant request was not found.');
      }
      if (request.requester_staff_identity_id !== principal.staffIdentityId) {
        throw new ForbiddenException(
          'Only the requesting support identity may cancel this request.',
        );
      }
      if (request.status !== 'PENDING') {
        throw new ConflictException('Only a pending support grant request can be cancelled.');
      }

      const now = await this.databaseNow(transaction);
      if (request.requested_expires_at <= now) {
        throw new ConflictException('An expired support grant request cannot be cancelled.');
      }

      const action: PlatformMfaStepUpAction = {
        purpose: 'SUPPORT_GRANT_CANCEL',
        requestId: id,
        cancellationReason: reason,
      };
      if (!(await this.stepUp.consume(transaction, principal, stepUpToken, action))) {
        return true;
      }

      await this.assertCurrentPlatformRole(transaction, principal, ['PLATFORM_SUPPORT']);
      const cancellationNow = await this.databaseNow(transaction);
      if (request.requested_expires_at <= cancellationNow) {
        throw new ConflictException(
          'The support grant request expired before cancellation committed.',
        );
      }
      await transaction.supportGrantRequest.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          cancelledAt: cancellationNow,
          cancelledByStaffIdentityId: principal.staffIdentityId,
          cancellationReason: reason,
        },
      });

      await this.audit.record(transaction, {
        ...this.auditActor(principal),
        organizationId: request.organization_id,
        eventType: 'PLATFORM.SUPPORT_GRANT_REQUEST_CANCELLED',
        targetType: 'SUPPORT_GRANT_REQUEST',
        targetId: id,
        outcome: 'SUCCEEDED',
        reasonCode: 'SUPPORT_GRANT_REQUEST_CANCELLED',
        requestId: correlationId,
        metadata: { supportGrantScope: SUPPORT_GRANT_SCOPE },
      });
      return false;
    });

    if (denied) {
      throw new ForbiddenException('Fresh purpose-bound MFA step-up is required.');
    }
  }

  async revokeGrant(
    principal: PlatformAuthorizationPrincipal,
    grantId: string,
    revocationReason: string,
    stepUpToken: string,
    requestCorrelationId?: string,
  ): Promise<void> {
    const correlationId = this.validateRequestId(requestCorrelationId);
    await this.authorization.authorizePlatform(principal, 'platform.support.grant.revoke', {
      requestId: correlationId,
    });

    const id = this.validateUuid(grantId, 'grantId');
    const reason = this.validateReason(revocationReason, 'A support grant revocation reason');

    const denied = await this.prisma.$transaction(async (transaction) => {
      const grant = await this.lockSupportGrant(transaction, id);
      if (!grant) {
        throw new NotFoundException('The support grant was not found.');
      }
      if (grant.revoked_at) {
        throw new ConflictException('The support grant has already been revoked.');
      }

      const action: PlatformMfaStepUpAction = {
        purpose: 'SUPPORT_GRANT_REVOKE',
        grantId: id,
        revocationReason: reason,
      };
      if (!(await this.stepUp.consume(transaction, principal, stepUpToken, action))) {
        return true;
      }

      const role = await this.assertCurrentPlatformRole(transaction, principal, [
        'PLATFORM_SUPPORT',
        'PLATFORM_OWNER',
        'PLATFORM_ADMIN',
        'PLATFORM_SECURITY_ADMIN',
      ]);
      if (
        role === 'PLATFORM_SUPPORT' &&
        grant.requester_staff_identity_id !== principal.staffIdentityId
      ) {
        throw new ForbiddenException('Support staff may revoke only their own support grants.');
      }

      const now = await this.databaseNow(transaction);
      await transaction.supportGrant.update({
        where: { id },
        data: {
          revokedAt: now,
          revokedByStaffIdentityId: principal.staffIdentityId,
          revocationReason: reason,
        },
      });

      await this.audit.record(transaction, {
        ...this.auditActor(principal),
        organizationId: grant.organization_id,
        eventType: 'PLATFORM.SUPPORT_GRANT_REVOKED',
        targetType: 'SUPPORT_GRANT',
        targetId: id,
        outcome: 'SUCCEEDED',
        reasonCode: 'SUPPORT_GRANT_REVOKED',
        requestId: correlationId,
        metadata: { supportGrantId: id, supportGrantScope: grant.scope },
      });
      return false;
    });

    if (denied) {
      throw new ForbiddenException('Fresh purpose-bound MFA step-up is required.');
    }
  }

  async readOrganizationMetadata(
    principal: PlatformAuthorizationPrincipal,
    grantId: string,
    stepUpToken: string,
    requestCorrelationId?: string,
  ): Promise<SupportGrantOrganizationMetadata> {
    const correlationId = this.validateRequestId(requestCorrelationId);
    await this.authorization.authorizePlatform(principal, 'platform.support.grant.use', {
      requestId: correlationId,
    });

    const id = this.validateUuid(grantId, 'grantId');

    let result: { denied: true } | { denied: false; metadata: SupportGrantOrganizationMetadata };
    try {
      result = await this.prisma.$transaction(async (transaction) => {
        const rows = await transaction.$queryRawUnsafe<SupportGrantAccessRow[]>(
          'SELECT support_grant."id" AS "grant_id", ' +
            'request."id" AS "request_id", ' +
            'request."organization_id", ' +
            'request."requester_staff_identity_id", ' +
            'request."scope", ' +
            'request."status" AS "request_status", ' +
            'support_grant."effective_at", ' +
            'support_grant."expires_at", ' +
            'support_grant."revoked_at", ' +
            'organization."status" AS "organization_status", ' +
            'organization."slug" AS "organization_slug", ' +
            'organization."display_name" AS "organization_display_name", ' +
            'organization."created_at" AS "organization_created_at", ' +
            'organization."updated_at" AS "organization_updated_at" ' +
            'FROM "support_grants" AS support_grant ' +
            'INNER JOIN "support_grant_requests" AS request ' +
            'ON request."id" = support_grant."request_id" ' +
            'INNER JOIN "support_grant_organization_metadata_scopes" AS metadata_scope ' +
            'ON metadata_scope."grant_id" = support_grant."id" ' +
            'AND metadata_scope."organization_id" = request."organization_id" ' +
            'INNER JOIN "organizations" AS organization ' +
            'ON organization."id" = request."organization_id" ' +
            'WHERE support_grant."id" = $1::uuid ' +
            'FOR UPDATE OF support_grant, organization',
          id,
        );
        const access = rows[0];
        if (!access) {
          throw new ForbiddenException('The support grant does not authorize this access.');
        }

        if (
          access.requester_staff_identity_id !== principal.staffIdentityId ||
          access.request_status !== 'APPROVED' ||
          access.scope !== SUPPORT_GRANT_SCOPE ||
          access.organization_status !== 'ACTIVE' ||
          access.revoked_at !== null
        ) {
          throw new ForbiddenException('The support grant does not authorize this access.');
        }

        const now = await this.databaseNow(transaction);
        if (access.effective_at > now || access.expires_at <= now) {
          throw new ForbiddenException('The support grant is not currently effective.');
        }

        const action: PlatformMfaStepUpAction = {
          purpose: 'SUPPORT_GRANT_METADATA_READ',
          grantId: id,
        };
        if (!(await this.stepUp.consume(transaction, principal, stepUpToken, action))) {
          return { denied: true as const };
        }

        await this.assertCurrentPlatformRole(transaction, principal, ['PLATFORM_SUPPORT']);
        const accessNow = await this.databaseNow(transaction);
        if (access.effective_at > accessNow || access.expires_at <= accessNow) {
          throw new ForbiddenException('The support grant is not currently effective.');
        }
        await transaction.supportGrantAccessEvent.create({
          data: {
            grantId: id,
            organizationId: access.organization_id,
            actorStaffIdentityId: principal.staffIdentityId,
            scope: SUPPORT_GRANT_SCOPE,
            requestCorrelationId: correlationId,
          },
        });

        await this.audit.record(transaction, {
          ...this.auditActor(principal),
          organizationId: access.organization_id,
          eventType: 'PLATFORM.SUPPORT_GRANT_ACCESS_ALLOWED',
          targetType: 'SUPPORT_GRANT',
          targetId: id,
          outcome: 'SUCCEEDED',
          reasonCode: 'SUPPORT_GRANT_ACCESS_ALLOWED',
          requestId: correlationId,
          metadata: { supportGrantId: id, supportGrantScope: SUPPORT_GRANT_SCOPE },
        });

        return {
          denied: false as const,
          metadata: {
            id: access.organization_id,
            slug: access.organization_slug,
            displayName: access.organization_display_name,
            status: access.organization_status,
            createdAt: access.organization_created_at,
            updatedAt: access.organization_updated_at,
          },
        };
      });
    } catch (error) {
      if (error instanceof ForbiddenException) {
        await this.recordDeniedAccess(principal, id, correlationId ?? null);
      }
      throw error;
    }

    if (result.denied) {
      await this.recordDeniedAccess(principal, id, correlationId ?? null);
      throw new ForbiddenException('Fresh purpose-bound MFA step-up is required.');
    }
    return result.metadata;
  }

  private async assertCurrentPlatformRole(
    transaction: Prisma.TransactionClient,
    principal: PlatformAuthorizationPrincipal,
    allowedRoles: readonly PlatformRole[],
  ): Promise<PlatformRole> {
    const identities = await transaction.$queryRawUnsafe<LockedPlatformStaff[]>(
      'SELECT staff."id", ' +
        'staff."user_id", ' +
        'staff."status" AS "staff_status", ' +
        'account."status" AS "user_status" ' +
        'FROM "platform_staff_identities" AS staff ' +
        'INNER JOIN "users" AS account ON account."id" = staff."user_id" ' +
        'WHERE staff."id" = $1::uuid ' +
        'FOR UPDATE OF staff, account',
      principal.staffIdentityId,
    );
    const identity = identities[0];
    if (
      !identity ||
      identity.user_id !== principal.userId ||
      identity.staff_status !== 'ACTIVE' ||
      identity.user_status !== 'ACTIVE'
    ) {
      throw new ForbiddenException('An active platform staff identity is required.');
    }

    const assignments = await transaction.$queryRawUnsafe<ActivePlatformRole[]>(
      'SELECT "role" ' +
        'FROM "platform_role_assignments" ' +
        'WHERE "staff_identity_id" = $1::uuid ' +
        'AND "revoked_at" IS NULL ' +
        'AND "effective_at" <= clock_timestamp() ' +
        'FOR UPDATE',
      principal.staffIdentityId,
    );
    const assignment = assignments[0];
    if (
      assignments.length !== 1 ||
      !assignment ||
      assignment.role !== principal.role ||
      !allowedRoles.includes(assignment.role)
    ) {
      throw new ForbiddenException('The current platform role does not authorize this operation.');
    }

    return assignment.role;
  }

  private async assertActiveSupportRequester(
    transaction: Prisma.TransactionClient,
    staffIdentityId: string,
  ): Promise<void> {
    const identities = await transaction.$queryRawUnsafe<LockedPlatformStaff[]>(
      'SELECT staff."id", ' +
        'staff."user_id", ' +
        'staff."status" AS "staff_status", ' +
        'account."status" AS "user_status" ' +
        'FROM "platform_staff_identities" AS staff ' +
        'INNER JOIN "users" AS account ON account."id" = staff."user_id" ' +
        'WHERE staff."id" = $1::uuid ' +
        'FOR UPDATE OF staff, account',
      staffIdentityId,
    );
    const identity = identities[0];
    if (!identity || identity.staff_status !== 'ACTIVE' || identity.user_status !== 'ACTIVE') {
      throw new ConflictException('The support grant requester is no longer active.');
    }

    const assignments = await transaction.$queryRawUnsafe<ActivePlatformRole[]>(
      'SELECT "role" ' +
        'FROM "platform_role_assignments" ' +
        'WHERE "staff_identity_id" = $1::uuid ' +
        'AND "revoked_at" IS NULL ' +
        'AND "effective_at" <= clock_timestamp() ' +
        'FOR UPDATE',
      staffIdentityId,
    );
    if (assignments.length !== 1 || assignments[0]?.role !== 'PLATFORM_SUPPORT') {
      throw new ConflictException(
        'The support grant requester no longer has PLATFORM_SUPPORT authority.',
      );
    }
  }

  private async lockOrganization(
    transaction: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<LockedOrganization | undefined> {
    const organizations = await transaction.$queryRawUnsafe<LockedOrganization[]>(
      'SELECT "id", "status" FROM "organizations" WHERE "id" = $1::uuid FOR UPDATE',
      organizationId,
    );
    return organizations[0];
  }

  private async lockSupportGrantRequest(
    transaction: Prisma.TransactionClient,
    requestId: string,
  ): Promise<LockedSupportGrantRequest | undefined> {
    const requests = await transaction.$queryRawUnsafe<LockedSupportGrantRequest[]>(
      'SELECT "id", "organization_id", "requester_staff_identity_id", "scope", "status", ' +
        '"requested_expires_at" FROM "support_grant_requests" WHERE "id" = $1::uuid FOR UPDATE',
      requestId,
    );
    return requests[0];
  }

  private async lockSupportGrant(
    transaction: Prisma.TransactionClient,
    grantId: string,
  ): Promise<LockedSupportGrant | undefined> {
    const grants = await transaction.$queryRawUnsafe<LockedSupportGrant[]>(
      'SELECT support_grant."id", ' +
        'request."organization_id", ' +
        'request."requester_staff_identity_id", ' +
        'request."scope", ' +
        'support_grant."revoked_at" ' +
        'FROM "support_grants" AS support_grant ' +
        'INNER JOIN "support_grant_requests" AS request ' +
        'ON request."id" = support_grant."request_id" ' +
        'WHERE support_grant."id" = $1::uuid ' +
        'FOR UPDATE OF support_grant',
      grantId,
    );
    return grants[0];
  }

  private async databaseNow(transaction: Prisma.TransactionClient): Promise<Date> {
    const [clock] = await transaction.$queryRawUnsafe<DatabaseClock[]>(
      'SELECT clock_timestamp() AS "now"',
    );
    if (!clock) {
      throw new Error('Database clock is unavailable.');
    }
    return clock.now;
  }

  private auditActor(principal: PlatformAuthorizationPrincipal) {
    return {
      actorDomain: 'PLATFORM' as const,
      actorUserId: principal.userId,
      actorStaffIdentityId: principal.staffIdentityId,
      sessionId: principal.sessionId ?? null,
    };
  }

  private async recordDeniedAccess(
    principal: PlatformAuthorizationPrincipal,
    grantId: string,
    requestId: string | null,
  ): Promise<void> {
    await this.prisma.$transaction((transaction) =>
      this.audit.record(transaction, {
        ...this.auditActor(principal),
        eventType: 'PLATFORM.SUPPORT_GRANT_ACCESS_DENIED',
        targetType: 'SUPPORT_GRANT',
        targetId: grantId,
        outcome: 'DENIED',
        reasonCode: 'SUPPORT_GRANT_ACCESS_DENIED',
        requestId,
        metadata: { supportGrantId: grantId },
      }),
    );
  }

  private validateUuid(value: string, field: string): string {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
      throw new BadRequestException(`${field} must be a valid UUID.`);
    }
    return value;
  }

  private validateCaseReference(value: string): string {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (!CASE_REFERENCE_PATTERN.test(normalized)) {
      throw new BadRequestException('A valid support case reference is required.');
    }
    return normalized;
  }

  private validateReason(value: string, label: string): string {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (normalized.length === 0 || normalized.length > 500) {
      throw new BadRequestException(`${label} of 1 to 500 characters is required.`);
    }
    return normalized;
  }

  private validateDuration(value: number | undefined): number {
    const duration = value ?? 30;
    if (!Number.isInteger(duration) || duration < 1 || duration > 60) {
      throw new BadRequestException('Support grant duration must be between 1 and 60 minutes.');
    }
    return duration;
  }

  private validateRequestId(value: string | undefined): string | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== 'string' || !REQUEST_ID_PATTERN.test(value)) {
      throw new BadRequestException('Request correlation ID must be 1 to 128 safe characters.');
    }
    return value;
  }
}
