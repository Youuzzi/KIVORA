import { customerRequest } from './customer-api.ts';
import type {
  ContentEntry,
  ContentEntryListResponse,
  ContentEntryStatus,
  ContentRevision,
  ContentRevisionListResponse,
  ContentType,
} from './content-types';

export interface ContentEntryQuery {
  contentTypeId?: string;
  status?: ContentEntryStatus;
  page?: number;
  pageSize?: number;
}

export interface CreateContentTypeInput {
  key: string;
  displayName: string;
  description?: string | null;
  fieldSchema: { fields: Array<Record<string, unknown>> };
}

export interface CreateContentEntryInput {
  contentTypeId: string;
  slug: string;
  content: Record<string, unknown>;
}

export interface SaveContentEntryInput {
  expectedRevisionNumber: number;
  content: Record<string, unknown>;
}

export type ContentEntryAction =
  | 'submit-review'
  | 'request-changes'
  | 'publish'
  | 'unpublish'
  | 'archive';

export interface ContentEntryTransitionResult {
  id: string;
  status: ContentEntryStatus;
  currentRevisionNumber: number;
  publishedRevisionId: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
}

export async function listContentTypes() {
  return customerRequest<ContentType[]>('/organizations/current/content-types');
}

export async function createContentType(input: CreateContentTypeInput) {
  return customerRequest<ContentType>('/organizations/current/content-types', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function listContentEntries(query: ContentEntryQuery = {}) {
  const parameters = new URLSearchParams();
  if (query.contentTypeId) parameters.set('contentTypeId', query.contentTypeId);
  if (query.status) parameters.set('status', query.status);
  parameters.set('page', String(query.page ?? 1));
  parameters.set('pageSize', String(query.pageSize ?? 20));

  return customerRequest<ContentEntryListResponse>(
    `/organizations/current/content-entries?${parameters.toString()}`,
  );
}

export async function getContentEntry(entryId: string) {
  return customerRequest<ContentEntry>(
    `/organizations/current/content-entries/${encodeURIComponent(entryId)}`,
  );
}

export async function listContentEntryRevisions(
  entryId: string,
  page = 1,
  pageSize = 10,
) {
  const parameters = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  return customerRequest<ContentRevisionListResponse>(
    `/organizations/current/content-entries/${encodeURIComponent(entryId)}/revisions?${parameters.toString()}`,
  );
}

export async function getContentEntryRevision(entryId: string, revisionNumber: number) {
  return customerRequest<ContentRevision>(
    `/organizations/current/content-entries/${encodeURIComponent(entryId)}/revisions/${revisionNumber}`,
  );
}

export async function createContentEntry(input: CreateContentEntryInput) {
  return customerRequest<ContentEntry>('/organizations/current/content-entries', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function saveContentEntry(entryId: string, input: SaveContentEntryInput) {
  return customerRequest<ContentEntry>(
    `/organizations/current/content-entries/${encodeURIComponent(entryId)}`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  );
}

export async function transitionContentEntry(
  entryId: string,
  action: ContentEntryAction,
  expectedRevisionNumber: number,
) {
  return customerRequest<ContentEntryTransitionResult>(
    `/organizations/current/content-entries/${encodeURIComponent(entryId)}/${action}`,
    {
      method: 'POST',
      body: JSON.stringify({ expectedRevisionNumber }),
    },
  );
}
