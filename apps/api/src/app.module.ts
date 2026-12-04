import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './modules/health/health.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { CustomerAuthenticationModule } from './modules/identity/customer-authentication.module';
import { PlatformRoleGovernanceModule } from './modules/identity/platform-role-governance.module';
import { PlatformSupportGrantModule } from './modules/identity/platform-support-grant.module';
import { PlatformWebAuthnModule } from './modules/identity/platform-webauthn.module';
import { ContentModule } from './modules/content/content.module';

@Module({
  imports: [
    DatabaseModule,
    HealthModule,
    OrganizationsModule,
    CustomerAuthenticationModule,
    PlatformRoleGovernanceModule,
    PlatformSupportGrantModule,
    PlatformWebAuthnModule,
    ContentModule,
  ],
})
export class AppModule {}
