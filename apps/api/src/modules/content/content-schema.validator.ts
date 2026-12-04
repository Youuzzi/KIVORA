import { BadRequestException, Injectable } from '@nestjs/common';

const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;
const MAX_FIELDS = 50;
const MAX_CONTENT_BYTES = 256 * 1024;
const MAX_SELECT_VALUES = 100;

const FIELD_KINDS = [
  'short_text',
  'long_text',
  'rich_text',
  'integer',
  'decimal',
  'boolean',
  'date',
  'datetime',
  'single_select',
  'multi_select',
] as const;

type ContentFieldKind = (typeof FIELD_KINDS)[number];

interface ContentFieldDefinition {
  key: string;
  label: string;
  kind: ContentFieldKind;
  required: boolean;
  helpText?: string;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  allowedValues?: string[];
  defaultValue?: unknown;
}

interface ContentFieldSchema {
  fields: ContentFieldDefinition[];
}

function invalidSchema(message: string): never {
  throw new BadRequestException({ code: 'CONTENT_SCHEMA_INVALID', message });
}

function invalidContent(message: string): never {
  throw new BadRequestException({ code: 'CONTENT_VALIDATION_FAILED', message });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertExactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  description: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    invalidSchema(description + ' contains unsupported properties.');
  }
}

function isIntegerInRange(value: unknown, minimum: number, maximum: number): value is number {
  return (
    Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= maximum
  );
}

function isCanonicalDate(value: string): boolean {
  try {
    return new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value;
  } catch {
    return false;
  }
}

function isCanonicalDateTime(value: string): boolean {
  try {
    return value.endsWith('Z') && new Date(value).toISOString() === value;
  } catch {
    return false;
  }
}

function validateFieldValue(field: ContentFieldDefinition, value: unknown): void {
  switch (field.kind) {
    case 'short_text':
    case 'long_text':
    case 'rich_text': {
      if (typeof value !== 'string') {
        invalidContent('Field "' + field.key + '" must be text.');
      }
      if (
        (field.minLength !== undefined && value.length < field.minLength) ||
        (field.maxLength !== undefined && value.length > field.maxLength)
      ) {
        invalidContent('Field "' + field.key + '" is outside its allowed text length.');
      }
      if (field.kind === 'rich_text' && /<\/?[a-z][^>]*>/i.test(value)) {
        invalidContent('Field "' + field.key + '" accepts text only; HTML is not enabled.');
      }
      return;
    }
    case 'integer':
      if (
        typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        (field.min !== undefined && value < field.min) ||
        (field.max !== undefined && value > field.max)
      ) {
        invalidContent(
          'Field "' + field.key + '" must be an integer within its configured bounds.',
        );
      }
      return;
    case 'decimal':
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (field.min !== undefined && value < field.min) ||
        (field.max !== undefined && value > field.max)
      ) {
        invalidContent(
          'Field "' + field.key + '" must be a finite number within its configured bounds.',
        );
      }
      return;
    case 'boolean':
      if (typeof value !== 'boolean') {
        invalidContent('Field "' + field.key + '" must be a boolean.');
      }
      return;
    case 'date':
      if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !isCanonicalDate(value)
      ) {
        invalidContent('Field "' + field.key + '" must be a valid ISO date.');
      }
      return;
    case 'datetime':
      if (typeof value !== 'string' || !isCanonicalDateTime(value)) {
        invalidContent('Field "' + field.key + '" must be a canonical UTC ISO datetime.');
      }
      return;
    case 'single_select':
      if (typeof value !== 'string' || !field.allowedValues?.includes(value)) {
        invalidContent('Field "' + field.key + '" must match one of its allowed values.');
      }
      return;
    case 'multi_select':
      if (
        !Array.isArray(value) ||
        value.length > MAX_SELECT_VALUES ||
        value.some((item) => typeof item !== 'string' || !field.allowedValues?.includes(item)) ||
        new Set(value).size !== value.length
      ) {
        invalidContent('Field "' + field.key + '" must contain unique allowed values.');
      }
      return;
  }
}

