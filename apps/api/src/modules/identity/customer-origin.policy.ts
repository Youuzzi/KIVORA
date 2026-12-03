import { ForbiddenException } from '@nestjs/common';

function configuredOrigins(): ReadonlySet<string> {
  const rawOrigins = process.env.CORS_ORIGINS ?? 'http://localhost:3000';
  const origins = rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.length === 0) {
    throw new Error('CORS_ORIGINS must contain at least one trusted browser origin.');
  }

  for (const origin of origins) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error('CORS_ORIGINS contains an invalid origin.');
    }

    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.origin !== origin ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error('CORS_ORIGINS entries must be bare HTTP or HTTPS origins.');
    }
  }

  return new Set(origins);
}

export function assertCustomerOrigin(origin: unknown, required = false): void {
  if (origin === undefined) {
    if (required) {
      throw new ForbiddenException('A trusted Origin header is required for this request.');
    }
    return;
  }

  if (typeof origin !== 'string' || !origin) {
    throw new ForbiddenException('Request origin is not allowed.');
  }

  if (!configuredOrigins().has(origin)) {
    throw new ForbiddenException('Request origin is not allowed.');
  }
}
