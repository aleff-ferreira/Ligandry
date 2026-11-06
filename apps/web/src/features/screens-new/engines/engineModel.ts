// What NEW.ENGINES knows about an engine, as pure functions over the documents the server sent (UX_SPEC 4.4). Nothing here holds
// an engine limit, a parameter label, a preset or a default: those arrive in `GET /api/engines`, in the engine's schema and in
// the Plan (L2, AC-NEW.ENGINES-02). What lives here is how those documents combine on one card.
import { queryOptions } from '@tanstack/react-query';
import type { Draft, EngineDoc, Plan } from '../../../shared/api';
import { api, keys, STALE, unwrap } from '../../../shared/api';
import type { FormPreset } from '../../../shared/form';
import { copyCode } from '../../../shared/messages';
import { deepEqual, readEffectiveParams, textOrCopy, type Plain } from '../../../shared/plan';
import { ENGINE_KEY } from '../../../shared/ui';

export type DraftEngine = Draft['engines'][number];
export type PlanEngine = Plan['engines'][number];

/** The namespace of an engine's own copy in the catalogue (`engines.adg.card.what`). */
const CATALOGUE_KEY: Record<string, string> = { 'autodock-gpu': 'adg', gnina: 'gn', 'vina-gpu': 'vg', boltz2: 'b2', dynamicbind: 'db' };
export const catalogueKey = (id: string): string => CATALOGUE_KEY[id] ?? id;

const TOKEN_ORDER = ['ad', 'gn', 'vg', 'b2', 'db'];

/** The fixed order of 4.4 (AutoDock-GPU, GNINA, Vina-GPU, Boltz-2, DynamicBind); an engine registered by a test goes last. */
export function sortEngines<T extends { id: string }>(list: readonly T[]): T[] {
  const rank = (id: string) => {
    const key = ENGINE_KEY[id];
    const at = key ? TOKEN_ORDER.indexOf(key) : -1;
    return at < 0 ? TOKEN_ORDER.length : at;
  };
  return [...list].sort((a, b) => rank(a.id) - rank(b.id));
}

// ---- the description of an engine ------------------------------------------------------------------------------------------------------

/** An engine entry in the draft is in use unless it says `use: false`. */
export const isUsed = (entry: Pick<DraftEngine, 'use'> | undefined | null): boolean => Boolean(entry) && entry?.use !== false;

export const isReady = (doc: EngineDoc): boolean => doc.state === 'ready' || (doc.state === undefined && doc.installed);

/** The engine's own words for one line of its card: the final copy from the description, or its catalogue id read through the catalogue. */
export function cardText(doc: EngineDoc, line: 'what' | 'protein' | 'molecule' | 'score' | 'reads', params?: Record<string, string | number>): string {
  const card = doc.card as Record<string, string | undefined> | undefined;
  const direct = card?.[line];
  if (direct) return textOrCopy(direct, params);
  if (line === 'protein') return textOrCopy(doc.protein?.sentence ?? (doc.protein as unknown as string | undefined), params);
  if (line === 'molecule') return textOrCopy(doc.molecule?.sentence ?? (doc.molecule as unknown as string | undefined), params);
  return '';
}

/** A block the server gives as `{ code, reason }`, or as an empty list when nothing blocks the engine. */
export function blockedOf(doc: EngineDoc): { code: string; reason: string } | null {
  const blocked = doc.blocked as unknown;
  if (blocked && !Array.isArray(blocked) && typeof (blocked as { reason?: unknown }).reason === 'string') return blocked as { code: string; reason: string };
  return null;
}

export const stateWord = (state: string | undefined): string => copyCode('engines', 'state', state === 'update_available' ? 'update' : (state ?? 'unknown'), undefined, state ?? '');

// ---- presets and the Custom diff (4.4: any edit turns the chip to Custom, with a diff against the last preset) ----------------------

export interface PresetState {
  /** The chip: a preset id, or `custom`. */
  chip: string;
  /** The preset the values are compared with (the last one chosen), if any. */
  base: string | null;
  diff: { key: string; preset: unknown; value: unknown }[];
}

/**
 * The chip for an engine: the preset the draft names, unless a value has stopped deep-equalling it (10.7), and the
 * difference. When the Plan is current the server's own answer wins.
 */
export function presetState(draftEngine: DraftEngine | undefined, presets: readonly FormPreset[], planEngine: PlanEngine | undefined, planCurrent: boolean): PresetState {
  if (planCurrent && planEngine?.preset) {
    const id = planEngine.preset.id;
    const draftBase = draftEngine?.preset && draftEngine.preset !== 'custom' ? draftEngine.preset : null;
    return { chip: id, base: id === 'custom' ? draftBase : id, diff: planEngine.preset.diff ?? [] };
  }
  const chosen = draftEngine?.preset ?? null;
  const base = presets.find((p) => p.id === chosen);
  if (!draftEngine || !chosen) return { chip: 'custom', base: null, diff: [] };
  if (chosen === 'custom' || !base) return { chip: 'custom', base: null, diff: [] };
  const params = (draftEngine.params ?? {}) as Plain;
  const diff = Object.entries(params)
    .filter(([key, value]) => !deepEqual(base.values[key], value))
    .map(([key, value]) => ({ key, preset: base.values[key], value }));
  return { chip: diff.length > 0 ? 'custom' : chosen, base: chosen, diff };
}

