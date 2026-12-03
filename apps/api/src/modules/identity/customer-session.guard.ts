import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { CustomerAuthorizationPrincipal } from './authorization-policy.service';
import { assertCustomerOrigin } from './customer-origin.policy';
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

export function readCustomerSessionCookie(cookieHeader: string | undefined): string {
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

@Injectable()
export class CustomerSessionGuard implements CanActivate {
  constructor(private readonly sessions: SessionPrincipalResolver) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<CustomerAuthenticatedRequest>();
    const method = request.method.toUpperCase();
    assertCustomerOrigin(request.headers.origin, !SAFE_METHODS.has(method));

    const token = readCustomerSessionCookie(request.headers.cookie);
    const principal = await this.sessions.resolveCustomer(token);
    if (principal.domain !== 'CUSTOMER' || principal.sessionPrincipalDomain !== 'CUSTOMER') {
      throw new UnauthorizedException(INVALID_SESSION_MESSAGE);
    }

    request.customerPrincipal = principal;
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
