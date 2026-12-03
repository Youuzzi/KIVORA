export type ContentEntryStatus =
  | 'DRAFT'
  | 'IN_REVIEW'
  | 'CHANGES_REQUESTED'
  | 'PUBLISHED'
  | 'ARCHIVED';

export type ContentFieldKind =
  | 'short_text'
  | 'long_text'
  | 'rich_text'
  | 'integer'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'single_select'
  | 'multi_select';

export interface ContentFieldDefinition {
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

export interface ContentFieldSchema {
  fields: ContentFieldDefinition[];
}

export interface ContentType {
  id: string;
  key: string;
  displayName: string;
  description: string | null;
  schemaVersion: number;
  fieldSchema: ContentFieldSchema;
  status: 'ACTIVE' | 'ARCHIVED';
  createdAt: string;
  updatedAt: string;
}

export interface ContentRevision {
  id: string;
  revisionNumber: number;
  schemaVersion: number;
  content: Record<string, unknown>;
  createdAt: string;
}

export interface ContentEntry {
  id: string;
  contentTypeId: string;
  slug: string;
  status: ContentEntryStatus;
  currentRevisionNumber: number;
  publishedRevisionId: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
  updatedAt: string;
  contentType: Pick<ContentType, 'id' | 'key' | 'displayName'>;
  createdByMembership: { userId: string };
  revisions: ContentRevision[];
}

export interface ContentEntryListResponse {
  items: ContentEntry[];
  page: number;
  pageSize: number;
  total: number;
}

export function createInitialContent(fields: ContentFieldDefinition[]): Record<string, unknown> {
  const content: Record<string, unknown> = {};

  for (const field of fields) {
    if (field.defaultValue !== undefined) {
      content[field.key] = field.defaultValue;
      continue;
    }

    switch (field.kind) {
      case 'boolean':
        content[field.key] = false;
        break;
      case 'multi_select':
        content[field.key] = [];
        break;
      case 'single_select':
        content[field.key] = field.required ? (field.allowedValues?.[0] ?? '') : '';
        break;
      default:
        content[field.key] = '';
    }
  }

  return content;
}

export function normalizeContentValues(
  fields: ContentFieldDefinition[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  const content: Record<string, unknown> = {};

  for (const field of fields) {
    const value = values[field.key];

    if (value === '' || value === undefined) {
      content[field.key] = field.required ? '' : null;
      continue;
    }

    if (field.kind === 'datetime' && typeof value === 'string') {
      const date = new Date(value);
      content[field.key] = Number.isFinite(date.getTime()) ? date.toISOString() : value;
      continue;
    }

    if (field.kind === 'integer' || field.kind === 'decimal') {
      content[field.key] = typeof value === 'number' ? value : Number(value);
      continue;
    }

    content[field.key] = value;
  }

  return content;
}
