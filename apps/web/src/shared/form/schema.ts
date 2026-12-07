// An engine's parameter schema, read for the form (UX_SPEC 10.7): the JSON-schema subset (`type`, `enum`, `default`,
// `minimum`, `maximum`) plus the `x-ligandry` annotations the backend writes beside each property. The form generator
// never invents a label, a help sentence, a unit, a band or a default: if the schema does not say it, the form does not show it.
import type { Evidence } from '../../entities/figure';
import type { Range } from '../../entities/units';
import { copyCode } from '../messages';

export type Level = 'basic' | 'advanced' | 'managed' | 'expert';
export type FieldKind = 'file' | 'device' | 'seed' | 'number' | 'choice' | 'switch' | 'text' | 'residues';

export interface FormField {
  key: string;
  type: string;
  /** The `enum` of the property, when it has one. */
  options: unknown[] | null;
  schemaDefault: unknown;
  /** The hard limit of the property, drawn on the control separately from the recommended band. */
  minimum: number | null;
  maximum: number | null;
  multipleOf: number | null;
  /** The minimum itself is not allowed (the server's `gt`): a value must be above it. */
  exclusiveMinimum?: boolean;
  /** False for a property without `x-ligandry`: shown only with Expert controls on (10.7). */
  annotated: boolean;
  label: string;
  help: string;
  unit: string | null;
  level: Level;
  group: string;
  recommended: { min: number; max: number } | null;
  /** What `Reset` restores. */
  engineDefault: unknown;
  requires: string[];
  visibleIf: string | null;
  /** Ids of the rules the parameter takes part in (`ADG-RUNS-LOW`). */
  warnings: string[];
  costHint: { kind: string; text: string; evidence: Evidence | null } | null;
  honoured: boolean;
  kind: FieldKind;
}

export interface FormPreset {
  id: string;
  title: string;
  values: Record<string, unknown>;
  perLigandS: Range | null;
  evidence: Evidence | null;
  basis: string | null;
  accuracyNote: string | null;
  /** The preset the engine recommends (the one a fresh draft starts with), when its description says so. */
  isDefault?: boolean;
  /** AutoDock-GPU's buckets by free bonds (4.4); null for every other engine. */
  byFreeBonds: { maxFreeBonds: number | null; values: Record<string, unknown>; warn: string | null; evidence: Evidence | null }[] | null;
}

export interface FormRule {
  id: string;
  severity: string;
  fields: string[];
  text: string;
}

export interface NormalizedSchema {
  fields: FormField[];
  groups: { id: string; title: string; order: number }[];
  presets: FormPreset[];
  rules: FormRule[];
  /** Properties the platform sets (maps, device index, output format): listed read-only, never asked. */
  managed: string[];
}

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The namespace of an engine's own copy in the catalogue (`engines.adg.card.what`). */
const CATALOGUE_KEY: Record<string, string> = { 'autodock-gpu': 'adg', gnina: 'gn', 'vina-gpu': 'vg', boltz2: 'b2', dynamicbind: 'db', cellgemma: 'cg' };
export const catalogueKey = (id: string): string => CATALOGUE_KEY[id] ?? id;

const slug = (title: string): string => title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** The title of a group (`Search effort`) through the catalogue, else as the schema wrote it. */
export const groupTitle = (group: string): string => copyCode('engines', 'group', slug(group), undefined, group);

function range(v: unknown): Range | null {
  if (!isPlain(v)) return null;
  const low = num(v.low);
  const high = num(v.high);
  return low !== null && high !== null ? { low, high } : null;
}

function band(v: unknown): { min: number; max: number } | null {
  if (!isPlain(v)) return null;
  const min = num(v.min ?? v.low);
  const max = num(v.max ?? v.high);
  return min !== null && max !== null ? { min, max } : null;
}

const LEVELS: readonly Level[] = ['basic', 'advanced', 'managed', 'expert'];
const KINDS: readonly FieldKind[] = ['file', 'device', 'seed', 'number', 'choice', 'switch', 'text', 'residues'];

function kindOf(type: string, hasEnum: boolean, declared: unknown): FieldKind {
  if (typeof declared === 'string' && (KINDS as readonly string[]).includes(declared)) return declared as FieldKind;
  if (hasEnum) return 'choice';
  if (type === 'boolean') return 'switch';
  if (type === 'integer' || type === 'number') return 'number';
  return 'text';
}

const evidenceOf = (v: unknown): Evidence | null => (['measured_here', 'your_history', 'engine_docs', 'estimate', 'unverified'].includes(v as string) ? (v as Evidence) : null);

/** Presets from `EngineDoc.presets` or `x-ligandry.presets`. Entries that are only ids (no values) are skipped. */
export function normalizePresets(list: unknown): FormPreset[] {
  if (!Array.isArray(list)) return [];
  const out: FormPreset[] = [];
  for (const entry of list) {
    if (!isPlain(entry) || typeof entry.id !== 'string' || !isPlain(entry.values)) continue;
    const buckets = Array.isArray(entry.by_free_bonds)
      ? entry.by_free_bonds.filter(isPlain).map((b) => ({
          maxFreeBonds: num(b.max_free_bonds),
          values: isPlain(b.values) ? b.values : {},
          warn: str(b.warn),
          evidence: evidenceOf(b.evidence),
        }))
      : null;
    out.push({
      id: entry.id,
      title: str(entry.title) ?? str(entry.name) ?? entry.id,
      values: entry.values,
      perLigandS: range(entry.per_ligand_s) ?? range(entry.seconds_per_ligand),
      evidence: evidenceOf(entry.evidence),
      basis: str(entry.basis),
      accuracyNote: str(entry.accuracy_note),
      isDefault: entry.default === true || entry.is_default === true,
      byFreeBonds: buckets,
    });
  }
  return out;
}