/** Choosing a preset applies its values: whatever the person had set for the keys the preset sets is replaced; their other settings stay. */
export function applyPreset(entry: DraftEngine, preset: FormPreset | null, id: string): DraftEngine {
  const params = { ...((entry.params ?? {}) as Plain) };
  if (preset) for (const key of Object.keys(preset.values)) delete params[key];
  return { ...entry, preset: id as DraftEngine['preset'], params };
}

/** Choosing Custom keeps every value as it is now, so that nothing changes but the label. */
export function applyCustom(entry: DraftEngine, current: Plain): DraftEngine {
  return { ...entry, preset: 'custom', params: { ...((entry.params ?? {}) as Plain), ...current } };
}

// ---- values on screen -------------------------------------------------------------------------------------------------------------------

/**
 * What the controls of an engine show: the schema's defaults, then the preset's values, then what the Plan reports as in
 * effect when it is current, then what the person set (which is always the freshest).
 */
export function effectiveValues(defaults: Plain, preset: FormPreset | null, planEngine: PlanEngine | undefined, planCurrent: boolean, params: Plain): Plain {
  const fromPlan: Plain = {};
  if (planCurrent && planEngine) for (const entry of readEffectiveParams(planEngine)) fromPlan[entry.key] = entry.value;
  return { ...defaults, ...(preset?.values ?? {}), ...fromPlan, ...params };
}

/** The seed in force for the screen: the person's, else the one the Plan drew. */
export function seedOf(draftEngines: readonly DraftEngine[], planEngines: readonly PlanEngine[]): { value: number | null; given: boolean } {
  const used = draftEngines.filter(isUsed);
  const given = used.find((e) => (e.seeds ?? []).length > 0)?.seeds[0];
  if (given !== undefined) return { value: given, given: true };
  const planned = planEngines.find((e) => e.use !== false && (e.seeds ?? []).length > 0)?.seeds[0];
  return { value: planned ?? null, given: false };
}

// ---- edits of the draft --------------------------------------------------------------------------------------------------------------------

/** An engine the draft does not list yet gets the preset the other engines use, if this engine has it; the server fills the rest. */
function newEntry(id: string, draftEngines: readonly DraftEngine[], presets: readonly FormPreset[]): DraftEngine {
  const fromOthers = draftEngines.map((e) => e.preset).find((p) => p !== 'custom' && presets.some((x) => x.id === p));
  const preset = (fromOthers ?? presets[0]?.id ?? 'custom') as DraftEngine['preset'];
  return { id, use: true, preset, params: {}, workers: null, batch_size: null, timeout_s: null, device: null, seeds: [], replicates: 1 };
}

/** The change to the draft that edits one engine's entry (adding it when the draft has none). The array is sent whole: a merge patch cannot address one element. */
export function editEngine(draft: Draft, id: string, mutate: (entry: DraftEngine) => DraftEngine, presets: readonly FormPreset[] = []): Plain {
  const list = draft.engines ?? [];
  const exists = list.some((e) => e.id === id);
  const next = exists ? list.map((e) => (e.id === id ? mutate(e) : e)) : [...list, mutate(newEntry(id, list, presets))];
  return { engines: next };
}

/** The change that writes one thing to every engine entry (the seed, the replicates, the device). */
export function editAllEngines(draft: Draft, mutate: (entry: DraftEngine) => DraftEngine, only?: (entry: DraftEngine) => boolean): Plain {
  return { engines: (draft.engines ?? []).map((e) => (!only || only(e) ? mutate(e) : e)) };
}

// ---- the hardware ------------------------------------------------------------------------------------------------------------------------

export interface Device {
  id: string;
  name: string;
  freeMb: number | null;
  totalMb: number;
  allowed: boolean;
}

/** `GET /api/devices` as the contract has it (`devices`), and as the fixtures of the fake API have it (`gpus`). */
export function readDevices(raw: unknown): Device[] {
  const doc = (raw ?? {}) as { devices?: unknown; gpus?: unknown };
  const list = Array.isArray(doc.devices) ? doc.devices : Array.isArray(doc.gpus) ? doc.gpus : [];
  return list
    .filter((d): d is Record<string, unknown> => typeof d === 'object' && d !== null)
    .map((d) => ({
      id: String(d.id ?? ''),
      name: String(d.name ?? d.id ?? ''),
      freeMb: typeof d.memory_free_mb === 'number' ? d.memory_free_mb : null,
      totalMb: typeof d.memory_mb === 'number' ? d.memory_mb : typeof d.memory_total_mb === 'number' ? d.memory_total_mb : 0,
      allowed: d.allowed !== false,
    }))
    .filter((d) => d.id !== '');
}

export const devicesQuery = () =>
  queryOptions({
    queryKey: [...keys.all, 'devices'] as const,
    queryFn: async () => unwrap(await api.GET('/api/devices')) as unknown,
    staleTime: STALE.system,
  });

/** An argument vector as one command line for a person to read and copy; arguments with spaces or shell characters are quoted. */
export function shellJoin(argv: readonly string[]): string {
  return argv.map((a) => (/^[A-Za-z0-9_./:=,@%+-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}
