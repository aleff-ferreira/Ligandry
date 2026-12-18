// What NEW.ENGINES knows about an engine, as pure functions over the documents the server sent (UX_SPEC 4.4). Nothing here holds
// an engine limit, a parameter label, a preset or a default: those arrive in `GET /api/engines`, in the engine's schema and in
// the Plan (L2, AC-NEW.ENGINES-02). What lives here is how those documents combine on one card.
import { queryOptions } from '@tanstack/react-query';
import type { Draft, EngineDoc, Plan } from '../../../shared/api';
import { api, keys, STALE, unwrap } from '../../../shared/api';
import type { FormPreset } from '../../../shared/form';
import { copyCode } from '../../../shared/messages';
import { canSelectEngine, deepEqual, defaultPresetOf, editEngine, isUsed, readEffectiveParams, textOrCopy, type DraftEngine, type Plain } from '../../../shared/plan';
import { ENGINE_KEY } from '../../../shared/ui';

export type { DraftEngine };
// The edits live in shared/plan (the settings tray resets values from any step); the page keeps importing them from here.
export { applyCustom, applyPreset, editAllEngines, editEngine, isUsed } from '../../../shared/plan';
export type PlanEngine = Plan['engines'][number];

// The namespace of an engine's own copy in the catalogue (`engines.adg.card.what`) is read by the settings tray too, so it lives in shared/form.
export { catalogueKey } from '../../../shared/form';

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

/** Only ready engines are recommended by default. Explicit choices use canSelectEngine. */
export const isReady = (doc: EngineDoc): boolean => canSelectEngine(doc) && (doc.state === 'ready' || doc.state === undefined);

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

/**
 * An engine's presets with the one it recommends first (the one its description marks, else Balanced): an entry the draft does not list yet starts with
 * the first preset it is given, and the first of an engine's own list is Fast triage, which is not what a fresh draft starts with.
 */
export function recommendedFirst(presets: readonly FormPreset[]): FormPreset[] {
  const recommended = defaultPresetOf(presets);
  return recommended ? [recommended, ...presets.filter((p) => p !== recommended)] : [...presets];
}

/**
 * `Use this` of the margin note: the engines in use become exactly the ready ones. An entry the draft has is switched; a ready engine it does not list
 * yet (a new draft lists none) is added the way switching its card on adds it, with the preset the other engines use, else the one the engine
 * recommends. The array is sent whole: a merge patch cannot address one element.
 */
export function readyEnginesChange(draft: Draft, readyIds: readonly string[], presetsOf: (id: string) => readonly FormPreset[] = () => []): Plain {
  let next: Draft = { ...draft, engines: (draft.engines ?? []).map((e) => ({ ...e, use: readyIds.includes(e.id) })) };
  for (const id of readyIds) {
    if (!next.engines.some((e) => e.id === id)) next = { ...next, engines: editEngine(next, id, (e) => e, recommendedFirst(presetsOf(id))).engines as Draft['engines'] };
  }
  return { engines: next.engines };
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
