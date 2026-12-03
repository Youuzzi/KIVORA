export type PlatformApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_FAILED'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export interface PlatformApiErrorBody {
  code?: PlatformApiErrorCode;
  message?: string;
  requestId?: string;
  details?: unknown;
}

export class PlatformApiError extends Error {
  readonly status: number;
  readonly code: PlatformApiErrorCode | 'UNKNOWN';
  readonly requestId?: string;
  readonly details?: unknown;

  constructor(status: number, body: PlatformApiErrorBody) {
    super(body.message ?? 'The platform request could not be completed.');
    this.name = 'PlatformApiError';
    this.status = status;
    this.code = body.code ?? 'UNKNOWN';
    this.requestId = body.requestId;
    this.details = body.details;
  }
}

export interface PlatformRequestOptions extends Omit<RequestInit, 'credentials'> {
  /**
   * The API must derive the authenticated principal domain from its
   * server-validated session. This client never sends a bearer token.
   */
  credentials?: 'same-origin';
}

const PLATFORM_API_PREFIX = '/api/platform';

function platformPath(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new TypeError('Platform API paths must be absolute same-origin paths.');
  }

  let parsed: URL;
  try {
    parsed = new URL(path, 'https://platform.invalid');
  } catch {
    throw new TypeError('Platform API path is invalid.');
  }

  if (parsed.origin !== 'https://platform.invalid' || parsed.hash) {
    throw new TypeError(
      'Platform API paths must remain same-origin and cannot include fragments.',
    );
  }

  let decodedSegments: string[];
  try {
    decodedSegments = parsed.pathname.split('/').map((segment) => decodeURIComponent(segment));
  } catch {
    throw new TypeError('Platform API path contains invalid encoding.');
  }

  if (
    decodedSegments.some(
      (segment) =>
        segment === '.' ||
        segment === '..' ||
        segment.includes('/') ||
        segment.includes('\\'),
    )
  ) {
    throw new TypeError('Platform API path contains an invalid path segment.');
  }

  const decodedPath = `/${decodedSegments.slice(1).join('/')}`;
  if (decodedPath !== PLATFORM_API_PREFIX && !decodedPath.startsWith(`${PLATFORM_API_PREFIX}/`)) {
    throw new TypeError('Platform API requests must remain inside /api/platform.');
  }

  return `${parsed.pathname}${parsed.search}`;
}

async function readError(response: Response): Promise<PlatformApiError> {
  let body: PlatformApiErrorBody = {};

  try {
    body = (await response.json()) as PlatformApiErrorBody;
  } catch {
    // Do not expose arbitrary proxy or HTML error bodies to the UI.
  }

  return new PlatformApiError(response.status, body);
}

/**
 * Same-origin, cookie-session API boundary for future Platform Console pages.
 *
 * HttpOnly session cookies are owned by the server. The PLATFORM header is
 * only a routing/context hint and is never evidence of identity or authority.
 * The backend must resolve and authorize the PLATFORM principal on every call.
 */
export async function platformRequest<T>(
  path: string,
  options: PlatformRequestOptions = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  headers.set('X-Kivora-Principal-Domain', 'PLATFORM');

  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(platformPath(path), {
    ...options,
    headers,
    credentials: 'same-origin',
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
