import { Module } from '@nestjs/common';
import { AuthorizationModule } from '../identity/authorization.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { OrganizationLifecycleService } from './organization-lifecycle.service';

@Module({
  imports: [AuthorizationModule, SecurityAuditModule],
  providers: [OrganizationLifecycleService],
  exports: [OrganizationLifecycleService],
})
export class OrganizationsModule {}
