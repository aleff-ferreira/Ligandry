// Undo and redo of settings (UX_SPEC 4.2 "Ctrl+Z undoes", 4.4 "Reset"): every settings edit of the wizard is a merge patch of the
// draft, so its inverse is a merge patch too: for each key it touched, the value the draft had before (or `null` to delete a key
// that did not exist). Pure functions; the store keeps the stacks. Nothing here decides anything about chemistry (L2, L11).
import { applyMergePatch, composePatches, deepEqual, isEmptyPatch, isPlain, type Plain } from './patch';

/** The Draft part an edit touched, for labelling and for the per-step lists. */
export interface PatchMeta {
  /** Names the setting (`engines:autodock-gpu:nrun`): edits to the same setting within the coalescing window become one step of history. */
  setting?: string;
  /** What an Undo or Redo says it undoes: `Search repetitions (runs): 50 to 80`. Without one, the edit is not recorded. */
  label?: string;
  /** The step the setting belongs to. */
  step?: string;
}

export interface HistoryEntry {
  id: number;
  label: string;
  setting: string | null;
  step: string | null;
  /** The patch as made. */
  forward: Plain;
  /** The patch that puts the draft back as it was before it. */
  inverse: Plain;
  at: number;
}

export interface HistoryState {
  past: HistoryEntry[];
  future: HistoryEntry[];
}

export const EMPTY_HISTORY: HistoryState = { past: [], future: [] };

/** Edits to the same setting this close together (typing digits, dragging a slider) are one step of history. */
export const COALESCE_MS = 1200;
/** The deepest the history goes: older steps are forgotten. */
export const HISTORY_LIMIT = 100;

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * The merge patch that undoes `delta` on `before`. Objects recurse (a merge patch merges them); a scalar or an array that `delta`
 * replaces is put back whole; a key that did not exist is deleted with `null`.
 */
export function inversePatch(before: unknown, delta: Plain): Plain {
  const base = isPlain(before) ? before : {};
  const out: Plain = {};
  for (const [key, value] of Object.entries(delta)) {
    const was = base[key];
    if (isPlain(value) && isPlain(was)) {
      const inner = inversePatch(was, value);
      if (!isEmptyPatch(inner)) out[key] = inner;
    } else if (was === undefined) {
      out[key] = null;
    } else {
      out[key] = clone(was);
    }
  }
  return out;
}

/** True when applying `delta` to `doc` would change nothing. */
export function isNoop(doc: unknown, delta: Plain): boolean {
  return deepEqual(doc, applyMergePatch(doc, delta));
}

/** Records an edit. Edits to the same setting within the window merge: the earliest inverse is kept, the latest forward wins. */
export function record(history: HistoryState, entry: Omit<HistoryEntry, 'id'>, nextId: number): HistoryState {
  const last = history.past[history.past.length - 1];
  if (last && entry.setting !== null && last.setting === entry.setting && entry.at - last.at <= COALESCE_MS) {
    const merged: HistoryEntry = {
      ...last,
      label: entry.label,
      forward: composePatches(last.forward, entry.forward),
      // The earliest state is what Undo restores; keys only the later edit touched keep its inverse.
      inverse: composePatches(entry.inverse, last.inverse),
      at: entry.at,
    };
    return { past: [...history.past.slice(0, -1), merged], future: [] };
  }
  const past = [...history.past, { ...entry, id: nextId }];
  return { past: past.length > HISTORY_LIMIT ? past.slice(past.length - HISTORY_LIMIT) : past, future: [] };
}

/** Takes the last step off the past. The caller applies `entry.inverse` and keeps the step for Redo. */
export function takeUndo(history: HistoryState): { entry: HistoryEntry; next: HistoryState } | null {
  const entry = history.past[history.past.length - 1];
  if (!entry) return null;
  return { entry, next: { past: history.past.slice(0, -1), future: [entry, ...history.future] } };
}

/** Takes the next step off the future. The caller applies `entry.forward`. */
export function takeRedo(history: HistoryState): { entry: HistoryEntry; next: HistoryState } | null {
  const entry = history.future[0];
  if (!entry) return null;
  return { entry, next: { past: [...history.past, entry], future: history.future.slice(1) } };
}
