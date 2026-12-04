const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { ContentSchemaValidator } = require('../dist/modules/content/content-schema.validator.js');

const validator = new ContentSchemaValidator();

const schema = {
  fields: [
    {
      key: 'title',
      label: 'Title',
      kind: 'short_text',
      required: true,
      minLength: 3,
      maxLength: 120,
    },
    {
      key: 'body',
      label: 'Body',
      kind: 'rich_text',
      required: false,
      maxLength: 5000,
    },
    {
      key: 'status',
      label: 'Status',
      kind: 'single_select',
      required: true,
      allowedValues: ['draft', 'ready'],
    },
    {
      key: 'is_featured',
      label: 'Featured',
      kind: 'boolean',
      required: false,
      defaultValue: false,
    },
    {
      key: 'sort_order',
      label: 'Sort order',
      kind: 'integer',
      required: false,
      min: 0,
      max: 100,
    },
  ],
};

describe('ContentSchemaValidator', () => {
  it('validates typed field schemas and applies safe default values', () => {
    const content = validator.validateContent(schema, {
      title: 'A useful title',
      status: 'ready',
      sort_order: 2,
    });

    assert.deepEqual(content, {
      title: 'A useful title',
      status: 'ready',
      is_featured: false,
      sort_order: 2,
    });
  });

  it('rejects malformed, duplicate, and unsupported field definitions', () => {
    assert.throws(
      () => validator.validateFieldSchema({ fields: [{ ...schema.fields[0], key: 'Title' }] }),
      /invalid or duplicate key/i,
    );
    assert.throws(
      () =>
        validator.validateFieldSchema({
          fields: [schema.fields[0], { ...schema.fields[0] }],
        }),
      /invalid or duplicate key/i,
    );
    assert.throws(
      () =>
        validator.validateFieldSchema({
          fields: [{ key: 'hero', label: 'Hero', kind: 'media_reference', required: false }],
        }),
      /unsupported field kind/i,
    );
    assert.throws(
      () => validator.validateFieldSchema({ fields: schema.fields, unexpected: true }),
      /unsupported properties/i,
    );
  });

  it('rejects missing required values, unknown fields, and invalid field types', () => {
    assert.throws(() => validator.validateContent(schema, { status: 'ready' }), /title.*required/i);
    assert.throws(
      () => validator.validateContent(schema, { title: '   ', status: 'ready' }),
      /title.*required/i,
    );
    assert.throws(
      () =>
        validator.validateContent(schema, {
          title: 'Valid title',
          status: 'ready',
          hidden_field: true,
        }),
      /not defined by this content type/i,
    );
    assert.throws(
      () =>
        validator.validateContent(schema, {
          title: 42,
          status: 'ready',
        }),
      /must be text/i,
    );
    assert.throws(
      () =>
        validator.validateContent(schema, {
          title: 'Valid title',
          status: 'unknown',
        }),
      /allowed values/i,
    );
  });

  it('rejects HTML in text-only rich text fields and non-canonical dates', () => {
    const richTextSchema = {
      fields: [
        {
          key: 'body',
          label: 'Body',
          kind: 'rich_text',
          required: true,
        },
      ],
    };
    assert.throws(
      () => validator.validateContent(richTextSchema, { body: '<script>alert(1)</script>' }),
      /HTML is not enabled/i,
    );

    const dateSchema = {
      fields: [
        {
          key: 'event_date',
          label: 'Event date',
          kind: 'date',
          required: true,
        },
      ],
    };
    assert.throws(
      () => validator.validateContent(dateSchema, { event_date: '2026-13-40' }),
      /valid ISO date/i,
    );

    const datetimeSchema = {
      fields: [
        {
          key: 'starts_at',
          label: 'Starts at',
          kind: 'datetime',
          required: true,
        },
      ],
    };
    assert.throws(
      () =>
        validator.validateContent(datetimeSchema, {
          starts_at: '2026-13-40T99:99:99.000Z',
        }),
      /canonical UTC ISO datetime/i,
    );
  });

  it('rejects oversized JSON content and invalid multi-select duplicates', () => {
    const largeFields = Array.from({ length: 6 }, (_, index) => ({
      key: 'body_' + (index + 1),
      label: 'Body ' + (index + 1),
      kind: 'long_text',
      required: true,
      maxLength: 50000,
    }));
    const largeContent = Object.fromEntries(
      largeFields.map((field) => [field.key, 'x'.repeat(50000)]),
    );
    assert.throws(
      () => validator.validateContent({ fields: largeFields }, largeContent),
      /maximum allowed size/i,
    );

    const multiSchema = {
      fields: [
        {
          key: 'tags',
          label: 'Tags',
          kind: 'multi_select',
          required: true,
          allowedValues: ['one', 'two'],
        },
      ],
    };
    assert.throws(
      () => validator.validateContent(multiSchema, { tags: ['one', 'one'] }),
      /unique allowed values/i,
    );
    assert.throws(
      () => validator.validateContent(multiSchema, { tags: [] }),
      /tags.*required/i,
    );
  });
});
