import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationModule } from './authorization.module';
import { PlatformSupportGrantService } from './platform-support-grant.service';

@Module({
  imports: [DatabaseModule, SecurityAuditModule, AuthorizationModule],
  providers: [PlatformSupportGrantService],
  exports: [PlatformSupportGrantService],
})
export class PlatformSupportGrantModule {}
