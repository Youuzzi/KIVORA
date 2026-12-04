const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
require('reflect-metadata');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const {
  PATH_METADATA,
  GUARDS_METADATA,
} = require('@nestjs/common/constants');
const {
  CustomerContentController,
} = require('../dist/modules/content/customer-content.controller.js');
const {
  ContentEntryTransitionDto,
  CreateContentEntryDto,
  CreateContentTypeDto,
  CustomerContentEntryQueryDto,
  CustomerContentRevisionQueryDto,
  SaveContentEntryDto,
  UpdateContentTypeSchemaDto,
} = require('../dist/modules/content/customer-content.dto.js');
const {
  CustomerSessionGuard,
} = require('../dist/modules/identity/customer-session.guard.js');

async function validationErrors(type, value) {
  const instance = plainToInstance(type, value);
  return validate(instance, { whitelist: true, forbidNonWhitelisted: true });
}

describe('Customer content HTTP contract', () => {
  it('mounts single revision snapshots as a guarded private no-store route', () => {
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, CustomerContentController.prototype.getEntryRevision),
      'content-entries/:entryId/revisions/:revisionNumber',
    );
    assert.ok(
      Reflect.getMetadata(GUARDS_METADATA, CustomerContentController).includes(CustomerSessionGuard),
    );
  });

  it('mounts revision history as a guarded private no-store route', () => {
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, CustomerContentController.prototype.listEntryRevisions),
      'content-entries/:entryId/revisions',
    );
    assert.ok(
      Reflect.getMetadata(GUARDS_METADATA, CustomerContentController).includes(CustomerSessionGuard),
    );
  });

  it('mounts the controller under the current customer organization route', () => {
    assert.equal(Reflect.getMetadata(PATH_METADATA, CustomerContentController), 'organizations/current');
    assert.ok(
      Reflect.getMetadata(GUARDS_METADATA, CustomerContentController).includes(CustomerSessionGuard),
    );
  });

  it('transforms and validates content pagination and status filters', async () => {
    const query = plainToInstance(CustomerContentEntryQueryDto, {
      page: '3',
      pageSize: '25',
      status: 'IN_REVIEW',
    });
    const errors = await validate(query, { whitelist: true, forbidNonWhitelisted: true });

    assert.deepEqual(errors, []);
    assert.equal(query.page, 3);
    assert.equal(query.pageSize, 25);
    assert.equal(query.status, 'IN_REVIEW');
  });

  it('rejects invalid status, oversized page size, and unknown query parameters', async () => {
    const errors = await validationErrors(CustomerContentEntryQueryDto, {
      status: 'PUBLISHED_NOW',
      pageSize: '51',
      organizationId: 'another-tenant',
    });

    assert.ok(errors.some((error) => error.property === 'status'));
    assert.ok(errors.some((error) => error.property === 'pageSize'));
    assert.ok(errors.some((error) => error.property === 'organizationId'));
  });

  it('requires a schema and rejects unrecognized content type properties', async () => {
    const missingSchema = await validationErrors(CreateContentTypeDto, {
      key: 'articles',
      displayName: 'Articles',
    });
    assert.ok(missingSchema.some((error) => error.property === 'fieldSchema'));

    const unknownProperty = await validationErrors(CreateContentTypeDto, {
      key: 'articles',
      displayName: 'Articles',
      fieldSchema: { fields: [] },
      organizationId: 'caller-selected-tenant',
    });
    assert.ok(unknownProperty.some((error) => error.property === 'organizationId'));
  });

  it('validates revision history pagination and rejects caller-selected tenant IDs', async () => {
    const query = plainToInstance(CustomerContentRevisionQueryDto, {
      page: '2',
      pageSize: '10',
    });
    const errors = await validate(query, { whitelist: true, forbidNonWhitelisted: true });
    assert.deepEqual(errors, []);
    assert.equal(query.page, 2);
    assert.equal(query.pageSize, 10);

    const invalid = await validationErrors(CustomerContentRevisionQueryDto, {
      page: '0',
      pageSize: '51',
      organizationId: 'another-tenant',
    });
    assert.ok(invalid.some((error) => error.property === 'page'));
    assert.ok(invalid.some((error) => error.property === 'pageSize'));
    assert.ok(invalid.some((error) => error.property === 'organizationId'));
  });

  it('requires expected schema and entry revision versions', async () => {
    const schemaVersionErrors = await validationErrors(UpdateContentTypeSchemaDto, {
      expectedSchemaVersion: '0',
      fieldSchema: { fields: [] },
    });
    assert.ok(schemaVersionErrors.some((error) => error.property === 'expectedSchemaVersion'));

    const saveErrors = await validationErrors(SaveContentEntryDto, {
      expectedRevisionNumber: 'not-a-number',
      content: { title: 'A title' },
    });
    assert.ok(saveErrors.some((error) => error.property === 'expectedRevisionNumber'));

    const transitionErrors = await validationErrors(ContentEntryTransitionDto, {});
    assert.ok(transitionErrors.some((error) => error.property === 'expectedRevisionNumber'));
  });

  it('validates entry type identity and rejects caller-supplied tenant identifiers', async () => {
    const errors = await validationErrors(CreateContentEntryDto, {
      contentTypeId: 'not-a-uuid',
      slug: 'sample-entry',
      content: { title: 'A title' },
      organizationId: 'another-tenant',
    });

    assert.ok(errors.some((error) => error.property === 'contentTypeId'));
    assert.ok(errors.some((error) => error.property === 'organizationId'));
  });
});
