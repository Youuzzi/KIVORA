const { createHash, timingSafeEqual } = require('node:crypto');

const CREDENTIAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/;
const AAGUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_RESPONSE_BYTES = 64 * 1024;

function digestPlatformBootstrapChallenge(challenge) {
  if (typeof challenge !== 'string' || challenge.length < 16 || challenge.length > 1024) {
    throw new TypeError('Bootstrap WebAuthn challenge is invalid.');
  }
  return createHash('sha256').update(challenge, 'utf8').digest('hex');
}

function matchesPlatformBootstrapChallenge(candidate, expectedDigest) {
  if (
    typeof candidate !== 'string' ||
    typeof expectedDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(expectedDigest)
  ) {
    return false;
  }
  const actual = Buffer.from(digestPlatformBootstrapChallenge(candidate), 'hex');
  const expected = Buffer.from(expectedDigest, 'hex');
  return timingSafeEqual(actual, expected);
}

function assertPlatformBootstrapResponseSize(response) {
  let serialized;
  try {
    serialized = JSON.stringify(response);
  } catch {
    throw new TypeError('Bootstrap WebAuthn response is invalid.');
  }
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new TypeError('Bootstrap WebAuthn response is invalid.');
  }
}

function normalizeVerifiedPlatformBootstrapCredential(verification) {
  const info = verification && verification.registrationInfo;
  const credential = info && info.credential;
  if (
    verification?.verified !== true ||
    info?.userVerified !== true ||
    !credential ||
    typeof credential.id !== 'string' ||
    !CREDENTIAL_ID_PATTERN.test(credential.id) ||
    Buffer.from(credential.id, 'base64url').length === 0 ||
    Buffer.from(credential.id, 'base64url').toString('base64url') !== credential.id ||
    !(credential.publicKey instanceof Uint8Array) ||
    credential.publicKey.byteLength < 1 ||
    !Number.isInteger(credential.counter) ||
    credential.counter < 0 ||
    typeof info.aaguid !== 'string' ||
    !AAGUID_PATTERN.test(info.aaguid) ||
    typeof info.credentialDeviceType !== 'string' ||
    typeof info.credentialBackedUp !== 'boolean' ||
    (credential.transports !== undefined &&
      (!Array.isArray(credential.transports) ||
        credential.transports.some((transport) => typeof transport !== 'string')))
  ) {
    throw new TypeError('Bootstrap WebAuthn registration could not be verified.');
  }

  return Object.freeze({
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey),
    signCount: credential.counter,
    aaguid: info.aaguid,
    credentialDeviceType: info.credentialDeviceType,
    backedUp: info.credentialBackedUp,
    transports: Object.freeze([...(credential.transports ?? [])]),
  });
}

module.exports = {
  digestPlatformBootstrapChallenge,
  matchesPlatformBootstrapChallenge,
  assertPlatformBootstrapResponseSize,
  normalizeVerifiedPlatformBootstrapCredential,
};
