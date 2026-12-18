// Plain JSON requests with the error mapping of the typed client, for the endpoints the generated contract does not list: the gateway's
// own (`/api/hosted/*`, `/api/submissions`, `/api/operator/*`, which only the hosted workstation serves) and the estimate that
// `POST /api/runs/estimate` gives before a screen starts. The answer is read as `unknown` and checked by the caller; a failure is an AppError.
import { API_ORIGIN } from './client';
import { networkError, toAppError } from './errors';

export interface JsonAnswer<T> {
  status: number;
  data: T;
}

/** A request with a JSON body (when `body` is given) and a JSON answer. Throws an AppError for a network failure and for every status of 400 and above. */
export async function requestJson<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, init?: { signal?: AbortSignal }): Promise<JsonAnswer<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: init?.signal,
    });
  } catch (error) {
    throw networkError(API_ORIGIN, error);
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!response.ok) throw toAppError(response.status, parsed, API_ORIGIN);
  return { status: response.status, data: parsed as T };
}
