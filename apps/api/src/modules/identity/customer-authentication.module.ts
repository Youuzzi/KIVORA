import { Module } from '@nestjs/common';
import { AuthorizationModule } from './authorization.module';
import { IdentityModule } from './identity.module';
import { CustomerAuthenticationController } from './customer-authentication.controller';

@Module({
  imports: [IdentityModule, AuthorizationModule],
  controllers: [CustomerAuthenticationController],
})
export class CustomerAuthenticationModule {}
