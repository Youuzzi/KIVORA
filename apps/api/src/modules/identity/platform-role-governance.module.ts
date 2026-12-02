import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationModule } from './authorization.module';
import { PlatformRoleGovernanceService } from './platform-role-governance.service';

@Module({
  imports: [DatabaseModule, SecurityAuditModule, AuthorizationModule],
  providers: [PlatformRoleGovernanceService],
  exports: [PlatformRoleGovernanceService],
})
export class PlatformRoleGovernanceModule {}
