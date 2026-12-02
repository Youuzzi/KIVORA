import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthorizationPolicyService } from './authorization-policy.service';
import { SessionPrincipalResolver } from './session-principal.resolver';

@Module({
  imports: [DatabaseModule],
  providers: [AuthorizationPolicyService, SessionPrincipalResolver],
  exports: [AuthorizationPolicyService, SessionPrincipalResolver],
})
export class AuthorizationModule {}
