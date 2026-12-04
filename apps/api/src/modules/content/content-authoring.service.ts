import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ContentEntryStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { SecurityAuditService } from '../audit/security-audit.service';
import {
  AuthorizationPolicyService,
  type CustomerAuthorizationPrincipal,
  type CustomerPermission,
} from '../identity/authorization-policy.service';
import { CustomerSessionContextService } from '../identity/customer-session-context.service';
import { ContentSchemaValidator } from './content-schema.validator';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTENT_KEY_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const CONTENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface CreateContentTypeInput {
  key: string;
  displayName: string;
  description?: string | null;
  fieldSchema: unknown;
}

export interface CreateContentEntryInput {
  contentTypeId: string;
  slug: string;
  content: unknown;
}

export interface ContentEntryListQuery {
  contentTypeId?: string;
  status?: ContentEntryStatus;
  page?: number;
  pageSize?: number;
}

export interface ContentRevisionListQuery {
  page?: number;
  pageSize?: number;
}

interface LockedEntry {
  id: string;
}

interface LockedContentType {
  id: string;
}

interface ContentEntryForMutation {
  id: string;
  organizationId: string;
  contentTypeId: string;
  slug: string;
  status: ContentEntryStatus;
  currentRevisionNumber: number;
  lockVersion: number;
  publishedRevisionId: string | null;
  createdByMembership: { userId: string };
  contentType: {
    id: string;
    key: string;
    schemaVersion: number;
    fieldSchema: Prisma.JsonValue;
    status: 'ACTIVE' | 'ARCHIVED';
  };
}

