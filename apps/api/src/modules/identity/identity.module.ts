import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { SecurityAuditService } from '../audit/security-audit.service';
import { PrismaService } from '../../database/prisma.service';
import { EmailOutboxModule } from '../email/email-outbox.module';
import { EmailOutboxService } from '../email/email-outbox.service';
import { IdentityTokenIssuanceService } from './identity-token-issuance.service';
import { IdentityTokenConsumptionService } from './identity-token-consumption.service';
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
  imports: [DatabaseModule, EmailOutboxModule, SecurityAuditModule],
  providers: [
    {
      provide: AuthRateLimitKeyProvider,
      useFactory: () => EnvironmentAuthRateLimitKeyProvider.fromEnvironment(),
    },
    AuthRateLimitService,
    TrustedClientNetworkResolver,
    Argon2idPasswordHasher,
    { provide: PasswordHasher, useExisting: Argon2idPasswordHasher },
    IdentityTokenConsumptionService,
    CustomerSessionIssuanceService,
    CustomerSessionLifecycleService,
    {
      provide: IdentityTokenIssuanceService,
      useFactory: (
        prisma: PrismaService,
        emailOutbox: EmailOutboxService,
        rateLimit: AuthRateLimitService,
        audit: SecurityAuditService,
      ) =>
        new IdentityTokenIssuanceService(
          prisma,
          emailOutbox,
          rateLimit,
          audit,
          process.env.KIVORA_WEB_BASE_URL ?? '',
        ),
      inject: [PrismaService, EmailOutboxService, AuthRateLimitService, SecurityAuditService],
    },
  ],
  exports: [
    IdentityTokenIssuanceService,
    IdentityTokenConsumptionService,
    CustomerSessionIssuanceService,
    CustomerSessionLifecycleService,
    Argon2idPasswordHasher,
    AuthRateLimitService,
    TrustedClientNetworkResolver,
  ],
})
export class IdentityModule {}