@Injectable()
export class ContentSchemaValidator {
  validateFieldSchema(input: unknown): ContentFieldSchema {
    if (!isPlainObject(input)) {
      invalidSchema('A content field schema must be an object.');
    }

    assertExactKeys(input, ['fields'], 'Content field schema');
    if (
      !Array.isArray(input.fields) ||
      input.fields.length < 1 ||
      input.fields.length > MAX_FIELDS
    ) {
      invalidSchema('A content type must define between 1 and ' + MAX_FIELDS + ' fields.');
    }

    const seenKeys = new Set<string>();
    const fields = input.fields.map((candidate, index) => {
      if (!isPlainObject(candidate)) {
        invalidSchema('Field ' + (index + 1) + ' must be an object.');
      }

      assertExactKeys(
        candidate,
        [
          'key',
          'label',
          'kind',
          'required',
          'helpText',
          'minLength',
          'maxLength',
          'min',
          'max',
          'allowedValues',
          'defaultValue',
        ],
        'Field ' + (index + 1),
      );

      if (
        typeof candidate.key !== 'string' ||
        !FIELD_KEY_PATTERN.test(candidate.key) ||
        seenKeys.has(candidate.key)
      ) {
        invalidSchema('Field ' + (index + 1) + ' has an invalid or duplicate key.');
      }
      seenKeys.add(candidate.key);

      if (
        typeof candidate.label !== 'string' ||
        candidate.label.trim().length < 1 ||
        candidate.label.length > 120
      ) {
        invalidSchema('Field "' + candidate.key + '" requires a label of at most 120 characters.');
      }

      if (
        typeof candidate.kind !== 'string' ||
        !FIELD_KINDS.includes(candidate.kind as ContentFieldKind)
      ) {
        invalidSchema('Field "' + candidate.key + '" uses an unsupported field kind.');
      }

      if (typeof candidate.required !== 'boolean') {
        invalidSchema('Field "' + candidate.key + '" must declare required as a boolean.');
      }

      if (
        candidate.helpText !== undefined &&
        (typeof candidate.helpText !== 'string' || candidate.helpText.length > 256)
      ) {
        invalidSchema('Field "' + candidate.key + '" has invalid help text.');
      }

      const kind = candidate.kind as ContentFieldKind;
      const isText = ['short_text', 'long_text', 'rich_text'].includes(kind);
      const isNumeric = kind === 'integer' || kind === 'decimal';
      const isSelect = kind === 'single_select' || kind === 'multi_select';

      if (!isText && (candidate.minLength !== undefined || candidate.maxLength !== undefined)) {
        invalidSchema('Field "' + candidate.key + '" cannot use text length constraints.');
      }
      if (
        isText &&
        ((candidate.minLength !== undefined && !isIntegerInRange(candidate.minLength, 0, 50000)) ||
          (candidate.maxLength !== undefined && !isIntegerInRange(candidate.maxLength, 1, 50000)) ||
          (candidate.minLength !== undefined &&
            candidate.maxLength !== undefined &&
            candidate.minLength > candidate.maxLength))
      ) {
        invalidSchema('Field "' + candidate.key + '" has invalid text length bounds.');
      }

      if (!isNumeric && (candidate.min !== undefined || candidate.max !== undefined)) {
        invalidSchema('Field "' + candidate.key + '" cannot use numeric bounds.');
      }
      if (
        isNumeric &&
        ((candidate.min !== undefined &&
          (typeof candidate.min !== 'number' || !Number.isFinite(candidate.min))) ||
          (candidate.max !== undefined &&
            (typeof candidate.max !== 'number' || !Number.isFinite(candidate.max))) ||
          (candidate.min !== undefined &&
            candidate.max !== undefined &&
            candidate.min > candidate.max))
      ) {
        invalidSchema('Field "' + candidate.key + '" has invalid numeric bounds.');
      }

      if (!isSelect && candidate.allowedValues !== undefined) {
        invalidSchema('Field "' + candidate.key + '" cannot use allowed values.');
      }
      if (
        isSelect &&
        (!Array.isArray(candidate.allowedValues) ||
          candidate.allowedValues.length < 1 ||
          candidate.allowedValues.length > MAX_SELECT_VALUES ||
          candidate.allowedValues.some(
            (item) => typeof item !== 'string' || item.length < 1 || item.length > 120,
          ) ||
          new Set(candidate.allowedValues).size !== candidate.allowedValues.length)
      ) {
        invalidSchema('Field "' + candidate.key + '" requires unique allowed values.');
      }

      const field: ContentFieldDefinition = {
        key: candidate.key,
        label: candidate.label.trim(),
        kind,
        required: candidate.required,
        ...(candidate.helpText !== undefined ? { helpText: candidate.helpText } : {}),
        ...(candidate.minLength !== undefined ? { minLength: candidate.minLength as number } : {}),
        ...(candidate.maxLength !== undefined ? { maxLength: candidate.maxLength as number } : {}),
        ...(candidate.min !== undefined ? { min: candidate.min as number } : {}),
        ...(candidate.max !== undefined ? { max: candidate.max as number } : {}),
        ...(isSelect ? { allowedValues: candidate.allowedValues as string[] } : {}),
        ...(candidate.defaultValue !== undefined
          ? { defaultValue: candidate.defaultValue as unknown }
          : {}),
      };

      if (field.defaultValue !== undefined) {
        try {
          validateFieldValue(field, field.defaultValue);
        } catch {
          invalidSchema(
            'Field "' + field.key + '" has a default value that does not match its kind.',
          );
        }
      }

      return field;
    });

    return { fields };
  }

  validateContent(fieldSchemaInput: unknown, contentInput: unknown): Record<string, unknown> {
    const schema = this.validateFieldSchema(fieldSchemaInput);
    if (!isPlainObject(contentInput)) {
      invalidContent('Entry content must be a JSON object.');
    }

    const fieldByKey = new Map(schema.fields.map((field) => [field.key, field]));
    for (const key of Object.keys(contentInput)) {
      if (!fieldByKey.has(key)) {
        invalidContent('Field "' + key + '" is not defined by this content type.');
      }
    }

    const normalized: Record<string, unknown> = {};
    for (const field of schema.fields) {
      const hasValue = Object.prototype.hasOwnProperty.call(contentInput, field.key);
      const value = hasValue ? contentInput[field.key] : field.defaultValue;

      if (value === undefined || value === null) {
        if (field.required) {
          invalidContent('Field "' + field.key + '" is required.');
        }
        if (hasValue) {
          normalized[field.key] = null;
        }
        continue;
      }

      if (
        field.required &&
        ((typeof value === 'string' && value.trim().length === 0) ||
          (Array.isArray(value) && value.length === 0))
      ) {
        invalidContent('Field "' + field.key + '" is required.');
      }

      validateFieldValue(field, value);
      normalized[field.key] = value;
    }

    let serialized: string;
    try {
      serialized = JSON.stringify(normalized);
    } catch {
      invalidContent('Entry content must be serializable JSON.');
    }
    if (Buffer.byteLength(serialized!, 'utf8') > MAX_CONTENT_BYTES) {
      invalidContent('Entry content exceeds the maximum allowed size.');
    }

    return normalized;
  }
}
