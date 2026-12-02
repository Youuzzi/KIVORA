import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationModule } from './authorization.module';
import { PlatformMfaStepUpService } from './platform-mfa-step-up.service';

@Module({
  imports: [DatabaseModule, SecurityAuditModule, AuthorizationModule],
  providers: [PlatformMfaStepUpService],
  exports: [PlatformMfaStepUpService],
})
export class PlatformMfaStepUpModule {}
