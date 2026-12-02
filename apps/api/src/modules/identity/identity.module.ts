import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PrismaService } from '../../database/prisma.service';
import { EmailOutboxModule } from '../email/email-outbox.module';
import { EmailOutboxService } from '../email/email-outbox.service';
import { IdentityTokenIssuanceService } from './identity-token-issuance.service';
import { IdentityTokenConsumptionService } from './identity-token-consumption.service';
import { PasswordHasher } from './password-hasher';
import { Argon2idPasswordHasher } from './argon2id-password-hasher';
import { AuthRateLimitService } from './auth-rate-limit.service';
import { TrustedClientNetworkResolver } from './trusted-client-network.resolver';
import {
  AuthRateLimitKeyProvider,
  EnvironmentAuthRateLimitKeyProvider,
} from './auth-rate-limit-key-provider';

@Module({
  imports: [DatabaseModule, EmailOutboxModule],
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
    {
      provide: IdentityTokenIssuanceService,
      useFactory: (
        prisma: PrismaService,
        emailOutbox: EmailOutboxService,
        rateLimit: AuthRateLimitService,
      ) =>
        new IdentityTokenIssuanceService(
          prisma,
          emailOutbox,
          rateLimit,
          process.env.KIVORA_WEB_BASE_URL ?? '',
        ),
      inject: [PrismaService, EmailOutboxService, AuthRateLimitService],
    },
  ],
  exports: [
    IdentityTokenIssuanceService,
    IdentityTokenConsumptionService,
    Argon2idPasswordHasher,
    AuthRateLimitService,
    TrustedClientNetworkResolver,
  ],
})
export class IdentityModule {}
