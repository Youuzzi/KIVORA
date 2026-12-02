import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';
import {
  AuthorizationPolicyService,
  type CustomerAuthorizationContext,
  type CustomerAuthorizationPrincipal,
  type CustomerPermission,
  type PlatformAuthorizationPrincipal,
  type PlatformPermission,
} from './authorization-policy.service';

interface AuthorizationDecisionOptions {
  requestId?: string;
}

@Injectable()
export class AuthorizationDecisionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: SecurityAuditService,
    private readonly policy: AuthorizationPolicyService,
  ) {}

  async authorizeCustomer(
    principal: CustomerAuthorizationPrincipal | null | undefined,
    permission: CustomerPermission,
    context: CustomerAuthorizationContext,
    options: AuthorizationDecisionOptions = {},
  ): Promise<void> {
    try {
      this.policy.authorizeCustomer(principal, permission, context);
    } catch (error) {
      if (principal?.domain === 'CUSTOMER' && principal.sessionPrincipalDomain === 'CUSTOMER') {
        await this.recordDecision({
          actorDomain: 'CUSTOMER',
          actorUserId: principal.userId,
          organizationId: principal.organizationId,
          eventType: 'AUTHORIZATION.CUSTOMER_PERMISSION_DECIDED',
          targetType: 'CUSTOMER_MEMBERSHIP',
          targetId: principal.membershipId,
          outcome: error instanceof ForbiddenException ? 'DENIED' : 'FAILED',
          reasonCode:
            error instanceof ForbiddenException
              ? this.permissionReason(permission)
              : 'POLICY_EVALUATION_ERROR',
          requestId: options.requestId,
        });
      }
      throw error;
    }

    if (!principal) {
      throw new ForbiddenException('The requested action is not authorized.');
    }

    await this.recordDecision({
      actorDomain: 'CUSTOMER',
      actorUserId: principal.userId,
      organizationId: principal.organizationId,
      eventType: 'AUTHORIZATION.CUSTOMER_PERMISSION_DECIDED',
      targetType: 'CUSTOMER_MEMBERSHIP',
      targetId: principal.membershipId,
      outcome: 'SUCCEEDED',
      reasonCode: this.permissionReason(permission),
      requestId: options.requestId,
    });
  }

  async authorizePlatform(
    principal: PlatformAuthorizationPrincipal | null | undefined,
    permission: PlatformPermission,
    options: AuthorizationDecisionOptions = {},
  ): Promise<void> {
    try {
      this.policy.authorizePlatform(principal, permission);
    } catch (error) {
      if (principal?.domain === 'PLATFORM' && principal.sessionPrincipalDomain === 'PLATFORM') {
        await this.recordDecision({
          actorDomain: 'PLATFORM',
          actorUserId: principal.userId,
          actorStaffIdentityId: principal.staffIdentityId,
          sessionId: principal.sessionId ?? null,
          eventType: 'AUTHORIZATION.PLATFORM_PERMISSION_DECIDED',
          targetType: 'PLATFORM_STAFF_IDENTITY',
          targetId: principal.staffIdentityId,
          outcome: error instanceof ForbiddenException ? 'DENIED' : 'FAILED',
          reasonCode:
            error instanceof ForbiddenException
              ? this.permissionReason(permission)
              : 'POLICY_EVALUATION_ERROR',
          requestId: options.requestId,
        });
      }
      throw error;
    }

    if (!principal) {
      throw new ForbiddenException('The requested action is not authorized.');
    }

    await this.recordDecision({
      actorDomain: 'PLATFORM',
      actorUserId: principal.userId,
      actorStaffIdentityId: principal.staffIdentityId,
      sessionId: principal.sessionId ?? null,
      eventType: 'AUTHORIZATION.PLATFORM_PERMISSION_DECIDED',
      targetType: 'PLATFORM_STAFF_IDENTITY',
      targetId: principal.staffIdentityId,
      outcome: 'SUCCEEDED',
      reasonCode: this.permissionReason(permission),
      requestId: options.requestId,
    });
  }

  private async recordDecision(
    input: Parameters<SecurityAuditService['record']>[1],
  ): Promise<void> {
    await this.prisma.$transaction((transaction) => this.audit.record(transaction, input));
  }

  private permissionReason(permission: string): string {
    return `PERMISSION_${permission.replace(/\./g, '_').toUpperCase()}`;
  }
}
