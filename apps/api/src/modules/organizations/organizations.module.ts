import { Module } from '@nestjs/common';
import { AuthorizationModule } from '../identity/authorization.module';
import { OrganizationLifecycleService } from './organization-lifecycle.service';

@Module({
  imports: [AuthorizationModule],
  providers: [OrganizationLifecycleService],
  exports: [OrganizationLifecycleService],
})
export class OrganizationsModule {}
