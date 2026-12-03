import { createHash, timingSafeEqual } from 'node:crypto';

const CREDENTIAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/;
const AAGUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_SIGNATURE_COUNTER = 0xffff_ffff;
const ALLOWED_DEVICE_TYPES = new Set(['singleDevice', 'multiDevice']);
const ALLOWED_TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card']);

export interface VerifiedCustomerRegistration {
  readonly credentialId: string;
  readonly publicKey: Buffer;
  readonly signCount: number;
  readonly aaguid: string;
  readonly credentialDeviceType: string;
  readonly backedUp: boolean;
  readonly transports: string[];
}

export interface VerifiedCustomerAuthentication {
  readonly newCounter: number;
  readonly credentialDeviceType: string;
  readonly backedUp: boolean;
}

export function digestCustomerWebAuthnChallenge(challenge: string): string {
  if (typeof challenge !== 'string' || challenge.length < 16 || challenge.length > 1024) {
    throw new TypeError('CUSTOMER WebAuthn challenge is invalid.');
  }
  return createHash('sha256').update(challenge, 'utf8').digest('hex');
}

export function matchesCustomerWebAuthnChallenge(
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
  const actual = Buffer.from(digestCustomerWebAuthnChallenge(candidate), 'hex');
  const expected = Buffer.from(expectedDigest, 'hex');
  return timingSafeEqual(actual, expected);
}

export function assertCustomerWebAuthnResponseSize(response: unknown): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(response);
  } catch {
    throw new TypeError('CUSTOMER WebAuthn response is invalid.');
  }
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new TypeError('CUSTOMER WebAuthn response is invalid.');
  }
}

export function normalizeVerifiedCustomerRegistration(
  verification: unknown,
): VerifiedCustomerRegistration {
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
    credential.publicKey.byteLength > 4096 ||
    !Number.isSafeInteger(credential.counter) ||
    credential.counter! < 0 ||
    credential.counter! > MAX_SIGNATURE_COUNTER ||
    typeof info.aaguid !== 'string' ||
    !AAGUID_PATTERN.test(info.aaguid) ||
    typeof info.credentialDeviceType !== 'string' ||
    !ALLOWED_DEVICE_TYPES.has(info.credentialDeviceType) ||
    typeof info.credentialBackedUp !== 'boolean' ||
    (credential.transports !== undefined &&
      (!Array.isArray(credential.transports) ||
        credential.transports.some(
          (transport) => typeof transport !== 'string' || !ALLOWED_TRANSPORTS.has(transport),
        )))
  ) {
    throw new TypeError('CUSTOMER WebAuthn registration could not be verified.');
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

export function normalizeVerifiedCustomerAuthentication(
  verification: unknown,
): VerifiedCustomerAuthentication {
  const result = verification as {
    verified?: boolean;
    authenticationInfo?: {
      userVerified?: boolean;
      newCounter?: number;
      credentialDeviceType?: string;
      credentialBackedUp?: boolean;
    };
  } | null;
  const info = result?.authenticationInfo;
  if (
    result?.verified !== true ||
    info?.userVerified !== true ||
    !Number.isSafeInteger(info.newCounter) ||
    info.newCounter! < 0 ||
    info.newCounter! > MAX_SIGNATURE_COUNTER ||
    typeof info.credentialDeviceType !== 'string' ||
    !ALLOWED_DEVICE_TYPES.has(info.credentialDeviceType) ||
    typeof info.credentialBackedUp !== 'boolean'
  ) {
    throw new TypeError('CUSTOMER WebAuthn authentication could not be verified.');
  }

  return Object.freeze({
    newCounter: info.newCounter!,
    credentialDeviceType: info.credentialDeviceType,
    backedUp: info.credentialBackedUp,
  });
}
