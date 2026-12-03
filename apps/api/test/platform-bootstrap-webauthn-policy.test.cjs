const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { describe, it } = require('node:test');
const {
  digestPlatformBootstrapChallenge,
  matchesPlatformBootstrapChallenge,
  assertPlatformBootstrapResponseSize,
  normalizeVerifiedPlatformBootstrapCredential,
} = require('../src/modules/identity/platform-bootstrap-webauthn-policy.cjs');

describe('Platform bootstrap WebAuthn validation policy', () => {
  it('stores and compares only a SHA-256 challenge digest', () => {
    const challenge = randomBytes(32).toString('base64url');
    const digest = digestPlatformBootstrapChallenge(challenge);
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(matchesPlatformBootstrapChallenge(challenge, digest), true);
    assert.equal(
      matchesPlatformBootstrapChallenge(randomBytes(32).toString('base64url'), digest),
      false,
    );
    assert.equal(matchesPlatformBootstrapChallenge(challenge, 'x'.repeat(64)), false);
  });

  it('rejects malformed and oversized challenge input', () => {
    assert.throws(() => digestPlatformBootstrapChallenge('short'));
    assert.throws(() => digestPlatformBootstrapChallenge('x'.repeat(1025)));
    assert.equal(matchesPlatformBootstrapChallenge('valid-challenge-value', 'not-a-digest'), false);
  });

  it('bounds serialized WebAuthn response payloads before verification', () => {
    assert.doesNotThrow(() => assertPlatformBootstrapResponseSize({ id: 'credential' }));
    assert.throws(() => assertPlatformBootstrapResponseSize({ data: 'x'.repeat(65 * 1024) }));
    const circular = {};
    circular.self = circular;
    assert.throws(() => assertPlatformBootstrapResponseSize(circular));
  });

  it('accepts only verified, user-verified credential material', () => {
    const verification = {
      verified: true,
      registrationInfo: {
        userVerified: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        credentialDeviceType: 'singleDevice',
        credentialBackedUp: false,
        credential: {
          id: Buffer.from('credential-id').toString('base64url'),
          publicKey: new Uint8Array([1, 2, 3]),
          counter: 0,
          transports: ['internal'],
        },
      },
    };
    const normalized = normalizeVerifiedPlatformBootstrapCredential(verification);
    assert.equal(normalized.signCount, 0);
    assert.equal(normalized.publicKey.equals(Buffer.from([1, 2, 3])), true);
    assert.deepEqual(normalized.transports, ['internal']);
    assert.throws(() =>
      normalizeVerifiedPlatformBootstrapCredential({
        ...verification,
        registrationInfo: { ...verification.registrationInfo, userVerified: false },
      }),
    );
    assert.throws(() =>
      normalizeVerifiedPlatformBootstrapCredential({
        ...verification,
        registrationInfo: {
          ...verification.registrationInfo,
          credential: { ...verification.registrationInfo.credential, id: 'not base64url!' },
        },
      }),
    );
  });
});
