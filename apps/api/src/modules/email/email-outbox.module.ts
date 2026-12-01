import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import {
  EmailPayloadEncryptionService,
  EnvironmentEmailEncryptionKeyProvider,
} from './encryption/email-encryption';
import { EmailOutboxService } from './email-outbox.service';

@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: EmailPayloadEncryptionService,
      useFactory: () =>
        new EmailPayloadEncryptionService(
          EnvironmentEmailEncryptionKeyProvider.fromEnvironment(process.env),
        ),
    },
    EmailOutboxService,
  ],
  exports: [EmailOutboxService],
})
export class EmailOutboxModule {}
