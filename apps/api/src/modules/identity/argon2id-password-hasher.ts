import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { argon2id, argon2Verify } from 'hash-wasm';
import { PasswordHasher } from './password-hasher';

const ARGON2_MEMORY_KIB = 19_456;
const ARGON2_ITERATIONS = 2;
const ARGON2_PARALLELISM = 1;
const ARGON2_HASH_LENGTH = 32;
const ARGON2_SALT_LENGTH = 16;
const MIN_PASSWORD_BYTES = 12;
const MAX_PASSWORD_BYTES = 128;
const MAX_CONCURRENT_HASHES = 2;
const MAX_QUEUED_HASHES = 16;
const MAX_VERIFY_MEMORY_KIB = 65_536;
const MAX_VERIFY_ITERATIONS = 5;

const ARGON2ID_HASH_PATTERN =
  /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

@Injectable()
export class Argon2idPasswordHasher extends PasswordHasher {
  private activeHashes = 0;
  private readonly waiters: Array<() => void> = [];

  async hash(password: string): Promise<string> {
    this.assertPasswordForHashing(password);

    return this.withHashSlot(async () => {
      const encodedHash = await argon2id({
        password,
        salt: randomBytes(ARGON2_SALT_LENGTH),
        parallelism: ARGON2_PARALLELISM,
        iterations: ARGON2_ITERATIONS,
        memorySize: ARGON2_MEMORY_KIB,
        hashLength: ARGON2_HASH_LENGTH,
        outputType: 'encoded',
      });

      if (typeof encodedHash !== 'string' || !this.isSupportedEncodedHash(encodedHash)) {
        throw new Error('Argon2id returned an unsupported encoded password hash.');
      }

      return encodedHash;
    });
  }

  async verify(password: string, encodedHash: string): Promise<boolean> {
    if (
      typeof password !== 'string' ||
      Buffer.byteLength(password, 'utf8') < 1 ||
      Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES ||
      !this.isSupportedEncodedHash(encodedHash)
    ) {
      return false;
    }

    return this.withHashSlot(async () => {
      try {
        return await argon2Verify({ password, hash: encodedHash });
      } catch {
        return false;
      }
    });
  }

  private assertPasswordForHashing(password: string): void {
    if (
      typeof password !== 'string' ||
      Buffer.byteLength(password, 'utf8') < MIN_PASSWORD_BYTES ||
      Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES
    ) {
      throw new Error('Password must contain between 12 and 128 UTF-8 bytes.');
    }
  }

  private isSupportedEncodedHash(encodedHash: string): boolean {
    if (typeof encodedHash !== 'string' || encodedHash.length > 255) {
      return false;
    }

    const match = ARGON2ID_HASH_PATTERN.exec(encodedHash);
    if (!match) {
      return false;
    }

    const [memoryText, iterationText, parallelismText, saltEncoded, digestEncoded] =
      match.slice(1);
    if (!memoryText || !iterationText || !parallelismText || !saltEncoded || !digestEncoded) {
      return false;
    }

    const memorySize = Number(memoryText);
    const iterations = Number(iterationText);
    const parallelism = Number(parallelismText);
    const salt = Buffer.from(saltEncoded, 'base64');
    const digest = Buffer.from(digestEncoded, 'base64');

    return (
      memorySize >= ARGON2_MEMORY_KIB &&
      memorySize <= MAX_VERIFY_MEMORY_KIB &&
      iterations >= ARGON2_ITERATIONS &&
      iterations <= MAX_VERIFY_ITERATIONS &&
      parallelism === ARGON2_PARALLELISM &&
      salt.length === ARGON2_SALT_LENGTH &&
      salt.toString('base64').replace(/=+$/, '') === saltEncoded &&
      digest.length === ARGON2_HASH_LENGTH &&
      digest.toString('base64').replace(/=+$/, '') === digestEncoded
    );
  }

  private async withHashSlot<T>(operation: () => Promise<T>): Promise<T> {
    await this.acquireHashSlot();
    try {
      return await operation();
    } finally {
      this.releaseHashSlot();
    }
  }

  private async acquireHashSlot(): Promise<void> {
    if (this.activeHashes < MAX_CONCURRENT_HASHES && this.waiters.length === 0) {
      this.activeHashes += 1;
      return;
    }

    if (this.waiters.length >= MAX_QUEUED_HASHES) {
      throw new ServiceUnavailableException('Password hashing capacity is temporarily exhausted.');
    }

    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  private releaseHashSlot(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
      return;
    }

    this.activeHashes -= 1;
  }
}
