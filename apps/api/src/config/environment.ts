import { TrustedClientNetworkResolver } from '../modules/identity/trusted-client-network.resolver';

export interface RuntimeEnvironment {
  apiPort: number;
  corsOrigins: string[];
  trustedProxyCidrs: string[];
}

export function loadRuntimeEnvironment(environment: NodeJS.ProcessEnv): RuntimeEnvironment {
  const rawPort = environment.API_PORT ?? '4000';
  const apiPort = Number(rawPort);

  if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65_535) {
    throw new Error('API_PORT must be an integer between 1 and 65535.');
  }

  const rawOrigins = environment.CORS_ORIGINS ?? 'http://localhost:3000';
  const corsOrigins = rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (corsOrigins.length === 0) {
    throw new Error('CORS_ORIGINS must contain at least one HTTP or HTTPS origin.');
  }

  for (const origin of corsOrigins) {
    let parsed: URL;

    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGINS contains an invalid URL: ${origin}`);
    }

    const isAllowedOrigin =
      ['http:', 'https:'].includes(parsed.protocol) &&
      parsed.origin === origin &&
      !parsed.username &&
      !parsed.password;

    if (!isAllowedOrigin) {
      throw new Error(`CORS_ORIGINS entries must be bare HTTP or HTTPS origins: ${origin}`);
    }
  }

  const trustedProxyCidrs = TrustedClientNetworkResolver.parseTrustedProxyCidrs(
    environment.KIVORA_TRUSTED_PROXY_CIDRS,
  );

  return { apiPort, corsOrigins, trustedProxyCidrs };
}