/** Reads the schema document of `GET /api/engines/{id}/schema`; also the older wrapper `{ schema, 'x-ligandry' }`. */
export function normalizeSchema(raw: unknown): NormalizedSchema {
  const doc = isPlain(raw) ? raw : {};
  const schema = isPlain(doc.schema) ? doc.schema : doc;
  const root = isPlain(doc['x-ligandry']) ? doc['x-ligandry'] : isPlain(schema['x-ligandry']) ? schema['x-ligandry'] : {};
  const properties = isPlain(schema.properties) ? schema.properties : {};

  const fields: FormField[] = Object.entries(properties).map(([key, value]) => {
    const prop = isPlain(value) ? value : {};
    const x = isPlain(prop['x-ligandry']) ? prop['x-ligandry'] : null;
    const type = str(prop.type) ?? 'string';
    const options = Array.isArray(prop.enum) ? (prop.enum as unknown[]) : null;
    const level = x && (LEVELS as readonly unknown[]).includes(x.level) ? (x.level as Level) : 'expert';
    const cost = x?.cost_hint;
    return {
      key,
      type,
      options,
      schemaDefault: prop.default,
      minimum: num(prop.minimum),
      maximum: num(prop.maximum),
      multipleOf: num(prop.multipleOf),
      annotated: x !== null,
      label: str(x?.label) ?? key,
      help: str(x?.help) ?? '',
      unit: str(x?.unit),
      level,
      group: str(x?.group) ?? 'Other',
      recommended: band(x?.recommended),
      engineDefault: x && 'engine_default' in x ? x.engine_default : prop.default,
      requires: Array.isArray(x?.requires) ? (x.requires as unknown[]).filter((r): r is string => typeof r === 'string') : [],
      visibleIf: str(x?.visible_if),
      warnings: Array.isArray(x?.warnings) ? (x.warnings as unknown[]).filter((r): r is string => typeof r === 'string') : [],
      costHint: isPlain(cost) ? { kind: str(cost.kind) ?? '', text: str(cost.text) ?? '', evidence: evidenceOf(cost.evidence) } : typeof cost === 'string' ? { kind: cost, text: '', evidence: null } : null,
      honoured: x?.honoured !== false,
      kind: kindOf(type, options !== null, x?.kind),
    };
  });

  // Groups: the root's list (objects with an order, or plain titles), else the order the properties first name them.
  const rawGroups = Array.isArray(root.groups) ? root.groups : [];
  let groups = rawGroups
    .map((g, index) => (isPlain(g) ? { id: str(g.id) ?? slug(str(g.title) ?? ''), title: str(g.title) ?? str(g.id) ?? '', order: num(g.order) ?? index } : typeof g === 'string' ? { id: slug(g), title: g, order: index } : null))
    .filter((g): g is { id: string; title: string; order: number } => g !== null);
  if (groups.length === 0) {
    const seen: string[] = [];
    for (const f of fields) if (!seen.includes(f.group)) seen.push(f.group);
    groups = seen.map((title, order) => ({ id: slug(title), title, order }));
  }

  const rules = (Array.isArray(root.rules) ? root.rules : []).filter(isPlain).map((r) => ({
    id: str(r.id) ?? '',
    severity: str(r.severity) ?? 'heads_up',
    fields: Array.isArray(r.fields) ? (r.fields as unknown[]).filter((f): f is string => typeof f === 'string') : [],
    text: str(r.text) ?? '',
  }));

  return {
    fields,
    groups: groups.sort((a, b) => a.order - b.order),
    presets: normalizePresets(root.presets),
    rules,
    managed: Array.isArray(root.managed) ? (root.managed as unknown[]).filter((m): m is string => typeof m === 'string') : [],
  };
}

/** The values every parameter has before anyone chooses: the schema default, else the engine default. Used to evaluate `visible_if`. */
export function defaultValues(schema: NormalizedSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of schema.fields) out[f.key] = f.schemaDefault !== undefined ? f.schemaDefault : f.engineDefault;
  return out;
}

/** How many decimals a number is shown with: those its own bounds and defaults carry. Display only. */
export function decimalsFor(field: Pick<FormField, 'type' | 'engineDefault' | 'schemaDefault' | 'minimum' | 'maximum' | 'recommended' | 'multipleOf'>): number {
  if (field.type === 'integer') return 0;
  const samples = [field.engineDefault, field.schemaDefault, field.minimum, field.maximum, field.recommended?.min, field.recommended?.max, field.multipleOf];
  let most = 0;
  for (const sample of samples) {
    if (typeof sample !== 'number') continue;
    const text = String(sample);
    const dot = text.indexOf('.');
    if (dot >= 0 && !text.includes('e')) most = Math.max(most, text.length - dot - 1);
  }
  return Math.min(4, most || 1);
}
