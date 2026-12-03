import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationModule } from './authorization.module';
import { CustomerAuthenticationController } from './customer-authentication.controller';
import { CustomerSessionIssuanceService } from './customer-session-issuance.service';
import { CustomerSessionLifecycleService } from './customer-session-lifecycle.service';
import { PasswordHasher } from './password-hasher';
import { Argon2idPasswordHasher } from './argon2id-password-hasher';
import { AuthRateLimitService } from './auth-rate-limit.service';
import { TrustedClientNetworkResolver } from './trusted-client-network.resolver';
import {
  AuthRateLimitKeyProvider,
  EnvironmentAuthRateLimitKeyProvider,
} from './auth-rate-limit-key-provider';

@Module({
  imports: [DatabaseModule, SecurityAuditModule, AuthorizationModule],
  providers: [
    {
      provide: AuthRateLimitKeyProvider,
      useFactory: () => EnvironmentAuthRateLimitKeyProvider.fromEnvironment(),
    },
    AuthRateLimitService,
    TrustedClientNetworkResolver,
    Argon2idPasswordHasher,
    { provide: PasswordHasher, useExisting: Argon2idPasswordHasher },
    CustomerSessionIssuanceService,
    CustomerSessionLifecycleService,
  ],
  controllers: [CustomerAuthenticationController],
})
export class CustomerAuthenticationModule {}
