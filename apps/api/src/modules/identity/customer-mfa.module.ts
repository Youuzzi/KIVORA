import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthorizationModule } from './authorization.module';
import { CustomerMfaStepUpService } from './customer-mfa-step-up.service';
import { CustomerSessionContextService } from './customer-session-context.service';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { CustomerWebAuthnConfiguration } from './customer-webauthn.configuration';
import { CustomerWebAuthnVerifier } from './customer-webauthn.verifier';
import { CustomerWebAuthnService } from './customer-webauthn.service';

@Module({
  imports: [DatabaseModule, AuthorizationModule, SecurityAuditModule],
  providers: [
    CustomerSessionContextService,
    CustomerMfaStepUpService,
    {
      provide: CustomerWebAuthnConfiguration,
      useFactory: () => new CustomerWebAuthnConfiguration(),
    },
    CustomerWebAuthnVerifier,
    CustomerWebAuthnService,
  ],
  exports: [
    CustomerSessionContextService,
    CustomerMfaStepUpService,
    CustomerWebAuthnVerifier,
    CustomerWebAuthnService,
  ],
})
export class CustomerMfaModule {}
