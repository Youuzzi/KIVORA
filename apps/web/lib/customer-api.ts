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
      : (body.message ?? 'The customer request could not be completed.');
    super(message);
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

const CUSTOMER_API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? '/api/v1').replace(/\/+$/, '');

export function customerApiUrl(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new TypeError('Customer API paths must be absolute paths inside the configured API origin.');
  }

  let parsed: URL;
  try {
    parsed = new URL(path, 'https://customer.invalid');
  } catch {
    throw new TypeError('Customer API path is invalid.');
  }

  if (parsed.origin !== 'https://customer.invalid' || parsed.hash) {
    throw new TypeError('Customer API paths cannot change origin or include fragments.');
  }

  let segments: string[];
  try {
    segments = parsed.pathname.split('/').map((segment) => decodeURIComponent(segment));
  } catch {
    throw new TypeError('Customer API path contains invalid encoding.');
  }

  if (
    segments.some(
      (segment) =>
        segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\'),
    )
  ) {
    throw new TypeError('Customer API path contains an invalid path segment.');
  }

  return `${CUSTOMER_API_BASE}${parsed.pathname}${parsed.search}`;
}

async function readError(response: Response): Promise<CustomerApiError> {
  let body: CustomerApiErrorBody = {};
  try {
    body = (await response.json()) as CustomerApiErrorBody;
  } catch {
    // Never surface arbitrary proxy or HTML response bodies to the workspace.
  }
  return new CustomerApiError(response.status, body);
}

/**
 * CUSTOMER session-cookie API client. The HttpOnly cookie is managed by the
 * API; browser code never reads, stores, or sends bearer/session tokens.
 */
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

export interface CustomerLoginInput {
  email: string;
  password: string;
  organizationSlug: string;
}

export interface CustomerSession {
  authenticated: true;
  userId: string;
  organizationId: string;
  membershipId: string;
  role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'AUTHOR';
  membershipStatus: 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REMOVED';
}

export interface CustomerOrganization {
  id: string;
  slug: string;
  displayName: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export async function customerLogin(input: CustomerLoginInput) {
  return customerRequest<{ authenticated: true; expiresAt: string }>('/auth/customer/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function customerLogout() {
  return customerRequest<{ authenticated: false }>('/auth/customer/logout', {
    method: 'POST',
  });
}

export async function getCustomerSession() {
  return customerRequest<CustomerSession>('/auth/customer/session');
}

export async function getCurrentOrganization() {
  return customerRequest<CustomerOrganization>('/organizations/current');
}
