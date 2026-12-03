import { Injectable, UnauthorizedException } from '@nestjs/common';
import { verifyRegistrationResponse, type RegistrationResponseJSON } from '@simplewebauthn/server';
import { PlatformWebAuthnConfiguration } from './platform-webauthn.configuration';
import * as policy from './platform-bootstrap-webauthn-policy';
import type { VerifiedPlatformBootstrapCredential } from './platform-bootstrap-webauthn-policy';

export type { VerifiedPlatformBootstrapCredential };

/**
 * Cryptographic registration verifier shared by ordinary enrollment and the
 * future out-of-band trust-root ceremony. This class performs no persistence,
 * session creation, authorization, or challenge consumption.
 */
@Injectable()
export class PlatformBootstrapWebAuthnVerifier {
  constructor(private readonly configuration: PlatformWebAuthnConfiguration) {}

  async verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallengeDigest: string,
  ): Promise<VerifiedPlatformBootstrapCredential> {
    try {
      policy.assertPlatformBootstrapResponseSize(response);
      if (!/^[0-9a-f]{64}$/.test(expectedChallengeDigest)) {
        throw new TypeError('Expected challenge digest is invalid.');
      }

      const settings = this.configuration.getSettings();
      const verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: (candidate) =>
          policy.matchesPlatformBootstrapChallenge(candidate, expectedChallengeDigest),
        expectedOrigin: settings.allowedOrigins,
        expectedRPID: settings.rpId,
        requireUserVerification: true,
        supportedAlgorithmIDs: [-7, -257],
      });

      return policy.normalizeVerifiedPlatformBootstrapCredential(verification);
    } catch {
      throw new UnauthorizedException('WebAuthn registration could not be verified.');
    }
  }
}
