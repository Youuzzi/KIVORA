import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationModule } from '../identity/authorization.module';
import { CustomerMfaModule } from '../identity/customer-mfa.module';
import { ContentAuthoringService } from './content-authoring.service';
import { ContentSchemaValidator } from './content-schema.validator';

@Module({
  imports: [DatabaseModule, AuthorizationModule, CustomerMfaModule, SecurityAuditModule],
  providers: [ContentAuthoringService, ContentSchemaValidator],
  exports: [ContentAuthoringService, ContentSchemaValidator],
})
export class ContentModule {}
