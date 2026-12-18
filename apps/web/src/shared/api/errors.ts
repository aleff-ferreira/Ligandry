// AppError (UX_SPEC 10.5): one wrapper turns both legacy server shapes ({detail: string} and the validation array) and the
// new error object into one thing the page can render as four parts (9.4).
import type { ErrorObject, Fix, Severity, SubjectKind } from '../../entities/plan';
import { copy, copyCode } from '../messages';

export class AppError extends Error {
  readonly code: string;
  readonly severity: Severity;
  readonly title: string;
  readonly cause_text: string | undefined;
  readonly effect: string | undefined;
  readonly todo: string | undefined;
  readonly fixes: Fix[];
  readonly raw: string | undefined;
  readonly subject: { kind: SubjectKind; id: string } | undefined;
  readonly status: number;
  readonly id: string;
  /** The server's `current` document on 409 and 412 (the fresh plan, the other tab's draft, the referencing screens). */
  readonly current: unknown;
  /** Which fields of the request the server refused and why (`error.fields` of a validation error): `peptide.sequence`, `chains`. Empty when it named none. */
  readonly fields: { path: string; message: string }[];

  constructor(init: {
    code: string;
    status: number;
    severity?: Severity;
    title: string;
    cause?: string;
    effect?: string;
    todo?: string;
    fixes?: Fix[];
    raw?: string;
    subject?: { kind: SubjectKind; id: string };
    id?: string;
    current?: unknown;
    fields?: { path: string; message: string }[];
  }) {
    super(init.title);
    this.name = 'AppError';
    this.code = init.code;
    this.status = init.status;
    this.severity = init.severity ?? 'failure';
    this.title = init.title;
    this.cause_text = init.cause;
    this.effect = init.effect;
    this.todo = init.todo;
    this.fixes = init.fixes ?? [];
    this.raw = init.raw;
    this.subject = init.subject;
    this.id = init.id ?? AppError.newId();
    this.current = init.current;
    this.fields = init.fields ?? [];
  }

  static newId(): string {
    return Math.floor(Math.random() * 0xffff)
      .toString(16)
      .padStart(4, '0');
  }

  get isNotSignedIn(): boolean {
    return this.status === 401;
  }
  get isNetwork(): boolean {
    return this.code === 'NETWORK';
  }

