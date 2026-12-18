// The edits of an engine's entry in the draft, as pure functions (UX_SPEC 4.4). They live here, not in the page, because the
// settings tray resets an engine's values from any step, and a page's code may not be imported by another (10.3 rule 4).
import type { Draft, EngineDoc } from '../api';
import type { FormPreset } from '../form';
import type { Plain } from './patch';

export type DraftEngine = Draft['engines'][number];

/** A server can permit an explicit choice while still asking for a diagnostic.
 * Older servers only exposed readiness. Keep their conservative behaviour. */
export function canSelectEngine(doc: EngineDoc): boolean {
  if (doc.usable === false) return false;
  if (doc.state === 'ready' || doc.state === undefined) return doc.installed;
  return doc.usable === true && doc.installed && (doc.state === 'check_again' || doc.state === 'update_available');
}

/** An engine entry in the draft is in use unless it says `use: false`. */
export const isUsed = (entry: Pick<DraftEngine, 'use'> | undefined | null): boolean => Boolean(entry) && entry?.use !== false;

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
