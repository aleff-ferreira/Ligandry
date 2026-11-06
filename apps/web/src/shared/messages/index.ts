// The message catalogue loader (UX_SPEC 9.4): every user-visible string comes from messages/*.json through copy().
// Ids are `domain.id.field`; placeholders are `{name}`; plurals are explicit objects chosen by `count`.
import engines from '../../../messages/engines.json';
import errors from '../../../messages/errors.json';
import flex from '../../../messages/flex.json';
import install from '../../../messages/install.json';
import plan from '../../../messages/plan.json';
import results from '../../../messages/results.json';
import ui from '../../../messages/ui.json';

export type PluralForms = { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string };
/** A catalogue entry may also be the fixes of a code (API_CONTRACT 1.2): `{id, label, kind}` rows, read with copyFixes. */
export interface CatalogueFix {
  id: string;
  label: string;
  kind?: string;
  [extra: string]: unknown;
}
export type CatalogueEntry = string | PluralForms | CatalogueFix[];
export type Params = Record<string, string | number | undefined | null>;

const domain = (loaded: unknown): Record<string, CatalogueEntry> => loaded as Record<string, CatalogueEntry>;

export const catalogue: Record<string, CatalogueEntry> = {
  ...domain(ui),
  ...domain(errors),
  ...domain(install),
  ...domain(engines),
  ...domain(plan),
  ...domain(flex),
  ...domain(results),
};

export const CATALOGUE_DOMAINS = ['ui', 'errors', 'install', 'engines', 'plan', 'flex', 'results'] as const;
export type Domain = (typeof CATALOGUE_DOMAINS)[number];

const plural = new Intl.PluralRules('en');

function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined || value === null ? match : String(value);
  });
}

function resolve(entry: CatalogueEntry, params?: Params): string {
  if (typeof entry === 'string') return interpolate(entry, params);
  // The fixes of a code read as their labels, the same way AppError builds its "what to do" line (9.4).
  if (Array.isArray(entry)) return entry.map((f) => interpolate(f.label, params)).join(' / ');
  const count = typeof params?.count === 'number' ? params.count : Number(params?.count ?? NaN);
  const category = Number.isFinite(count) ? plural.select(count) : 'other';
  const form = entry[category] ?? entry.other;
  return interpolate(form, params);
}

export function hasCopy(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(catalogue, id);
}

/** The text for a catalogue id. Missing ids render as the id itself in development (a visible defect) and warn once. */
const warned = new Set<string>();
export function copy(id: string, params?: Params): string {
  const entry = catalogue[id];
  if (entry === undefined) {
    if (import.meta.env.DEV && !warned.has(id)) {
      warned.add(id);
      console.warn(`[copy] missing catalogue id: ${id}`);
    }
    return id;
  }
  return resolve(entry, params);
}

/**
 * Copy for a server code: `copyCode('install', 'S05', 'title')` -> `install.S05.title`. The contract test (HT16) checks
 * that every code the server can emit has an entry; a missing one falls back to `fallback` or the code itself.
 */
export function copyCode(domain: Domain | string, code: string, field: string, params?: Params, fallback?: string): string {
  const id = `${domain}.${code}.${field}`;
  if (hasCopy(id)) return resolve(catalogue[id] as CatalogueEntry, params);
  if (fallback !== undefined) return fallback;
  if (import.meta.env.DEV && !warned.has(id)) {
    warned.add(id);
    console.warn(`[copy] missing catalogue id for code: ${id}`);
  }
  return code;
}

/** Ids under a prefix, for enumerations such as the glossary (`ui.glossary.<term>.name`). */
export function copyKeys(prefix: string, suffix = ''): string[] {
  return Object.keys(catalogue)
    .filter((k) => k.startsWith(prefix) && (suffix === '' || k.endsWith(suffix)))
    .map((k) => k.slice(prefix.length, suffix ? k.length - suffix.length : undefined));
}

/** The glossary of A.5: term slug, name and definition. */
export function glossary(): { id: string; name: string; definition: string }[] {
  return copyKeys('ui.glossary.', '.name').map((id) => ({
    id,
    name: copyCode('ui', `glossary.${id}`, 'name'),
    definition: copyCode('ui', `glossary.${id}`, 'definition'),
  }));
}

/** The fixes of a code (`errors.E_DISK_FULL.fixes`), as rows a page can render as buttons. */
export function copyFixes(id: string): CatalogueFix[] {
  const entry = catalogue[id];
  return Array.isArray(entry) ? entry : [];
}
