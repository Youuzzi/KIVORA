import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationDecisionService } from './authorization-decision.service';
import { AuthorizationPolicyService } from './authorization-policy.service';
import { SessionPrincipalResolver } from './session-principal.resolver';

@Module({
  imports: [DatabaseModule, SecurityAuditModule],
  providers: [AuthorizationPolicyService, AuthorizationDecisionService, SessionPrincipalResolver],
  exports: [AuthorizationPolicyService, AuthorizationDecisionService, SessionPrincipalResolver],
})
export class AuthorizationModule {}
