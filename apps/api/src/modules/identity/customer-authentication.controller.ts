import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  ServiceUnavailableException,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import {
  CUSTOMER_SESSION_COOKIE_NAME,
  CUSTOMER_SESSION_COOKIE_OPTIONS,
  CustomerAuthenticatedRequest,
  CustomerSessionGuard,
  readCustomerSessionCookie,
} from './customer-session.guard';
import { CustomerSessionIssuanceService } from './customer-session-issuance.service';
import { CustomerSessionLifecycleService } from './customer-session-lifecycle.service';
import { TrustedClientNetworkResolver } from './trusted-client-network.resolver';
import { CustomerLoginDto } from './customer-login.dto';
import { assertCustomerOrigin } from './customer-origin.policy';

@Controller('auth/customer')
export class CustomerAuthenticationController {
  constructor(
    private readonly issuance: CustomerSessionIssuanceService,
    private readonly lifecycle: CustomerSessionLifecycleService,
    private readonly networks: TrustedClientNetworkResolver,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() input: CustomerLoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ authenticated: true; expiresAt: string }> {
    assertCustomerOrigin(request.headers.origin, true);
    this.preventCaching(response);

    if (typeof request.ip !== 'string' || request.ip.length === 0) {
      throw new ServiceUnavailableException('Client network identity is unavailable.');
    }
    const networkIdentifier = this.networks.resolveClientNetwork(request.ip);
    const issued = await this.issuance.login({
      email: input.email,
      password: input.password,
      organizationSlug: input.organizationSlug,
      networkIdentifier,
      requestId: randomUUID(),
    });

    this.issueCookie(response, issued.rawToken, issued.expiresAt);
    return { authenticated: true, expiresAt: issued.expiresAt.toISOString() };
  }

  @Get('session')
  @UseGuards(CustomerSessionGuard)
  getSession(
    @Req() request: CustomerAuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): {
    authenticated: true;
    userId: string;
    organizationId: string;
    membershipId: string;
    role: string;
    membershipStatus: string;
  } {
    this.preventCaching(response);
    const principal = request.customerPrincipal;
    if (!principal) {
      throw new UnauthorizedException('Customer session is invalid or no longer available.');
    }

    return {
      authenticated: true,
      userId: principal.userId,
      organizationId: principal.organizationId,
      membershipId: principal.membershipId,
      role: principal.role,
      membershipStatus: principal.membershipStatus,
    };
  }

  @Post('rotate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CustomerSessionGuard)
  async rotate(
    @Req() request: CustomerAuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ authenticated: true; expiresAt: string }> {
    this.preventCaching(response);
    const rawToken = readCustomerSessionCookie(request.headers.cookie);
    const rotated = await this.lifecycle.rotate(rawToken, randomUUID());
    this.issueCookie(response, rotated.rawToken, rotated.expiresAt);
    return { authenticated: true, expiresAt: rotated.expiresAt.toISOString() };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ authenticated: false }> {
    assertCustomerOrigin(request.headers.origin, true);
    this.preventCaching(response);

    try {
      const rawToken = readCustomerSessionCookie(request.headers.cookie);
      await this.lifecycle.logout(rawToken, randomUUID());
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) {
        throw error;
      }
    }

    response.clearCookie(CUSTOMER_SESSION_COOKIE_NAME, {
      ...CUSTOMER_SESSION_COOKIE_OPTIONS,
    });
    return { authenticated: false };
  }

  private issueCookie(response: Response, rawToken: string, expiresAt: Date): void {
    response.cookie(CUSTOMER_SESSION_COOKIE_NAME, rawToken, {
      ...CUSTOMER_SESSION_COOKIE_OPTIONS,
      expires: expiresAt,
    });
  }

  private preventCaching(response: Response): void {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Pragma', 'no-cache');
  }
}
