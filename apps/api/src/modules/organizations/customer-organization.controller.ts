import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { CurrentCustomerPrincipal, CustomerSessionGuard } from '../identity/customer-session.guard';
import type { CustomerAuthorizationPrincipal } from '../identity/authorization-policy.service';
import { CustomerOrganizationQueryService } from './customer-organization-query.service';
import { CustomerOrganizationMembersQueryDto } from './customer-organization-members-query.dto';

@Controller('organizations/current')
@UseGuards(CustomerSessionGuard)
export class CustomerOrganizationController {
  constructor(private readonly organizations: CustomerOrganizationQueryService) {}

  @Get('context')
  @Header('Cache-Control', 'private, no-store')
  getCurrentOrganizationContext(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
  ) {
    return this.organizations.getCurrentOrganizationContext(principal);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  getCurrentOrganization(@CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal) {
    return this.organizations.getCurrentOrganization(principal);
  }

  @Get('members')
  @Header('Cache-Control', 'private, no-store')
  listCurrentOrganizationMembers(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Query() query: CustomerOrganizationMembersQueryDto,
  ) {
    return this.organizations.listCurrentOrganizationMembers(principal, query);
  }
}
