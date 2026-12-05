// URL state (UX_SPEC 2.4, 10.5): zod-validated search params with a `v=1` prefix, filters as a small DSL
// (`adg.dg<=-7;fb:0..31`), and total decoding: unknown or stale state degrades to defaults and is counted so the page
// can show "Ignored n filters this version does not know".
import { z } from './zod';

export const URL_VERSION = '1';

export type FilterOp = '<=' | '>=' | '<' | '>' | '=' | '~';
export interface ValueFilter {
  field: string;
  op: FilterOp;
  value: string;
}
export interface RangeFilter {
  field: string;
  min: number | null;
  max: number | null;
}
export type Filter = ValueFilter | RangeFilter;

export const isRangeFilter = (f: Filter): f is RangeFilter => 'min' in f;

const FIELD = /^[a-z][a-z0-9_.]*$/i;
/** A number as String() writes it: digits, a point, and an exponent for the very small and the very large (`1e-7`, `1.5e+21`). */
const NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
const BOUND = '-?[\\d.]*(?:e[+-]?\\d+)?';
const RANGE = new RegExp(`^([^:<>=~]+):(${BOUND})\\.\\.(${BOUND})$`, 'i');

// What a value may not carry as it is: `;` ends a filter, `%` starts an escape, and a first `=` would join the operator before it (`<` and `=5` read back as `<=` and `5`).
// Everything else a value can hold (`:` `~` `<` `>` dots, spaces, any letter) is read back as written, because the value is whatever follows the operator.
const ESCAPED: Readonly<Record<string, string>> = { '%': '%25', ';': '%3B', '=': '%3D' };
const UNESCAPED: Readonly<Record<string, string>> = { '25': '%', '3B': ';', '3D': '=' };
const escapeValue = (value: string): string => value.replace(/[%;]/g, (c) => ESCAPED[c] as string).replace(/^=/, '%3D');
const unescapeValue = (value: string): string => value.replace(/%(25|3B|3D)/gi, (match, code: string) => UNESCAPED[code.toUpperCase()] ?? match);

/** `adg.dg<=-7;fb:0..31;status=done`; a `;` or a `%` inside a value is written `%3B` and `%25`. */
export function encodeFilters(filters: Filter[]): string {
  return filters
    .map((f) => (isRangeFilter(f) ? `${f.field}:${f.min ?? ''}..${f.max ?? ''}` : `${f.field}${f.op}${escapeValue(f.value)}`))
    .join(';');
}

export function decodeFilters(text: string | undefined | null): { filters: Filter[]; ignored: number } {
  if (!text) return { filters: [], ignored: 0 };
  const filters: Filter[] = [];
  let ignored = 0;
  for (const part of text.split(';')) {
    if (!part) continue;
    const range = part.match(RANGE);
    if (range) {
      const [, field, lo, hi] = range as [string, string, string, string];
      if (!FIELD.test(field) || (lo && !NUMBER.test(lo)) || (hi && !NUMBER.test(hi))) {
        ignored += 1;
        continue;
      }
      filters.push({ field, min: lo ? Number(lo) : null, max: hi ? Number(hi) : null });
      continue;
    }
    const value = part.match(/^([^:<>=~]+)(<=|>=|<|>|=|~)([\s\S]*)$/);
    if (value) {
      const [, field, op, v] = value as [string, string, FilterOp, string];
      if (!FIELD.test(field) || v === '') {
        ignored += 1;
        continue;
      }
      filters.push({ field, op, value: unescapeValue(v) });
      continue;
    }
    ignored += 1;
  }
  return { filters, ignored };
}

export type SearchShape = z.ZodObject<Record<string, z.ZodTypeAny>>;

export interface Decoded<T> {
  value: T;
  /** Keys that were unknown, invalid, or belonged to another version and were replaced by defaults. */
  ignored: string[];
}

/**
 * Total decoding of search params. Every key is validated on its own, so one bad value never discards the others;
 * a missing or different `v` means every key is stale and is ignored. Defaults come from the schema (`.default()`).
 */
export function decodeSearch<S extends SearchShape>(schema: S, raw: Record<string, unknown>): Decoded<z.infer<S>> {
  const shape = schema.shape;
  const ignored: string[] = [];
  const version = raw.v;
  const stale = version !== undefined && String(version) !== URL_VERSION;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(shape)) {
    if (key === 'v') continue;
    const present = key in raw;
    if (present && !stale) {
      const parsed = field.safeParse(raw[key]);
      if (parsed.success) {
        out[key] = parsed.data;
        continue;
      }
      ignored.push(key);
    } else if (present && stale) {
      ignored.push(key);
    }
    const fallback = field.safeParse(undefined);
    if (fallback.success) out[key] = fallback.data;
  }
  for (const key of Object.keys(raw)) if (key !== 'v' && !(key in shape)) ignored.push(key);
  return { value: out as z.infer<S>, ignored };
}

/** Encodes state for the URL, omitting defaults and empties, always with `v=1`. */
export function encodeSearch<S extends SearchShape>(schema: S, state: Partial<z.infer<S>>): Record<string, string> {
  const out: Record<string, string> = { v: URL_VERSION };
  for (const [key, field] of Object.entries(schema.shape)) {
    if (key === 'v') continue;
    const value = (state as Record<string, unknown>)[key];
    if (value === undefined || value === null || value === '') continue;
    const def = field.safeParse(undefined);
    if (def.success && JSON.stringify(def.data) === JSON.stringify(value)) continue;
    out[key] = Array.isArray(value) ? value.join(',') : typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  return out;
}

/** A comma-separated list of ids in the URL (`cols=rank,name,adg.dg`). */
export const csvList = z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(z.string()));
