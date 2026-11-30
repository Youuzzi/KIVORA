import { Module } from '@nestjs/common';
import { OrganizationLifecycleService } from './organization-lifecycle.service';

@Module({
  providers: [OrganizationLifecycleService],
  exports: [OrganizationLifecycleService],
})
export class OrganizationsModule {}
