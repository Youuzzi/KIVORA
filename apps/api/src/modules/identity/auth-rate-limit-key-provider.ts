import { Injectable } from '@nestjs/common';

export interface AuthRateLimitKey {
  version: string;
  secret: Buffer;
}

export abstract class AuthRateLimitKeyProvider {
  abstract getKeys(): readonly AuthRateLimitKey[];
}

@Injectable()
export class EnvironmentAuthRateLimitKeyProvider extends AuthRateLimitKeyProvider {
  private constructor(private readonly keys: AuthRateLimitKey[]) {
    super();
  }

  static fromEnvironment(
    environment: NodeJS.ProcessEnv = process.env,
  ): EnvironmentAuthRateLimitKeyProvider {
    const activeVersion = environment.KIVORA_AUTH_RATE_LIMIT_ACTIVE_KEY_VERSION;
    const encodedKeys = environment.KIVORA_AUTH_RATE_LIMIT_HMAC_KEYS;
    if (!activeVersion || !encodedKeys) {
      throw new Error('Authentication rate limit HMAC key ring is not configured.');
    }

    let parsedKeys: Record<string, unknown>;
    try {
      parsedKeys = JSON.parse(encodedKeys) as Record<string, unknown>;
    } catch {
      throw new Error('Authentication rate limit HMAC key ring must be valid JSON.');
    }

    if (!parsedKeys || typeof parsedKeys !== 'object' || Array.isArray(parsedKeys)) {
      throw new Error('Authentication rate limit HMAC key ring must be a JSON object.');
    }

    const versions = Object.keys(parsedKeys);
    if (versions.length < 1 || versions.length > 2 || !versions.includes(activeVersion)) {
      throw new Error(
        'Authentication rate limit key ring must contain the active key and at most one previous key.',
      );
    }

    const keys = versions.map((version) => {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(version)) {
        throw new Error('Authentication rate limit key version is invalid.');
      }

      const encodedSecret = parsedKeys[version];
      if (typeof encodedSecret !== 'string') {
        throw new Error('Authentication rate limit HMAC keys must be base64 strings.');
      }

      if (!/^[A-Za-z0-9+/]{43}={0,1}$/.test(encodedSecret)) {
        throw new Error('Authentication rate limit HMAC keys must be canonical base64 strings.');
      }

      const secret = Buffer.from(encodedSecret, 'base64');
      if (
        secret.length !== 32 ||
        secret.toString('base64').replace(/=+$/, '') !== encodedSecret.replace(/=+$/, '')
      ) {
        throw new Error('Authentication rate limit HMAC keys must decode to exactly 32 bytes.');
      }

      return { version, secret };
    });

    keys.sort((left, right) =>
      left.version === activeVersion ? -1 : right.version === activeVersion ? 1 : 0,
    );

    return new EnvironmentAuthRateLimitKeyProvider(keys);
  }

  getKeys(): readonly AuthRateLimitKey[] {
    return this.keys.map(({ version, secret }) => ({
      version,
      secret: Buffer.from(secret),
    }));
  }
}
