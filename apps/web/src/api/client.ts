import { apiErrorSchema, CSRF_HEADER } from '@acc/contracts';
import type { z } from 'zod';

/** An API failure with the server's error code and a message safe to show the user. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

interface RequestOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Validates the response body. Omit for 204 responses. */
  schema?: z.ZodType<T>;
  fetchImpl?: typeof fetch;
  /** Return the body as bytes (M44: 3D model files). */
  bytes?: boolean;
}

/**
 * Same-origin JSON request to the API. Adds the CSRF header to every request,
 * sends cookies, validates the response, and turns error bodies into ApiRequestError.
 */
export async function apiRequest<T = void>(path: string, opts: RequestOptions<T> = {}): Promise<T> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(path, {
      method: opts.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        accept: opts.bytes ? '*/*' : 'application/json',
        [CSRF_HEADER]: '1',
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
  } catch {
    throw new ApiRequestError(0, 'network_error', 'Cannot reach the server');
  }

  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(await res.json().catch(() => null));
    throw parsed.success
      ? new ApiRequestError(res.status, parsed.data.error.code, parsed.data.error.message)
      : new ApiRequestError(res.status, 'http_error', `Request failed (${res.status})`);
  }

  if (opts.bytes) return (await res.arrayBuffer()) as T;
  if (!opts.schema) return undefined as T;
  const parsed = opts.schema.safeParse(await res.json());
  if (!parsed.success) {
    throw new ApiRequestError(res.status, 'invalid_response', 'Unexpected response from server');
  }
  return parsed.data;
}
