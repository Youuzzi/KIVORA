import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationDecisionService } from './authorization-decision.service';
import { AuthorizationPolicyService } from './authorization-policy.service';
import { SessionPrincipalResolver } from './session-principal.resolver';
import { PlatformSessionContextService } from './platform-session-context.service';

@Module({
  imports: [DatabaseModule, SecurityAuditModule],
  providers: [
    AuthorizationPolicyService,
    AuthorizationDecisionService,
    SessionPrincipalResolver,
    PlatformSessionContextService,
  ],
  exports: [
    AuthorizationPolicyService,
    AuthorizationDecisionService,
    SessionPrincipalResolver,
    PlatformSessionContextService,
  ],
})
export class AuthorizationModule {}
