import {
  Body,
  Controller,
  Get,
  Header,
  ParseIntPipe,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentCustomerPrincipal,
  CustomerSessionGuard,
} from '../identity/customer-session.guard';
import type { CustomerAuthorizationPrincipal } from '../identity/authorization-policy.service';
import {
  ContentEntryTransitionDto,
  CreateContentEntryDto,
  CreateContentTypeDto,
  CustomerContentEntryQueryDto,
  CustomerContentRevisionQueryDto,
  SaveContentEntryDto,
  UpdateContentTypeSchemaDto,
} from './customer-content.dto';
import { ContentAuthoringService } from './content-authoring.service';

@Controller('organizations/current')
@UseGuards(CustomerSessionGuard)
export class CustomerContentController {
  constructor(private readonly content: ContentAuthoringService) {}

  @Get('content-types')
  @Header('Cache-Control', 'private, no-store')
  listContentTypes(@CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal) {
    return this.content.listContentTypes(principal);
  }

  @Post('content-types')
  @Header('Cache-Control', 'private, no-store')
  createContentType(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Body() body: CreateContentTypeDto,
  ) {
    return this.content.createContentType(principal, body);
  }

  @Patch('content-types/:contentTypeId/schema')
  @Header('Cache-Control', 'private, no-store')
  updateContentTypeSchema(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('contentTypeId', ParseUUIDPipe) contentTypeId: string,
    @Body() body: UpdateContentTypeSchemaDto,
  ) {
    return this.content.updateContentTypeSchema(
      principal,
      contentTypeId,
      body.expectedSchemaVersion,
      body.fieldSchema,
    );
  }

  @Post('content-types/:contentTypeId/archive')
  @Header('Cache-Control', 'private, no-store')
  archiveContentType(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('contentTypeId', ParseUUIDPipe) contentTypeId: string,
  ) {
    return this.content.archiveContentType(principal, contentTypeId);
  }

  @Get('content-entries')
  @Header('Cache-Control', 'private, no-store')
  listEntries(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Query() query: CustomerContentEntryQueryDto,
  ) {
    return this.content.listEntries(principal, query);
  }

  @Post('content-entries')
  @Header('Cache-Control', 'private, no-store')
  createEntry(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Body() body: CreateContentEntryDto,
  ) {
    return this.content.createEntry(principal, body);
  }

  @Get('content-entries/:entryId')
  @Header('Cache-Control', 'private, no-store')
  getEntry(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
  ) {
    return this.content.getEntry(principal, entryId);
  }

  @Get('content-entries/:entryId/revisions')
  @Header('Cache-Control', 'private, no-store')
  listEntryRevisions(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Query() query: CustomerContentRevisionQueryDto,
  ) {
    return this.content.listEntryRevisions(principal, entryId, query);
  }

  @Get('content-entries/:entryId/revisions/:revisionNumber')
  @Header('Cache-Control', 'private, no-store')
  getEntryRevision(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Param('revisionNumber', ParseIntPipe) revisionNumber: number,
  ) {
    return this.content.getEntryRevision(principal, entryId, revisionNumber);
  }

  @Put('content-entries/:entryId')
  @Header('Cache-Control', 'private, no-store')
  saveEntry(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: SaveContentEntryDto,
  ) {
    return this.content.saveEntry(
      principal,
      entryId,
      body.expectedRevisionNumber,
      body.content,
    );
  }

  @Post('content-entries/:entryId/submit-review')
  @Header('Cache-Control', 'private, no-store')
  submitForReview(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ContentEntryTransitionDto,
  ) {
    return this.content.submitForReview(principal, entryId, body.expectedRevisionNumber);
  }

  @Post('content-entries/:entryId/request-changes')
  @Header('Cache-Control', 'private, no-store')
  requestChanges(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ContentEntryTransitionDto,
  ) {
    return this.content.requestChanges(principal, entryId, body.expectedRevisionNumber);
  }

  @Post('content-entries/:entryId/publish')
  @Header('Cache-Control', 'private, no-store')
  publishEntry(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ContentEntryTransitionDto,
  ) {
    return this.content.publishEntry(principal, entryId, body.expectedRevisionNumber);
  }

  @Post('content-entries/:entryId/unpublish')
  @Header('Cache-Control', 'private, no-store')
  unpublishEntry(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ContentEntryTransitionDto,
  ) {
    return this.content.unpublishEntry(principal, entryId, body.expectedRevisionNumber);
  }

  @Post('content-entries/:entryId/archive')
  @Header('Cache-Control', 'private, no-store')
  archiveEntry(
    @CurrentCustomerPrincipal() principal: CustomerAuthorizationPrincipal,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ContentEntryTransitionDto,
  ) {
    return this.content.archiveEntry(principal, entryId, body.expectedRevisionNumber);
  }
}
