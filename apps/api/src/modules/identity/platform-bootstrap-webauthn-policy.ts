import { createHash, timingSafeEqual } from 'node:crypto';

const CREDENTIAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/;
const AAGUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_RESPONSE_BYTES = 64 * 1024;

export interface VerifiedPlatformBootstrapCredential {
  readonly credentialId: string;
  readonly publicKey: Buffer;
  readonly signCount: number;
  readonly aaguid: string;
  readonly credentialDeviceType: string;
  readonly backedUp: boolean;
  readonly transports: string[];
}

export function digestPlatformBootstrapChallenge(challenge: string): string {
  if (typeof challenge !== 'string' || challenge.length < 16 || challenge.length > 1024) {
    throw new TypeError('Bootstrap WebAuthn challenge is invalid.');
  }
  return createHash('sha256').update(challenge, 'utf8').digest('hex');
}

export function matchesPlatformBootstrapChallenge(
  candidate: string,
  expectedDigest: string,
): boolean {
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

export function assertPlatformBootstrapResponseSize(response: unknown): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(response);
  } catch {
    throw new TypeError('Bootstrap WebAuthn response is invalid.');
  }
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new TypeError('Bootstrap WebAuthn response is invalid.');
  }
}

export function normalizeVerifiedPlatformBootstrapCredential(
  verification: unknown,
): VerifiedPlatformBootstrapCredential {
  const result = verification as {
    verified?: boolean;
    registrationInfo?: {
      userVerified?: boolean;
      aaguid?: string;
      credentialDeviceType?: string;
      credentialBackedUp?: boolean;
      credential?: {
        id?: string;
        publicKey?: Uint8Array;
        counter?: number;
        transports?: string[];
      };
    };
  } | null;
  const info = result?.registrationInfo;
  const credential = info?.credential;
  if (
    result?.verified !== true ||
    info?.userVerified !== true ||
    !credential ||
    typeof credential.id !== 'string' ||
    !CREDENTIAL_ID_PATTERN.test(credential.id) ||
    Buffer.from(credential.id, 'base64url').length === 0 ||
    Buffer.from(credential.id, 'base64url').toString('base64url') !== credential.id ||
    !(credential.publicKey instanceof Uint8Array) ||
    credential.publicKey.byteLength < 1 ||
    !Number.isInteger(credential.counter) ||
    credential.counter! < 0 ||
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
    signCount: credential.counter!,
    aaguid: info.aaguid,
    credentialDeviceType: info.credentialDeviceType,
    backedUp: info.credentialBackedUp,
    transports: [...(credential.transports ?? [])],
  });
}
