import { Module } from '@nestjs/common';
import { AuthorizationModule } from '../identity/authorization.module';
import { CustomerMfaModule } from '../identity/customer-mfa.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { OrganizationLifecycleService } from './organization-lifecycle.service';
import { CustomerOrganizationQueryService } from './customer-organization-query.service';
import { CustomerOrganizationController } from './customer-organization.controller';

@Module({
  imports: [AuthorizationModule, SecurityAuditModule, CustomerMfaModule],
  providers: [OrganizationLifecycleService, CustomerOrganizationQueryService],
  controllers: [CustomerOrganizationController],
  exports: [OrganizationLifecycleService, CustomerOrganizationQueryService],
})
export class OrganizationsModule {}
