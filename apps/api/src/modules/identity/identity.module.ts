import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PrismaService } from '../../database/prisma.service';
import { EmailOutboxModule } from '../email/email-outbox.module';
import { EmailOutboxService } from '../email/email-outbox.service';
import { IdentityTokenIssuanceService } from './identity-token-issuance.service';
import { IdentityTokenConsumptionService } from './identity-token-consumption.service';
import { PasswordHasher } from './password-hasher';
import { Argon2idPasswordHasher } from './argon2id-password-hasher';

@Module({
  imports: [DatabaseModule, EmailOutboxModule],
  providers: [
    Argon2idPasswordHasher,
    { provide: PasswordHasher, useExisting: Argon2idPasswordHasher },
    IdentityTokenConsumptionService,
    {
      provide: IdentityTokenIssuanceService,
      useFactory: (prisma: PrismaService, emailOutbox: EmailOutboxService) =>
        new IdentityTokenIssuanceService(
          prisma,
          emailOutbox,
          process.env.KIVORA_WEB_BASE_URL ?? '',
        ),
      inject: [PrismaService, EmailOutboxService],
    },
  ],
  exports: [
    IdentityTokenIssuanceService,
    IdentityTokenConsumptionService,
    Argon2idPasswordHasher,
  ],
})
export class IdentityModule {}
