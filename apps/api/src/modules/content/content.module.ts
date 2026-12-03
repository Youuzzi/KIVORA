import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationModule } from '../identity/authorization.module';
import { CustomerMfaModule } from '../identity/customer-mfa.module';
import { ContentAuthoringService } from './content-authoring.service';
import { ContentSchemaValidator } from './content-schema.validator';
import { CustomerContentController } from './customer-content.controller';

@Module({
  imports: [DatabaseModule, AuthorizationModule, CustomerMfaModule, SecurityAuditModule],
  controllers: [CustomerContentController],
  providers: [ContentAuthoringService, ContentSchemaValidator],
  exports: [ContentAuthoringService, ContentSchemaValidator],
})
export class ContentModule {}
