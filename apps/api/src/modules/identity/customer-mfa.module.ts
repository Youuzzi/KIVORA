import { Module } from '@nestjs/common';
import { AuthorizationModule } from './authorization.module';
import { CustomerMfaStepUpService } from './customer-mfa-step-up.service';
import { CustomerSessionContextService } from './customer-session-context.service';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { CustomerWebAuthnConfiguration } from './customer-webauthn.configuration';
import { CustomerWebAuthnVerifier } from './customer-webauthn.verifier';

@Module({
  imports: [AuthorizationModule, SecurityAuditModule],
  providers: [
    CustomerSessionContextService,
    CustomerMfaStepUpService,
    {
      provide: CustomerWebAuthnConfiguration,
      useFactory: () => new CustomerWebAuthnConfiguration(),
    },
    CustomerWebAuthnVerifier,
  ],
  exports: [
    CustomerSessionContextService,
    CustomerMfaStepUpService,
    CustomerWebAuthnVerifier,
  ],
})
export class CustomerMfaModule {}
