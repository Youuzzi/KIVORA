const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { describe, it } = require('node:test');
const {
  digestCustomerWebAuthnChallenge,
  matchesCustomerWebAuthnChallenge,
  assertCustomerWebAuthnResponseSize,
  normalizeVerifiedCustomerRegistration,
  normalizeVerifiedCustomerAuthentication,
} = require('../dist/modules/identity/customer-webauthn.policy.js');

describe('CUSTOMER WebAuthn verification policy', () => {
  it('stores and compares only a SHA-256 challenge digest', () => {
    const challenge = randomBytes(32).toString('base64url');
    const digest = digestCustomerWebAuthnChallenge(challenge);
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(matchesCustomerWebAuthnChallenge(challenge, digest), true);
    assert.equal(
      matchesCustomerWebAuthnChallenge(randomBytes(32).toString('base64url'), digest),
      false,
    );
    assert.equal(matchesCustomerWebAuthnChallenge(challenge, 'x'.repeat(64)), false);
  });

  it('rejects malformed and oversized challenge values', () => {
    assert.throws(() => digestCustomerWebAuthnChallenge('short'));
    assert.throws(() => digestCustomerWebAuthnChallenge('x'.repeat(1025)));
    assert.equal(matchesCustomerWebAuthnChallenge('valid-challenge-value', 'not-a-digest'), false);
  });

  it('bounds serialized response payloads before cryptographic verification', () => {
    assert.doesNotThrow(() => assertCustomerWebAuthnResponseSize({ id: 'credential' }));
    assert.throws(() => assertCustomerWebAuthnResponseSize({ data: 'x'.repeat(65 * 1024) }));
    const circular = {};
    circular.self = circular;
    assert.throws(() => assertCustomerWebAuthnResponseSize(circular));
  });

  it('accepts only verified, user-verified registration material', () => {
    const verification = {
      verified: true,
      registrationInfo: {
        userVerified: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        credentialDeviceType: 'singleDevice',
        credentialBackedUp: false,
        credential: {
          id: Buffer.from('customer-credential').toString('base64url'),
          publicKey: new Uint8Array([1, 2, 3]),
          counter: 0,
          transports: ['internal'],
        },
      },
    };
    const normalized = normalizeVerifiedCustomerRegistration(verification);
    assert.equal(normalized.signCount, 0);
    assert.equal(normalized.publicKey.equals(Buffer.from([1, 2, 3])), true);
    assert.deepEqual(normalized.transports, ['internal']);
    assert.throws(() =>
      normalizeVerifiedCustomerRegistration({
        ...verification,
        registrationInfo: { ...verification.registrationInfo, userVerified: false },
      }),
    );
    assert.throws(() =>
      normalizeVerifiedCustomerRegistration({
        ...verification,
        registrationInfo: {
          ...verification.registrationInfo,
          credentialDeviceType: 'unknown-device',
        },
      }),
    );
    assert.throws(() =>
      normalizeVerifiedCustomerRegistration({
        ...verification,
        registrationInfo: {
          ...verification.registrationInfo,
          credential: {
            ...verification.registrationInfo.credential,
            transports: ['unsupported'],
          },
        },
      }),
    );
  });

  it('accepts only verified authentication results with user verification', () => {
    assert.deepEqual(
      normalizeVerifiedCustomerAuthentication({
        verified: true,
        authenticationInfo: {
          userVerified: true,
          newCounter: 3,
          credentialDeviceType: 'multiDevice',
          credentialBackedUp: true,
        },
      }),
      { newCounter: 3, credentialDeviceType: 'multiDevice', backedUp: true },
    );
    assert.throws(() =>
      normalizeVerifiedCustomerAuthentication({
        verified: true,
        authenticationInfo: {
          userVerified: false,
          newCounter: 3,
          credentialDeviceType: 'singleDevice',
          credentialBackedUp: false,
        },
      }),
    );
    assert.throws(() =>
      normalizeVerifiedCustomerAuthentication({
        verified: true,
        authenticationInfo: {
          userVerified: true,
          newCounter: Number.MAX_SAFE_INTEGER + 1,
          credentialDeviceType: 'singleDevice',
          credentialBackedUp: false,
        },
      }),
    );
    assert.throws(() =>
      normalizeVerifiedCustomerAuthentication({
        verified: true,
        authenticationInfo: {
          userVerified: true,
          newCounter: 1,
          credentialDeviceType: 'unknown-device',
          credentialBackedUp: false,
        },
      }),
    );
  });
});
