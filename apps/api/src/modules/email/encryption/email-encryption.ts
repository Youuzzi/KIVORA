import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const FORMAT_VERSION = 1;
const MAX_PAYLOAD_BYTES = 256 * 1024;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export interface EmailEncryptionKey {
  version: string;
  key: Buffer;
}

export interface EmailEncryptionKeyProvider {
  getActiveKey(): EmailEncryptionKey;
  getKey(version: string): Buffer | undefined;
}

export interface EmailPayloadContext {
  messageId: string;
  recipientEmail: string;
  templateKey: string;
}

export interface EncryptedEmailPayload {
  ciphertext: Uint8Array;
  encryptionKeyVersion: string;
}

export class EmailPayloadEncryptionError extends Error {
  constructor() {
    super('Email payload encryption or decryption failed.');
    this.name = 'EmailPayloadEncryptionError';
  }
}

function validateContext(context: EmailPayloadContext): void {
  if (
    !context.messageId ||
    !context.recipientEmail ||
    !context.templateKey ||
    context.recipientEmail !== context.recipientEmail.trim().toLowerCase()
  ) {
    throw new EmailPayloadEncryptionError();
  }
}

function associatedData(context: EmailPayloadContext, keyVersion: string): Buffer {
  return Buffer.from(
    JSON.stringify([
      'kivora-email-outbox',
      FORMAT_VERSION,
      context.messageId,
      context.recipientEmail,
      context.templateKey,
      keyVersion,
    ]),
    'utf8',
  );
}

function validateKey(key: Buffer, version: string): void {
  if (!KEY_VERSION_PATTERN.test(version) || key.length !== 32) {
    throw new EmailPayloadEncryptionError();
  }
}

export class EmailPayloadEncryptionService {
  constructor(private readonly keyProvider: EmailEncryptionKeyProvider) {}

  encrypt(payload: unknown, context: EmailPayloadContext): EncryptedEmailPayload {
    validateContext(context);

    let serialized: string;
    try {
      const result = JSON.stringify(payload);
      if (result === undefined) {
        throw new Error('Payload is not JSON serializable.');
      }
      serialized = result;
    } catch {
      throw new EmailPayloadEncryptionError();
    }

    const plaintext = Buffer.from(serialized, 'utf8');
    if (plaintext.length === 0 || plaintext.length > MAX_PAYLOAD_BYTES) {
      throw new EmailPayloadEncryptionError();
    }

    const activeKey = this.keyProvider.getActiveKey();
    validateKey(activeKey.key, activeKey.version);

    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, activeKey.key, nonce);
    cipher.setAAD(associatedData(context, activeKey.version));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      ciphertext: Buffer.concat([Buffer.from([FORMAT_VERSION]), nonce, authTag, encrypted]),
      encryptionKeyVersion: activeKey.version,
    };
  }

  decrypt(encryptedPayload: EncryptedEmailPayload, context: EmailPayloadContext): unknown {
    validateContext(context);

    const { ciphertext, encryptionKeyVersion } = encryptedPayload;
    if (
      !(ciphertext instanceof Uint8Array) ||
      ciphertext.byteLength < 1 + NONCE_BYTES + AUTH_TAG_BYTES + 1 ||
      ciphertext[0] !== FORMAT_VERSION
    ) {
      throw new EmailPayloadEncryptionError();
    }
    const envelope = Buffer.from(ciphertext);

    const key = this.keyProvider.getKey(encryptionKeyVersion);
    if (!key) {
      throw new EmailPayloadEncryptionError();
    }
    validateKey(key, encryptionKeyVersion);

    try {
      const nonceStart = 1;
      const tagStart = nonceStart + NONCE_BYTES;
      const encryptedStart = tagStart + AUTH_TAG_BYTES;
      const nonce = envelope.subarray(nonceStart, tagStart);
      const authTag = envelope.subarray(tagStart, encryptedStart);
      const encrypted = envelope.subarray(encryptedStart);
      const decipher = createDecipheriv(ALGORITHM, key, nonce);
      decipher.setAAD(associatedData(context, encryptionKeyVersion));
      decipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      if (plaintext.length > MAX_PAYLOAD_BYTES) {
        throw new Error('Decrypted payload exceeds the supported size.');
      }
      return JSON.parse(plaintext.toString('utf8')) as unknown;
    } catch {
      throw new EmailPayloadEncryptionError();
    }
  }
}

export class EnvironmentEmailEncryptionKeyProvider implements EmailEncryptionKeyProvider {
  private constructor(
    private readonly activeVersion: string,
    private readonly keys: ReadonlyMap<string, Buffer>,
  ) {}

  static fromEnvironment(environment: NodeJS.ProcessEnv): EnvironmentEmailEncryptionKeyProvider {
    const activeVersion = environment.EMAIL_OUTBOX_ACTIVE_KEY_VERSION;
    const rawKeys = environment.EMAIL_OUTBOX_ENCRYPTION_KEYS;

    if (!activeVersion || !KEY_VERSION_PATTERN.test(activeVersion) || !rawKeys) {
      throw new Error('Email outbox encryption key configuration is incomplete.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawKeys);
    } catch {
      throw new Error('Email outbox encryption key configuration is invalid.');
    }

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      !Object.keys(parsed).length
    ) {
      throw new Error('Email outbox encryption key configuration is invalid.');
    }

    const keys = new Map<string, Buffer>();
    for (const [version, encodedKey] of Object.entries(parsed)) {
      if (
        !KEY_VERSION_PATTERN.test(version) ||
        typeof encodedKey !== 'string' ||
        !/^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/.test(encodedKey)
      ) {
        throw new Error('Email outbox encryption key configuration is invalid.');
      }

      const key = Buffer.from(encodedKey, 'base64');
      if (key.length !== 32 || key.toString('base64') !== encodedKey) {
        throw new Error('Email outbox encryption key configuration is invalid.');
      }
      keys.set(version, key);
    }

    if (!keys.has(activeVersion)) {
      throw new Error('Active email outbox encryption key version is unavailable.');
    }

    return new EnvironmentEmailEncryptionKeyProvider(activeVersion, keys);
  }

  getActiveKey(): EmailEncryptionKey {
    const key = this.keys.get(this.activeVersion);
    if (!key) {
      throw new EmailPayloadEncryptionError();
    }
    return { version: this.activeVersion, key: Buffer.from(key) };
  }

  getKey(version: string): Buffer | undefined {
    const key = this.keys.get(version);
    return key ? Buffer.from(key) : undefined;
  }
}
