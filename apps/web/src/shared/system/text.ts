// Catalogue lookups keyed by an installer state id or error code (UX_SPEC 3.7, 9.4): `install.<id>.<field>`.
// A state whose copy is in the catalogue is shown with that copy; the server's own words are only the fallback.
import { copyCode, hasCopy, type Params } from '../messages';

const PLACEHOLDER = /\{\w+\}/;

/**
 * The catalogue text of `install.<id>.<field>`, or null when the entry does not exist or a placeholder was left
 * unfilled (a half-rendered sentence is worse than the server's fallback sentence).
 */
export function installText(id: string | null | undefined, field: string, params?: Params): string | null {
  if (!id) return null;
  if (!hasCopy(`install.${id}.${field}`)) return null;
  const text = copyCode('install', id, field, params);
  return PLACEHOLDER.test(text) ? null : text;
}

/** Whether the catalogue knows this state or code at all (a title is the minimum). */
export function hasInstallState(id: string | null | undefined): boolean {
  return Boolean(id) && hasCopy(`install.${id}.title`);
}

/** Template parameters from a document of measured facts: strings and numbers only. */
export function paramsFrom(...sources: (Record<string, unknown> | null | undefined)[]): Params {
  const out: Params = {};
  for (const source of sources) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      if (typeof value === 'string' || typeof value === 'number') out[key] = value;
    }
  }
  return out;
}
