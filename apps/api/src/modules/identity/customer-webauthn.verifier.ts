import { Injectable, UnauthorizedException } from '@nestjs/common';
import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from '@simplewebauthn/server';
import { CustomerWebAuthnConfiguration } from './customer-webauthn.configuration';
import * as policy from './customer-webauthn.policy';
import type {
  VerifiedCustomerAuthentication,
  VerifiedCustomerRegistration,
} from './customer-webauthn.policy';

export type { VerifiedCustomerAuthentication, VerifiedCustomerRegistration };

/**
 * CUSTOMER cryptographic verifier. It deliberately performs no persistence,
 * session authorization, challenge consumption, audit, or evidence issuance.
 */
@Injectable()
export class CustomerWebAuthnVerifier {
  constructor(private readonly configuration: CustomerWebAuthnConfiguration) {}

  async verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallengeDigest: string,
  ): Promise<VerifiedCustomerRegistration> {
    try {
      policy.assertCustomerWebAuthnResponseSize(response);
      if (!/^[0-9a-f]{64}$/.test(expectedChallengeDigest)) {
        throw new TypeError('Expected CUSTOMER challenge digest is invalid.');
      }

      const settings = this.configuration.getSettings();
      const verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: (candidate) =>
          policy.matchesCustomerWebAuthnChallenge(candidate, expectedChallengeDigest),
        expectedOrigin: settings.allowedOrigins,
        expectedRPID: settings.rpId,
        requireUserVerification: true,
        supportedAlgorithmIDs: [-7, -257],
      });

      return policy.normalizeVerifiedCustomerRegistration(verification);
    } catch {
      throw new UnauthorizedException('CUSTOMER WebAuthn registration could not be verified.');
    }
  }

  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    expectedChallengeDigest: string,
    expectedUserHandle: string,
    credential: {
      credentialId: string;
      publicKey: Uint8Array;
      signCount: number;
      transports: string[];
    },
  ): Promise<VerifiedCustomerAuthentication> {
    try {
      policy.assertCustomerWebAuthnResponseSize(response);
      if (
        !/^[0-9a-f]{64}$/.test(expectedChallengeDigest) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(expectedUserHandle) ||
        response.id !== credential.credentialId ||
        (response.response.userHandle !== null &&
          response.response.userHandle !== undefined &&
          response.response.userHandle !== expectedUserHandle)
      ) {
        throw new TypeError('CUSTOMER WebAuthn authentication binding is invalid.');
      }

      const settings = this.configuration.getSettings();
      const webAuthnCredential: WebAuthnCredential = {
        id: credential.credentialId,
        publicKey: new Uint8Array(credential.publicKey),
        counter: credential.signCount,
        transports: credential.transports as AuthenticatorTransport[],
      };
      const verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (candidate) =>
          policy.matchesCustomerWebAuthnChallenge(candidate, expectedChallengeDigest),
        expectedOrigin: settings.allowedOrigins,
        expectedRPID: settings.rpId,
        requireUserVerification: true,
        credential: webAuthnCredential,
      });

      return policy.normalizeVerifiedCustomerAuthentication(verification);
    } catch {
      throw new UnauthorizedException('CUSTOMER WebAuthn authentication could not be verified.');
    }
  }
}
