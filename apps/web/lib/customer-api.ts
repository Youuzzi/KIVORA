export interface CustomerApiErrorBody {
  code?: string;
  message?: string | string[];
  requestId?: string;
  details?: unknown;
}

export class CustomerApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly details?: unknown;

  constructor(status: number, body: CustomerApiErrorBody) {
    const message = Array.isArray(body.message)
      ? body.message.join(' ')
      : body.message;
    super(message || 'The workspace request could not be completed.');
    this.name = 'CustomerApiError';
    this.status = status;
    this.code = body.code ?? 'UNKNOWN';
    this.requestId = body.requestId;
    this.details = body.details;
  }
}

export interface CustomerRequestOptions extends Omit<RequestInit, 'credentials'> {
  credentials?: 'include';
}

export interface CustomerSession {
  authenticated: true;
  userId: string;
  organizationId: string;
  membershipId: string;
  role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'AUTHOR';
  membershipStatus: 'ACTIVE';
}

export interface CustomerOrganization {
  id: string;
  slug: string;
  displayName: string;
  status: 'ACTIVE';
  createdAt: string;
  updatedAt: string;
}

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? '/api/v1';

function validatedApiBase(): URL {
  let base: URL;
  try {
    base = new URL(API_BASE, 'http://kivora.local');
  } catch {
    throw new TypeError('Customer API base URL is invalid.');
  }

  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname.replace(/\/$/, '') !== '/api/v1' ||
    (base.origin !== 'http://kivora.local' &&
      base.protocol !== 'https:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  ) {
    throw new TypeError('Customer API base must be a trusted /api/v1 endpoint.');
  }

  return base;
}

export function customerApiUrl(path: string): string {
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\') ||
    path.includes('#')
  ) {
    throw new TypeError('Customer API paths must be absolute same-origin paths.');
  }

  const base = validatedApiBase();
  const basePath = base.pathname.replace(/\/$/, '');
  const rawPath = path.split('?', 1)[0] ?? '';
  let rawSegments: string[];
  try {
    rawSegments = rawPath.split('/').map((segment) => decodeURIComponent(segment));
  } catch {
    throw new TypeError('Customer API path contains invalid encoding.');
  }
  if (
    rawSegments.some(
      (segment) =>
        segment === '.' ||
        segment === '..' ||
        segment.includes('/') ||
        segment.includes('\\\\'),
    )
  ) {
    throw new TypeError('Customer API path contains an invalid path segment.');
  }

  const target = new URL(basePath + path, base.origin);

  if (target.origin !== base.origin || target.hash) {
    throw new TypeError('Customer API paths must remain on the configured API origin.');
  }

  let segments: string[];
  try {
    segments = target.pathname.split('/').map((segment) => decodeURIComponent(segment));
  } catch {
    throw new TypeError('Customer API path contains invalid encoding.');
  }

  if (
    segments.some(
      (segment) =>
        segment === '.' ||
        segment === '..' ||
        segment.includes('/') ||
        segment.includes('\\'),
    )
  ) {
    throw new TypeError('Customer API path contains an invalid path segment.');
  }

  const decodedPath = '/' + segments.slice(1).join('/');
  if (decodedPath !== basePath && !decodedPath.startsWith(basePath + '/')) {
    throw new TypeError('Customer API requests must remain inside /api/v1.');
  }

  return target.origin === 'http://kivora.local'
    ? target.pathname + target.search
    : target.toString();
}

async function readError(response: Response): Promise<CustomerApiError> {
  let body: CustomerApiErrorBody = {};
  try {
    body = (await response.json()) as CustomerApiErrorBody;
  } catch {
    // Never surface arbitrary proxy or HTML error pages.
  }
  return new CustomerApiError(response.status, body);
}

export async function customerRequest<T>(
  path: string,
  options: CustomerRequestOptions = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(customerApiUrl(path), {
    ...options,
    headers,
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
  });

  if (!response.ok) {
    throw await readError(response);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export function customerLogin(input: {
  email: string;
  password: string;
  organizationSlug: string;
}) {
  return customerRequest<{ authenticated: true; expiresAt: string }>('/auth/customer/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getCustomerSession() {
  return customerRequest<CustomerSession>('/auth/customer/session');
}

export function getCurrentOrganization() {
  return customerRequest<CustomerOrganization>('/organizations/current');
}

export function customerLogout() {
  return customerRequest<{ authenticated: false }>('/auth/customer/logout', {
    method: 'POST',
  });
}

export function rotateCustomerSession() {
  return customerRequest<{ authenticated: true; expiresAt: string }>('/auth/customer/rotate', {
    method: 'POST',
  });
}
