// The typed API client (UX_SPEC 10.5): openapi-fetch over the generated paths, same-origin, JSON content type on JSON
// routes (SEC-5), the upload header on multipart routes, and every failure mapped to AppError.
import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from '../../../../../packages/api-client/schema';
import { AppError, networkError, toAppError } from './errors';

export const API_ORIGIN = typeof window !== 'undefined' ? window.location.origin : '';

const errorMiddleware: Middleware = {
  async onResponse({ response }) {
    if (response.ok) return response;
    let body: unknown = null;
    const text = await response.text();
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    throw toAppError(response.status, body, API_ORIGIN);
  },
  async onError({ error }) {
    throw error instanceof AppError ? error : networkError(API_ORIGIN, error);
  },
  async onRequest({ request }) {
    if (request.method !== 'GET' && request.method !== 'HEAD' && !request.headers.has('Content-Type') && request.body === null) {
      request.headers.set('Content-Type', 'application/json');
    }
    return request;
  },
};

export const api = createClient<paths>({ baseUrl: '', credentials: 'same-origin' });
api.use(errorMiddleware);

/** Headers a multipart upload must carry (SEC-5). */
export const UPLOAD_HEADERS = { 'X-Ligandry-Upload': '1' } as const;

/** Unwrap an openapi-fetch result; the middleware already threw on HTTP errors, this only narrows the type. */
export function unwrap<T>(result: { data?: T; error?: unknown }): T {
  if (result.error !== undefined) throw toAppError(0, result.error, API_ORIGIN);
  return result.data as T;
}

/** Plain fetch for non-JSON bodies (SDF, PDB, CSV) with the same error mapping. */
export async function fetchText(path: string, init?: RequestInit): Promise<string> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', ...init });
  } catch (error) {
    throw networkError(API_ORIGIN, error);
  }
  if (!response.ok) {
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* plain text error body */
    }
    throw toAppError(response.status, body, API_ORIGIN);
  }
  return response.text();
}
