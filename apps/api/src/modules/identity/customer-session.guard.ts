import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { CustomerAuthorizationPrincipal } from './authorization-policy.service';
import { SessionPrincipalResolver } from './session-principal.resolver';

export const CUSTOMER_SESSION_COOKIE_NAME = '__Host-kivora_customer_session';

export const CUSTOMER_SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax' as const,
  path: '/',
} as const;

export type CustomerAuthenticatedRequest = Request & {
  customerPrincipal?: CustomerAuthorizationPrincipal;
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const INVALID_SESSION_MESSAGE = 'Customer session is invalid or no longer available.';

function readCookieValue(cookieHeader: string | undefined): string {
  if (typeof cookieHeader !== 'string' || cookieHeader.length > 8192) {
    throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
  }

  let token: string | undefined;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) {
      continue;
    }

    const name = part.slice(0, separator).trim();
    if (name !== CUSTOMER_SESSION_COOKIE_NAME) {
      continue;
    }

    if (token !== undefined) {
      throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
    }

    token = part.slice(separator + 1).trim();
  }

  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
  }

  return token;
}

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

@Injectable()
export class CustomerSessionGuard implements CanActivate {
  private readonly allowedOrigins = configuredOrigins();

  constructor(private readonly sessions: SessionPrincipalResolver) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<CustomerAuthenticatedRequest>();
    const origin = request.headers.origin;

    if (
      (typeof origin === 'string' && !this.allowedOrigins.has(origin)) ||
      (origin !== undefined && typeof origin !== 'string')
    ) {
      throw new ForbiddenException('Request origin is not allowed.');
    }

    const method = request.method.toUpperCase();
    if (!SAFE_METHODS.has(method) && (typeof origin !== 'string' || !origin)) {
      throw new ForbiddenException('A trusted Origin header is required for this request.');
    }

    const token = readCookieValue(request.headers.cookie);
    request.customerPrincipal = await this.sessions.resolveCustomer(token);

    if (
      request.customerPrincipal.domain !== 'CUSTOMER' ||
      request.customerPrincipal.sessionPrincipalDomain !== 'CUSTOMER'
    ) {
      throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
    }

    return true;
  }
}

export const CurrentCustomerPrincipal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): CustomerAuthorizationPrincipal => {
    const request = context.switchToHttp().getRequest<CustomerAuthenticatedRequest>();
    if (!request.customerPrincipal) {
      throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
    }

    return request.customerPrincipal;
  },
);