  /** The four parts plus the code, for "Copy details". */
  details(): string {
    return [
      `code ${this.code} (id ${this.id}, http ${this.status})`,
      this.title,
      this.cause_text ? `why: ${this.cause_text}` : '',
      this.effect ? `affects: ${this.effect}` : '',
      this.todo ? `what to do: ${this.todo}` : '',
      this.raw ? `raw: ${this.raw}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }
}

type ValidationItem = { loc?: (string | number)[]; msg?: string; type?: string };

/** `error.fields` of a validation error, as `{path, message}`: the path is the request's own (`peptide.sequence`), without the `body` the server puts in front. */
function fieldsOf(o: unknown): { path: string; message: string }[] {
  const raw = typeof o === 'object' && o !== null ? (o as { fields?: unknown }).fields : undefined;
  if (!Array.isArray(raw)) return [];
  const out: { path: string; message: string }[] = [];
  for (const item of raw as ValidationItem[]) {
    const path = (item.loc ?? []).filter((p) => p !== 'body').join('.');
    if (path) out.push({ path, message: item.msg ?? item.type ?? '' });
  }
  return out;
}

function isErrorObject(v: unknown): v is ErrorObject {
  return typeof v === 'object' && v !== null && 'code' in v && 'title' in v;
}

function codeForStatus(status: number): string {
  if (status === 401) return 'NOT_SIGNED_IN';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 422 || status === 400) return 'VALIDATION';
  if (status >= 500) return 'SERVER';
  return 'UNKNOWN';
}

function fromCatalogue(code: string, status: number, params: Record<string, string>, extra: Partial<ConstructorParameters<typeof AppError>[0]> = {}): AppError {
  return new AppError({
    code,
    status,
    title: copyCode('errors', code, 'title', params, copyCode('errors', 'UNKNOWN', 'title', params)),
    cause: copyCode('errors', code, 'cause', params, params.detail),
    effect: copyCode('errors', code, 'effect', params, undefined),
    todo: copyCode('errors', code, 'todo', params, undefined),
    ...extra,
  });
}

/** Map a failed fetch Response body (already parsed when JSON) into an AppError. */
export function toAppError(status: number, body: unknown, origin = ''): AppError {
  // Contract 1.2: `{detail, error: {...}}`; the current server flattens the same fields into the body. Both are read.
  const nested = typeof body === 'object' && body !== null && 'error' in body ? (body as { error?: unknown }).error : undefined;
  const current = typeof body === 'object' && body !== null && 'current' in body ? (body as { current?: unknown }).current : undefined;
  const o = isErrorObject(nested) ? nested : isErrorObject(body) ? body : null;
  if (o) {
    const fixes = o.fixes ?? [];
    const todo = fixes.map((f) => f.label).join(' / ') || undefined;
    const withId = o as ErrorObject & { request_id?: unknown };
    const id = typeof withId.request_id === 'string' ? withId.request_id : undefined;
    return new AppError({
      code: o.code,
      status,
      severity: o.severity,
      title: o.title,
      cause: o.cause ?? undefined,
      effect: o.effect ?? undefined,
      todo,
      fixes,
      raw: o.raw ?? undefined,
      subject: o.subject ?? undefined,
      id,
      current,
      fields: fieldsOf(o),
    });
  }
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string') {
    // Legacy {detail: string}; a known code at the start of the string ("PLAN_STALE: ...") is honoured.
    const m = detail.match(/^([A-Z_]{4,}):\s*(.*)$/);
    const code = m ? m[1]! : codeForStatus(status);
    return fromCatalogue(code, status, { detail: m ? m[2]! : detail, origin, count: '1' });
  }
  if (Array.isArray(detail)) {
    const items = detail as ValidationItem[];
    const text = items.map((i) => `${(i.loc ?? []).filter((p) => p !== 'body').join('.')}: ${i.msg ?? i.type ?? ''}`.trim()).join('; ');
    return fromCatalogue('VALIDATION', status, { detail: text, origin });
  }
  if (typeof body === 'object' && body !== null && 'code' in body && typeof (body as { code: unknown }).code === 'string') {
    const code = (body as { code: string }).code;
    const rest = body as Record<string, unknown>;
    return fromCatalogue(code, status, { detail: String(rest.message ?? ''), origin, count: String(rest.count ?? 1) });
  }
  return fromCatalogue(codeForStatus(status), status, { detail: typeof body === 'string' ? body : '', origin });
}

export function networkError(origin: string, cause?: unknown): AppError {
  const err = fromCatalogue('NETWORK', 0, { origin, detail: cause instanceof Error ? cause.message : '' });
  return err;
}

/** What a browser's `fetch` rejects with when it never got an answer (Chrome, Firefox, Safari): the only exceptions that mean "the server did not respond". */
const FETCH_FAILED = /failed to fetch|networkerror|network request failed|load failed|fetch failed|err_connection|err_network/i;

/** The browsers' own words for "a file of the page could not be loaded": Chrome, Firefox, Safari, and Vite's preload of a stylesheet. */
const CHUNK_FAILED = /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css/i;

const messageOf = (error: unknown): string => (typeof error === 'string' ? error : typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : '');

/**
 * Whether the error is the browser saying that a file of the page (a route, a feature, a stylesheet) could not be loaded: the tab was opened before Ligandry was upgraded and asks
 * for a file the new install does not have. A failed API call is not. Chrome's words begin like a failed fetch ("Failed to fetch dynamically imported module"), so this is asked first.
 */
export function isChunkLoadError(error: unknown): boolean {
  return CHUNK_FAILED.test(messageOf(error));
}

/** What a page of an older build says about itself: the file it asked for is not here any more, the page has to be loaded again. Not a network error. */
export function staleAssetError(error: unknown): AppError {
  return new AppError({
    code: 'E_STALE_PAGE',
    status: 0,
    title: copy('ui.error.boundary_title'),
    cause: copy('ui.error.stale_cause'),
    effect: copy('errors.E_INTERNAL.effect'),
    todo: copy('ui.error.stale_todo'),
    raw: error instanceof Error ? error.message : String(error),
  });
}

export function asAppError(error: unknown, origin = ''): AppError {
  if (error instanceof AppError) return error;
  if (isChunkLoadError(error)) return staleAssetError(error);
  // A TypeError is not by itself a network failure: a bug in a page throws one too ("Cannot read properties of undefined"), and calling
  // that "Ligandry is not responding" would send the person looking for a server problem that is not there.
  if (error instanceof Error && FETCH_FAILED.test(error.message)) return networkError(origin, error);
  const message = error instanceof Error ? error.message : String(error);
  return fromCatalogue('UNKNOWN', 0, { detail: message, origin });
}
