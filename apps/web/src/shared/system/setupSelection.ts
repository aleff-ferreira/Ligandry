// What the person chose across the Setup steps (UX_SPEC 3.6): the goal card, the parts added and left out, the install
// folder and the two optional boxes. It lives with the system components because Engines re-opens the same Setup flow
// ("Add engines", 3.6) and has to hand it a part to add. It is a per-tab convenience in sessionStorage (10.5), read through
// `useSyncExternalStore`; the server resolves it into the one plan (L11), so this holds choices, never rules.
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { storageGet, storageSet } from '../lib';

const KEY = 'ligandry.setup.selection';
const RECORD_KEY = 'ligandry.setup.record';

const selectionSchema = z.object({
  profile: z.string().nullable(),
  with: z.array(z.string()),
  without: z.array(z.string()),
  defer: z.array(z.string()),
  prefix: z.string().nullable(),
  options: z.object({ link_command: z.boolean(), app_menu: z.boolean(), use_own_micromamba: z.boolean() }),
  /** The state ids the person acted on (`S05`: continued without GNINA), kept for the record. */
  acknowledged: z.array(z.string()),
});
export type SetupSelection = z.infer<typeof selectionSchema>;

/** The defaults of the optional boxes are the specification's (3.6 Review, 4.8): command link on, app menu off, own micromamba on. */
export const EMPTY_SELECTION: SetupSelection = {
  profile: null,
  with: [],
  without: [],
  defer: [],
  prefix: null,
  options: { link_command: true, app_menu: false, use_own_micromamba: true },
  acknowledged: [],
};

let memory: SetupSelection | null = null;
const listeners = new Set<() => void>();

function load(): SetupSelection {
  if (memory === null) memory = storageGet(KEY, selectionSchema, 'session') ?? EMPTY_SELECTION;
  return memory;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSelection(): SetupSelection {
  return load();
}

export function updateSelection(patch: Partial<SetupSelection> | ((current: SetupSelection) => Partial<SetupSelection>)): SetupSelection {
  const current = load();
  const next = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) };
  memory = next;
  storageSet(KEY, next, 'session');
  listeners.forEach((l) => l());
  return next;
}

export function resetSelection(): void {
  memory = EMPTY_SELECTION;
  storageSet(KEY, EMPTY_SELECTION, 'session');
  listeners.forEach((l) => l());
}

export function useSetupSelection(): SetupSelection {
  return useSyncExternalStore(subscribe, load, load);
}

/** The request body of `POST /api/install/plan` (API_CONTRACT 4.8) for a selection. */
export function planBody(selection: SetupSelection) {
  return {
    profile: selection.profile,
    with: selection.with,
    without: selection.without,
    defer: selection.defer,
    prefix: selection.prefix,
    options: selection.options,
  };
}

/** Add an id to a list once. */
export function withId(list: readonly string[], id: string): string[] {
  return list.includes(id) ? [...list] : [...list, id];
}
export function withoutId(list: readonly string[], id: string): string[] {
  return list.filter((x) => x !== id);
}

/** Ticking a part: it joins `with` and leaves `without`. Unticking: the other way round. The server resolves what it needs. */
export function toggleSelection(selection: SetupSelection, id: string, on: boolean): Pick<SetupSelection, 'with' | 'without'> {
  return on ? { with: withId(selection.with, id), without: withoutId(selection.without, id) } : { with: withoutId(selection.with, id), without: withId(selection.without, id) };
}

// ---- what the install left behind, for the Done screen (3.6 Done) ---------------------------------------------------------------
const recordSchema = z.object({
  planned: z.array(z.string()),
  options: z.object({ link_command: z.boolean(), app_menu: z.boolean(), use_own_micromamba: z.boolean() }).nullable(),
  prefix: z.string().nullable(),
  install_id: z.string().nullable(),
  result: z.enum(['success', 'partial', 'failed', 'cancelled']).nullable(),
  installed: z.array(z.string()),
  failed: z.array(z.string()),
  log_path: z.string().nullable(),
  lock_path: z.string().nullable(),
  command: z.string().nullable(),
});
export type SetupRecord = z.infer<typeof recordSchema>;

export const EMPTY_RECORD: SetupRecord = { planned: [], options: null, prefix: null, install_id: null, result: null, installed: [], failed: [], log_path: null, lock_path: null, command: null };

export function readRecord(): SetupRecord {
  return storageGet(RECORD_KEY, recordSchema, 'session') ?? EMPTY_RECORD;
}

export function writeRecord(patch: Partial<SetupRecord>): SetupRecord {
  const next = { ...readRecord(), ...patch };
  storageSet(RECORD_KEY, next, 'session');
  return next;
}

// ---- a fix the server named for the plan (S16 'Install a smaller set') ------------------------------------------------------------
export interface SelectionPatch {
  op: 'add' | 'remove' | 'replace';
  path: string;
  value?: unknown;
}

/**
 * Applies the JSON patch of a `Fix` to the plan request (`/with/-`, `/without/-`, `/defer/-`, `/prefix`, `/profile`).
 * The server named the change; this only carries it out on the choices the person already made.
 */
export function applySelectionPatch(selection: SetupSelection, patch: SelectionPatch[]): Partial<SetupSelection> {
  const next: SetupSelection = { ...selection, with: [...selection.with], without: [...selection.without], defer: [...selection.defer] };
  for (const step of patch) {
    const [, field, rest] = step.path.split('/');
    if (field === 'with' || field === 'without' || field === 'defer') {
      const list = next[field];
      if (step.op === 'add' && typeof step.value === 'string' && !list.includes(step.value)) list.push(step.value);
      if (step.op === 'remove' && rest !== undefined) list.splice(Number(rest), 1);
    } else if ((field === 'prefix' || field === 'profile') && (step.op === 'replace' || step.op === 'add')) {
      next[field] = typeof step.value === 'string' ? step.value : null;
    }
  }
  return { with: next.with, without: next.without, defer: next.defer, prefix: next.prefix, profile: next.profile };
}
