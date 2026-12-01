import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PrismaService } from '../../database/prisma.service';
import { EmailOutboxModule } from '../email/email-outbox.module';
import { EmailOutboxService } from '../email/email-outbox.service';
import { IdentityTokenIssuanceService } from './identity-token-issuance.service';

@Module({
  imports: [DatabaseModule, EmailOutboxModule],
  providers: [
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
  exports: [IdentityTokenIssuanceService],
})
export class IdentityModule {}
