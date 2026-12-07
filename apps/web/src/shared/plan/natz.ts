// The AutoDock4Zn NA-TZ retype as the planning side knows it (API_CONTRACT 5.9a): what the draft answered (`molecules.retype_rule`, `molecules.retype`), what the Plan
// resolved from it (`plan.na_tz.retype`), and the edit that takes the answer back. Pure functions of the two documents; nothing here decides which atom is retyped:
// that is the server's list (`na_tz.molecules[].atoms[].recommended`) and the person's choice (L2, L11).
import type { Draft, Plan } from '../api';
import { formatCount } from '../lib';
import { copy } from '../messages';
import { isPlain, type Plain } from './patch';

export interface RetypeState {
  /** Atoms the Plan retypes: the server resolves the answer against the prepared files. */
  atoms: number;
  /** Molecules those atoms belong to. */
  molecules: number;
  rule: 'recommended' | null;
  /** The draft holds an answer (the rule, or atoms of some molecule), whether or not the Plan has resolved it yet or could. */
  answered: boolean;
  /** Molecules the draft's own answer names atoms of. */
  chosen: number;
}

/** The draft's answer next to what the Plan made of it. */
export function retypeState(plan: Plan | null | undefined, draft: Draft | null | undefined): RetypeState {
  const resolved = plan?.na_tz?.retype;
  const answer = draft?.molecules;
  const rule = (resolved?.rule ?? answer?.retype_rule ?? null) === 'recommended' ? 'recommended' : null;
  const chosen = Object.values(answer?.retype ?? {}).filter((serials) => Array.isArray(serials) && serials.length > 0).length;
  const atoms = resolved?.atoms ?? 0;
  return { atoms, molecules: resolved?.molecules ?? 0, rule, chosen, answered: rule !== null || chosen > 0 || atoms > 0 };
}

/**
 * The answer in words, for the state of the panel and for the settings tray. Only what the Plan resolved is said to be retyped: an answer the draft holds that the
 * Plan has not applied (it is still computing, or the answer names an atom the file does not have) is said to be saved, not applied.
 */
export function retypeText(state: RetypeState): string {
  if (state.atoms > 0) return copy('plan.na_tz.state_retyped', { count: state.atoms, n: formatCount(state.atoms) });
  if (state.answered) return copy('plan.na_tz.state_waiting');
  return copy('plan.na_tz.state_none');
}

/**
 * The edit that takes the answer back, the rule and the atoms: a merge patch, where `null` deletes a key (and a key the draft never had is nothing). The
 * Plan then lists the atoms as typed NA again, and `ADG-NA-TZ` offers the fixes anew.
 */
export const RETYPE_UNDO: Plain = { molecules: { retype: null, retype_rule: null } };

/** True when taking the answer back would change the draft. */
export function hasRetypeAnswer(draft: Draft | null | undefined): boolean {
  const molecules = draft?.molecules as unknown;
  if (!isPlain(molecules)) return false;
  const retype = molecules.retype;
  return molecules.retype_rule === 'recommended' || (isPlain(retype) && Object.keys(retype).length > 0);
}