@Injectable()
export class ContentAuthoringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationPolicy: AuthorizationPolicyService,
    private readonly sessionContext: CustomerSessionContextService,
    private readonly audit: SecurityAuditService,
    private readonly schemaValidator: ContentSchemaValidator,
  ) {}

  async createContentType(
    principal: CustomerAuthorizationPrincipal,
    input: CreateContentTypeInput,
  ) {
    this.authorize(principal, 'content_model.create');
    const key = this.validateContentTypeKey(input.key);
    const displayName = this.validateDisplayName(input.displayName);
    const description = this.validateDescription(input.description);
    const fieldSchema = this.schemaValidator.validateFieldSchema(input.fieldSchema);

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const contentType = await transaction.contentType.create({
        data: {
          organizationId: principal.organizationId,
          key,
          displayName,
          description,
          fieldSchema: fieldSchema as unknown as Prisma.InputJsonObject,
          createdByMembershipId: principal.membershipId,
          updatedByMembershipId: principal.membershipId,
        },
      });

      await this.recordAudit(transaction, principal, {
        eventType: 'CUSTOMER.CONTENT_TYPE_CREATED',
        targetType: 'CONTENT_TYPE',
        targetId: contentType.id,
        reasonCode: 'CONTENT_TYPE_CREATED',
        metadata: { changedFieldNames: 'key,displayName,fieldSchema' },
      });

      return contentType;
    });
  }

  async listContentTypes(principal: CustomerAuthorizationPrincipal) {
    this.authorize(principal, 'content_model.read');

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      return transaction.contentType.findMany({
        where: { organizationId: principal.organizationId },
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      });
    });
  }

  async updateContentTypeSchema(
    principal: CustomerAuthorizationPrincipal,
    contentTypeId: string,
    expectedSchemaVersion: number,
    fieldSchemaInput: unknown,
  ) {
    this.authorize(principal, 'content_model.update');
    this.assertUuid(contentTypeId, 'Content type');

    if (!Number.isSafeInteger(expectedSchemaVersion) || expectedSchemaVersion < 1) {
      throw new BadRequestException({
        code: 'CONTENT_SCHEMA_VERSION_INVALID',
        message: 'A valid expected schema version is required.',
      });
    }
    const fieldSchema = this.schemaValidator.validateFieldSchema(fieldSchemaInput);

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const lockedTypes = await transaction.$queryRaw<LockedContentType[]>`
        SELECT "id"
          FROM "content_types"
         WHERE "organization_id" = ${principal.organizationId}::uuid
           AND "id" = ${contentTypeId}::uuid
         FOR UPDATE
      `;
      if (!lockedTypes[0]) {
        throw new NotFoundException('Content type not found.');
      }
      const contentType = await transaction.contentType.findFirst({
        where: { id: contentTypeId, organizationId: principal.organizationId },
      });
      if (!contentType) {
        throw new NotFoundException('Content type not found.');
      }
      if (contentType.status !== 'ACTIVE') {
        throw new ConflictException({
          code: 'CONTENT_TYPE_ARCHIVED',
          message: 'Archived content types cannot be changed.',
        });
      }
      if (contentType.schemaVersion !== expectedSchemaVersion) {
        throw new ConflictException({
          code: 'CONTENT_SCHEMA_VERSION_CONFLICT',
          message: 'The content type schema changed. Reload it before updating.',
        });
      }

      const entryCount = await transaction.contentEntry.count({
        where: { organizationId: principal.organizationId, contentTypeId },
      });
      if (entryCount > 0) {
        throw new ConflictException({
          code: 'CONTENT_SCHEMA_MIGRATION_REQUIRED',
          message: 'Content schema changes require an explicit migration plan once entries exist.',
        });
      }

      if (JSON.stringify(contentType.fieldSchema) === JSON.stringify(fieldSchema)) {
        throw new ConflictException({
          code: 'CONTENT_SCHEMA_UNCHANGED',
          message: 'The submitted content schema has no changes.',
        });
      }

      const updated = await transaction.contentType.update({
        where: { id: contentType.id },
        data: {
          fieldSchema: fieldSchema as unknown as Prisma.InputJsonObject,
          schemaVersion: contentType.schemaVersion + 1,
          updatedByMembershipId: principal.membershipId,
        },
      });

      await this.recordAudit(transaction, principal, {
        eventType: 'CUSTOMER.CONTENT_TYPE_SCHEMA_UPDATED',
        targetType: 'CONTENT_TYPE',
        targetId: contentType.id,
        reasonCode: 'CONTENT_TYPE_SCHEMA_UPDATED',
        metadata: { changedFieldNames: 'fieldSchema,schemaVersion' },
      });

      return updated;
    });
  }

  async archiveContentType(principal: CustomerAuthorizationPrincipal, contentTypeId: string) {
    this.authorize(principal, 'content_model.archive');
    this.assertUuid(contentTypeId, 'Content type');

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const lockedTypes = await transaction.$queryRaw<LockedContentType[]>`
        SELECT "id"
          FROM "content_types"
         WHERE "organization_id" = ${principal.organizationId}::uuid
           AND "id" = ${contentTypeId}::uuid
         FOR UPDATE
      `;
      if (!lockedTypes[0]) {
        throw new NotFoundException('Content type not found.');
      }
      const contentType = await transaction.contentType.findFirst({
        where: { id: contentTypeId, organizationId: principal.organizationId },
      });
      if (!contentType) {
        throw new NotFoundException('Content type not found.');
      }
      if (contentType.status === 'ARCHIVED') {
        throw new ConflictException({
          code: 'CONTENT_TYPE_ALREADY_ARCHIVED',
          message: 'Content type is already archived.',
        });
      }

      const activeEntries = await transaction.contentEntry.count({
        where: {
          organizationId: principal.organizationId,
          contentTypeId,
          OR: [{ status: { not: 'ARCHIVED' } }, { publishedRevisionId: { not: null } }],
        },
      });
      if (activeEntries > 0) {
        throw new ConflictException({
          code: 'CONTENT_TYPE_HAS_ACTIVE_ENTRIES',
          message: 'Archive all entries and withdraw published content before archiving this type.',
        });
      }

      const archived = await transaction.contentType.update({
        where: { id: contentType.id },
        data: {
          status: 'ARCHIVED',
          updatedByMembershipId: principal.membershipId,
        },
      });

      await this.recordAudit(transaction, principal, {
        eventType: 'CUSTOMER.CONTENT_TYPE_ARCHIVED',
        targetType: 'CONTENT_TYPE',
        targetId: contentType.id,
        reasonCode: 'CONTENT_TYPE_ARCHIVED',
        metadata: { changedFieldNames: 'status' },
      });

      return archived;
    });
  }

  async createEntry(principal: CustomerAuthorizationPrincipal, input: CreateContentEntryInput) {
    this.authorize(principal, 'content.create');
    this.assertUuid(input.contentTypeId, 'Content type');
    const slug = this.validateSlug(input.slug);

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const lockedTypes = await transaction.$queryRaw<LockedContentType[]>`
        SELECT "id"
          FROM "content_types"
         WHERE "organization_id" = ${principal.organizationId}::uuid
           AND "id" = ${input.contentTypeId}::uuid
         FOR UPDATE
      `;
      const contentType = lockedTypes[0]
        ? await transaction.contentType.findFirst({
            where: {
              id: input.contentTypeId,
              organizationId: principal.organizationId,
              status: 'ACTIVE',
            },
          })
        : null;
      if (!contentType) {
        throw new NotFoundException('Content type not found.');
      }

      const content = this.schemaValidator.validateContent(contentType.fieldSchema, input.content);
      const entry = await transaction.contentEntry.create({
        data: {
          organizationId: principal.organizationId,
          contentTypeId: contentType.id,
          slug,
          createdByMembershipId: principal.membershipId,
          updatedByMembershipId: principal.membershipId,
        },
      });

      const revision = await transaction.contentRevision.create({
        data: {
          organizationId: principal.organizationId,
          entryId: entry.id,
          revisionNumber: 1,
          schemaVersion: contentType.schemaVersion,
          content: content as Prisma.InputJsonObject,
          createdByMembershipId: principal.membershipId,
        },
      });

      await this.recordAudit(transaction, principal, {
        eventType: 'CUSTOMER.CONTENT_ENTRY_CREATED',
        targetType: 'CONTENT_ENTRY',
        targetId: entry.id,
        reasonCode: 'CONTENT_ENTRY_CREATED',
        metadata: { changedFieldNames: 'contentTypeId,slug' },
      });
      await this.recordAudit(transaction, principal, {
        eventType: 'CUSTOMER.CONTENT_REVISION_CREATED',
        targetType: 'CONTENT_REVISION',
        targetId: revision.id,
        reasonCode: 'CONTENT_REVISION_CREATED',
        metadata: {
          changedFieldNames: 'content',
        },
      });

      const persisted = await transaction.contentEntry.findFirstOrThrow({
        where: { id: entry.id, organizationId: principal.organizationId },
        include: {
          contentType: true,
          revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
        },
      });

      return persisted;
    });
  }

  async listEntries(principal: CustomerAuthorizationPrincipal, query: ContentEntryListQuery = {}) {
    this.authorize(principal, 'content.read', {
      resourceOwnerUserId: principal.role === 'AUTHOR' ? principal.userId : undefined,
    });

    const page = this.validatePage(query.page, 1);
    const pageSize = this.validatePageSize(query.pageSize, 20);
    if (query.contentTypeId) {
      this.assertUuid(query.contentTypeId, 'Content type');
    }

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const where: Prisma.ContentEntryWhereInput = {
        organizationId: principal.organizationId,
        ...(query.contentTypeId ? { contentTypeId: query.contentTypeId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(principal.role === 'AUTHOR'
          ? { createdByMembership: { is: { userId: principal.userId } } }
          : {}),
      };

      const items = await transaction.contentEntry.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          contentType: { select: { id: true, key: true, displayName: true } },
          createdByMembership: { select: { userId: true } },
          revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
        },
      });
      const total = await transaction.contentEntry.count({ where });

      return { items, page, pageSize, total };
    });
  }

  async listEntryRevisions(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    query: ContentRevisionListQuery = {},
  ) {
    this.assertUuid(entryId, 'Content entry');
    const page = this.validatePage(query.page, 1);
    const pageSize = this.validatePageSize(query.pageSize, 10);

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const entry = await transaction.contentEntry.findFirst({
        where: {
          id: entryId,
          organizationId: principal.organizationId,
          ...(principal.role === 'AUTHOR'
            ? { createdByMembership: { is: { userId: principal.userId } } }
            : {}),
        },
        include: {
          contentType: true,
          createdByMembership: { select: { userId: true } },
        },
      });
      if (!entry) {
        throw new NotFoundException('Content entry not found.');
      }

      this.authorize(principal, 'content.read', {
        resourceOwnerUserId: entry.createdByMembership.userId,
        resourceState: this.resourceState(entry),
      });

      const where = {
        organizationId: principal.organizationId,
        entryId: entry.id,
      };
      const items = await transaction.contentRevision.findMany({
        where,
        orderBy: [{ revisionNumber: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          revisionNumber: true,
          schemaVersion: true,
          createdAt: true,
        },
      });
      const total = await transaction.contentRevision.count({ where });

      return { items, page, pageSize, total };
    });
  }

  async getEntryRevision(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    revisionNumber: number,
  ) {
    this.assertUuid(entryId, 'Content entry');
    this.assertExpectedRevision(revisionNumber);

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const entry = await transaction.contentEntry.findFirst({
        where: {
          id: entryId,
          organizationId: principal.organizationId,
          ...(principal.role === 'AUTHOR'
            ? { createdByMembership: { is: { userId: principal.userId } } }
            : {}),
        },
        include: {
          contentType: true,
          createdByMembership: { select: { userId: true } },
        },
      });
      if (!entry) {
        throw new NotFoundException('Content entry not found.');
      }

      this.authorize(principal, 'content.read', {
        resourceOwnerUserId: entry.createdByMembership.userId,
        resourceState: this.resourceState(entry),
      });

      const revision = await transaction.contentRevision.findFirst({
        where: {
          organizationId: principal.organizationId,
          entryId: entry.id,
          revisionNumber,
        },
        select: {
          id: true,
          revisionNumber: true,
          schemaVersion: true,
          content: true,
          createdAt: true,
        },
      });
      if (!revision) {
        throw new NotFoundException('Content revision not found.');
      }

      return revision;
    });
  }

  async getEntry(principal: CustomerAuthorizationPrincipal, entryId: string) {
    this.assertUuid(entryId, 'Content entry');

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const entry = await transaction.contentEntry.findFirst({
        where: {
          id: entryId,
          organizationId: principal.organizationId,
          ...(principal.role === 'AUTHOR'
            ? { createdByMembership: { is: { userId: principal.userId } } }
            : {}),
        },
        include: {
          contentType: true,
          createdByMembership: { select: { userId: true } },
          revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
          publishedRevision: true,
        },
      });
      if (!entry) {
        throw new NotFoundException('Content entry not found.');
      }

      this.authorize(principal, 'content.read', {
        resourceOwnerUserId: entry.createdByMembership.userId,
        resourceState: this.resourceState(entry),
      });
      return entry;
    });
  }

  async saveEntry(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    expectedRevisionNumber: number,
    contentInput: unknown,
  ) {
    this.assertUuid(entryId, 'Content entry');
    this.assertExpectedRevision(expectedRevisionNumber);

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const entry = await this.lockEntry(transaction, principal, entryId);
      this.authorize(principal, 'content.update', {
        resourceOwnerUserId: entry.createdByMembership.userId,
        resourceState: this.resourceState(entry),
      });
      this.assertCurrentRevision(entry, expectedRevisionNumber);

      if (entry.contentType.status !== 'ACTIVE') {
        throw new ConflictException({
          code: 'CONTENT_TYPE_ARCHIVED',
          message: 'Entries under an archived content type cannot be edited.',
        });
      }
      if (entry.status === 'PUBLISHED' || entry.publishedRevisionId !== null) {
        throw new ConflictException({
          code: 'CONTENT_ENTRY_MUST_BE_UNPUBLISHED',
          message: 'Unpublish this entry before editing its content.',
        });
      }
      if (entry.status === 'IN_REVIEW' || entry.status === 'ARCHIVED') {
        throw new ConflictException({
          code: 'CONTENT_ENTRY_NOT_EDITABLE',
          message: 'This content entry cannot be edited in its current state.',
        });
      }

      const content = this.schemaValidator.validateContent(
        entry.contentType.fieldSchema,
        contentInput,
      );
      if (entry.status !== 'DRAFT') {
        await transaction.contentEntry.update({
          where: { id: entry.id },
          data: {
            status: 'DRAFT',
            updatedByMembershipId: principal.membershipId,
          },
        });
      }

      const revision = await transaction.contentRevision.create({
        data: {
          organizationId: principal.organizationId,
          entryId: entry.id,
          revisionNumber: entry.currentRevisionNumber + 1,
          schemaVersion: entry.contentType.schemaVersion,
          content: content as Prisma.InputJsonObject,
          createdByMembershipId: principal.membershipId,
        },
      });

      await this.recordAudit(transaction, principal, {
        eventType: 'CUSTOMER.CONTENT_ENTRY_SAVED',
        targetType: 'CONTENT_ENTRY',
        targetId: entry.id,
        reasonCode: 'CONTENT_ENTRY_SAVED',
        metadata: { changedFieldNames: 'content' },
      });
      await this.recordAudit(transaction, principal, {
        eventType: 'CUSTOMER.CONTENT_REVISION_CREATED',
        targetType: 'CONTENT_REVISION',
        targetId: revision.id,
        reasonCode: 'CONTENT_REVISION_CREATED',
        metadata: { changedFieldNames: Object.keys(content).sort().join(',') },
      });

      return transaction.contentEntry.findFirstOrThrow({
        where: { id: entry.id, organizationId: principal.organizationId },
        include: {
          contentType: true,
          revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
          publishedRevision: true,
        },
      });
    });
  }

  async submitForReview(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    expectedRevisionNumber: number,
  ) {
    return this.transitionEntry(
      principal,
      entryId,
      expectedRevisionNumber,
      'content.update',
      ['DRAFT', 'CHANGES_REQUESTED'],
      'IN_REVIEW',
      'CUSTOMER.CONTENT_ENTRY_SUBMITTED_FOR_REVIEW',
      'CONTENT_ENTRY_SUBMITTED_FOR_REVIEW',
    );
  }

  async requestChanges(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    expectedRevisionNumber: number,
  ) {
    return this.transitionEntry(
      principal,
      entryId,
      expectedRevisionNumber,
      'content.review',
      ['IN_REVIEW'],
      'CHANGES_REQUESTED',
      'CUSTOMER.CONTENT_ENTRY_CHANGES_REQUESTED',
      'CONTENT_ENTRY_CHANGES_REQUESTED',
    );
  }

  async publishEntry(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    expectedRevisionNumber: number,
  ) {
    this.assertUuid(entryId, 'Content entry');
    this.assertExpectedRevision(expectedRevisionNumber);
    this.authorize(principal, 'content.publish', {
      resourceOwnerUserId: undefined,
      resourceState: 'IN_REVIEW',
    });

    return this.prisma.$transaction(async (transaction) => {
      const context = await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const entry = await this.lockEntry(transaction, principal, entryId);
      this.assertCurrentRevision(entry, expectedRevisionNumber);
      if (entry.contentType.status !== 'ACTIVE') {
        throw new ConflictException({
          code: 'CONTENT_TYPE_ARCHIVED',
          message: 'Entries under an archived content type cannot be published.',
        });
      }
      if (entry.status !== 'IN_REVIEW') {
        throw new ConflictException({
          code: 'CONTENT_ENTRY_NOT_IN_REVIEW',
          message: 'Only an entry in review can be published.',
        });
      }

      const revision = await transaction.contentRevision.findFirst({
        where: {
          organizationId: principal.organizationId,
          entryId: entry.id,
          revisionNumber: expectedRevisionNumber,
        },
        select: { id: true },
      });
      if (!revision) {
        throw new ConflictException({
          code: 'CONTENT_REVISION_UNAVAILABLE',
          message: 'The revision selected for publication is unavailable.',
        });
      }

      const published = await transaction.contentEntry.update({
        where: { id: entry.id },
        data: {
          status: 'PUBLISHED',
          publishedRevisionId: revision.id,
          publishedAt: context.databaseNow,
          publishedByMembershipId: principal.membershipId,
          updatedByMembershipId: principal.membershipId,
        },
      });

      await this.recordAudit(transaction, principal, {
        eventType: 'CUSTOMER.CONTENT_ENTRY_PUBLISHED',
        targetType: 'CONTENT_ENTRY',
        targetId: entry.id,
        reasonCode: 'CONTENT_ENTRY_PUBLISHED',
        metadata: { changedFieldNames: 'status,publishedRevisionId' },
      });

      return published;
    });
  }

  async unpublishEntry(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    expectedRevisionNumber: number,
  ) {
    return this.transitionEntry(
      principal,
      entryId,
      expectedRevisionNumber,
      'content.unpublish',
      ['PUBLISHED'],
      'DRAFT',
      'CUSTOMER.CONTENT_ENTRY_UNPUBLISHED',
      'CONTENT_ENTRY_UNPUBLISHED',
      {
        publishedRevisionId: null,
        publishedAt: null,
        publishedByMembershipId: null,
      },
    );
  }

  async archiveEntry(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    expectedRevisionNumber: number,
  ) {
    return this.transitionEntry(
      principal,
      entryId,
      expectedRevisionNumber,
      'content.archive',
      ['DRAFT', 'CHANGES_REQUESTED'],
      'ARCHIVED',
      'CUSTOMER.CONTENT_ENTRY_ARCHIVED',
      'CONTENT_ENTRY_ARCHIVED',
      { archivedAt: new Date() },
    );
  }

  private async transitionEntry(
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
    expectedRevisionNumber: number,
    permission: CustomerPermission,
    allowedStates: ContentEntryStatus[],
    nextState: ContentEntryStatus,
    eventType: string,
    reasonCode: string,
    extraData: Prisma.ContentEntryUncheckedUpdateInput = {},
  ) {
    this.assertUuid(entryId, 'Content entry');
    this.assertExpectedRevision(expectedRevisionNumber);

    return this.prisma.$transaction(async (transaction) => {
      await this.sessionContext.lockActiveCustomerSession(transaction, principal);
      const entry = await this.lockEntry(transaction, principal, entryId);
      this.authorize(principal, permission, {
        resourceOwnerUserId: entry.createdByMembership.userId,
        resourceState: this.resourceState(entry),
      });
      this.assertCurrentRevision(entry, expectedRevisionNumber);

      if (nextState === 'IN_REVIEW' && entry.contentType.status !== 'ACTIVE') {
        throw new ConflictException({
          code: 'CONTENT_TYPE_ARCHIVED',
          message: 'Entries under an archived content type cannot be submitted for review.',
        });
      }
      if (nextState === 'ARCHIVED' && entry.publishedRevisionId !== null) {
        throw new ConflictException({
          code: 'CONTENT_ENTRY_MUST_BE_UNPUBLISHED',
          message: 'Published content must be withdrawn before it can be archived.',
        });
      }
      if (!allowedStates.includes(entry.status)) {
        throw new ConflictException({
          code: 'CONTENT_ENTRY_INVALID_TRANSITION',
          message: 'The requested content entry transition is not allowed.',
        });
      }

      const updated = await transaction.contentEntry.update({
        where: { id: entry.id },
        data: {
          status: nextState,
          updatedByMembershipId: principal.membershipId,
          ...extraData,
        },
      });

      await this.recordAudit(transaction, principal, {
        eventType,
        targetType: 'CONTENT_ENTRY',
        targetId: entry.id,
        reasonCode,
        metadata: { changedFieldNames: 'status' },
      });

      return updated;
    });
  }

  private async lockEntry(
    transaction: Prisma.TransactionClient,
    principal: CustomerAuthorizationPrincipal,
    entryId: string,
  ): Promise<ContentEntryForMutation> {
    const rows = await transaction.$queryRawUnsafe<LockedEntry[]>(
      'SELECT "id"::text AS "id" FROM "content_entries" ' +
        'WHERE "organization_id" = $1::uuid AND "id" = $2::uuid FOR UPDATE',
      principal.organizationId,
      entryId,
    );
    if (!rows[0]) {
      throw new NotFoundException('Content entry not found.');
    }

    const entry = await transaction.contentEntry.findFirst({
      where: {
        id: entryId,
        organizationId: principal.organizationId,
        ...(principal.role === 'AUTHOR'
          ? { createdByMembership: { is: { userId: principal.userId } } }
          : {}),
      },
      include: {
        createdByMembership: { select: { userId: true } },
        contentType: {
          select: {
            id: true,
            key: true,
            schemaVersion: true,
            fieldSchema: true,
            status: true,
          },
        },
      },
    });

    if (!entry) {
      throw new NotFoundException('Content entry not found.');
    }
    return entry;
  }

  private authorize(
    principal: CustomerAuthorizationPrincipal,
    permission: CustomerPermission,
    options: {
      resourceOwnerUserId?: string;
      resourceState?:
        'DRAFT' | 'UNPUBLISHED' | 'PUBLISHED' | 'IN_REVIEW' | 'CHANGES_REQUESTED' | 'ARCHIVED';
    } = {},
  ): void {
    this.authorizationPolicy.authorizeCustomer(principal, permission, {
      organizationId: principal.organizationId,
      resourceOrganizationId: principal.organizationId,
      ...options,
    });
  }

  private async recordAudit(
    transaction: Prisma.TransactionClient,
    principal: CustomerAuthorizationPrincipal,
    input: {
      eventType: string;
      targetType: string;
      targetId: string;
      reasonCode: string;
      metadata?: Record<string, string | number | boolean | null>;
    },
  ): Promise<void> {
    await this.audit.record(transaction, {
      actorDomain: 'CUSTOMER',
      actorUserId: principal.userId,
      organizationId: principal.organizationId,
      sessionId: principal.sessionId,
      eventType: input.eventType,
      targetType: input.targetType,
      targetId: input.targetId,
      outcome: 'SUCCEEDED',
      reasonCode: input.reasonCode,
      metadata: input.metadata,
    });
  }

  private assertCurrentRevision(entry: ContentEntryForMutation, expected: number): void {
    if (entry.currentRevisionNumber !== expected) {
      throw new ConflictException({
        code: 'CONTENT_REVISION_CONFLICT',
        message: 'The content entry changed. Reload the latest revision before saving.',
      });
    }
  }

  private assertExpectedRevision(value: number): void {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new ConflictException({
        code: 'CONTENT_REVISION_CONFLICT',
        message: 'A valid expected revision number is required.',
      });
    }
  }

  private assertUuid(value: string, label: string): void {
    if (!UUID_PATTERN.test(value)) {
      throw new NotFoundException(label + ' not found.');
    }
  }

  private validateContentTypeKey(value: string): string {
    const key = value?.trim();
    if (!key || key.length > 63 || !CONTENT_KEY_PATTERN.test(key)) {
      throw new BadRequestException({
        code: 'CONTENT_TYPE_KEY_INVALID',
        message: 'Content type keys must be lowercase kebab-case identifiers.',
      });
    }
    return key;
  }

  private validateDisplayName(value: string): string {
    const displayName = value?.trim();
    if (!displayName || displayName.length > 120) {
      throw new BadRequestException({
        code: 'CONTENT_TYPE_NAME_INVALID',
        message: 'Content type names must contain 1 to 120 characters.',
      });
    }
    return displayName;
  }

  private validateDescription(value: string | null | undefined): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    const description = value.trim();
    if (description.length > 500) {
      throw new BadRequestException({
        code: 'CONTENT_TYPE_DESCRIPTION_INVALID',
        message: 'Content type descriptions cannot exceed 500 characters.',
      });
    }
    return description || null;
  }

  private validateSlug(value: string): string {
    const slug = value?.trim();
    if (!slug || slug.length > 128 || !CONTENT_SLUG_PATTERN.test(slug)) {
      throw new BadRequestException({
        code: 'CONTENT_ENTRY_SLUG_INVALID',
        message: 'Content entry slugs must be lowercase kebab-case identifiers.',
      });
    }
    return slug;
  }

  private validatePage(value: number | undefined, fallback: number): number {
    const page = value ?? fallback;
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) {
      throw new BadRequestException({
        code: 'CONTENT_PAGINATION_INVALID',
        message: 'Page must be an integer between 1 and 10000.',
      });
    }
    return page;
  }

  private validatePageSize(value: number | undefined, fallback: number): number {
    const pageSize = value ?? fallback;
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) {
      throw new ConflictException({
        code: 'CONTENT_PAGINATION_INVALID',
        message: 'Page size must be an integer between 1 and 50.',
      });
    }
    return pageSize;
  }

  private resourceState(entry: {
    status: ContentEntryStatus;
    publishedRevisionId: string | null;
  }): 'DRAFT' | 'UNPUBLISHED' | 'PUBLISHED' | 'IN_REVIEW' | 'CHANGES_REQUESTED' | 'ARCHIVED' {
    if (entry.status === 'ARCHIVED') {
      return 'ARCHIVED';
    }
    if (entry.publishedRevisionId) {
      return 'PUBLISHED';
    }
    if (entry.status === 'IN_REVIEW' || entry.status === 'CHANGES_REQUESTED') {
      return entry.status;
    }
    return 'DRAFT';
  }
}
