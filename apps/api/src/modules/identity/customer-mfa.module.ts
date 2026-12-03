import { Module } from '@nestjs/common';
import { AuthorizationModule } from './authorization.module';
import { CustomerMfaStepUpService } from './customer-mfa-step-up.service';
import { CustomerSessionContextService } from './customer-session-context.service';
import { SecurityAuditModule } from '../audit/security-audit.module';

@Module({
  imports: [AuthorizationModule, SecurityAuditModule],
  providers: [CustomerSessionContextService, CustomerMfaStepUpService],
  exports: [CustomerSessionContextService, CustomerMfaStepUpService],
})
export class CustomerMfaModule {}
