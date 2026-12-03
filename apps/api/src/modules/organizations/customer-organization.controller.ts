import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CurrentCustomerPrincipal,
  CustomerSessionGuard,
} from '../identity/customer-session.guard';
import type { CustomerAuthorizationPrincipal } from '../identity/authorization-policy.service';
import { CustomerOrganizationQueryService } from './customer-organization-query.service';

@Controller('organizations/current')
@UseGuards(CustomerSessionGuard)
export class CustomerOrganizationController {
  constructor(private readonly organizations: CustomerOrganizationQueryService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  getCurrentOrganization(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
  ) {
    return this.organizations.getCurrentOrganization(principal);
  }

  @Get('members')
  @Header('Cache-Control', 'private, no-store')
  listCurrentOrganizationMembers(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
  ) {
    return this.organizations.listCurrentOrganizationMembers(principal);
  }
}
