import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SecurityAuditModule } from '../audit/security-audit.module';
import { AuthorizationModule } from './authorization.module';
import { PlatformWebAuthnConfiguration } from './platform-webauthn.configuration';
import { PlatformWebAuthnService } from './platform-webauthn.service';
import { PlatformBootstrapWebAuthnVerifier } from './platform-bootstrap-webauthn-verifier';

@Module({
  imports: [DatabaseModule, SecurityAuditModule, AuthorizationModule],
  providers: [
    {
      provide: PlatformWebAuthnConfiguration,
      useFactory: () => new PlatformWebAuthnConfiguration(),
    },
    PlatformBootstrapWebAuthnVerifier,
    PlatformWebAuthnService,
  ],
  exports: [PlatformWebAuthnService, PlatformBootstrapWebAuthnVerifier],
})
export class PlatformWebAuthnModule {}
