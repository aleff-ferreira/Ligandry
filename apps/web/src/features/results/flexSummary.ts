// The flexibility summary of one results row (UX_SPEC 5.10), read from the row's `flex` document.
//
// The real server (ligandry/results.py) answers `flex` as { mode, free_bonds: <number>, rdkit: <number>, engine_confirmed: { <engine>: { value, basis } }, ... }
// while the generated FlexSummary contract, and the fake API the interface was first built against, spell the same facts
// { free: <number>, rdkit_strict, engine_confirmed: <number>, label } and a `free_bonds` that is a Figure. Reading only the second shape
// printed "Free bonds: not known yet" on every row of every real screen (found in the MMP-1 audit of 25 November 2026, where the very same
// page drew the free-bond scatter from the same numbers). Every shape is read here, in one place, and a number the server did not send stays null.
import type { FlexSummary } from '../../shared/chem';

type Figureish = { value?: number | null } | null | undefined;

/** The `flex` document of a results row, as either side of the contract writes it. */
export interface RawFlex {
  mode?: FlexSummary['mode'];
  /** The contract's name for the count. */
  free?: number | null;
  /** The real server's name for the count: a plain number; the fake API's: a Figure. */
  free_bonds?: number | Figureish;
  rdkit_strict?: number | null;
  /** The real server's name for the same fact. */
  rdkit?: number | null;
  frozen_by_user?: number;
  /** A number (contract) or the per-engine map the server writes. */
  engine_confirmed?: unknown;
  /** The contract's three words, or the real server's `audit`: the count was written by Ligandry's own audit before docking. */
  basis?: FlexSummary['basis'] | 'audit';
  flags?: string[];
  options_hash?: string | null;
  label?: string;
}

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The count of free bonds, whichever way the row spells it; null when no number was sent. */
export function freeBondsOf(flex: RawFlex | null | undefined): number | null {
  if (!flex) return null;
  const direct = finite(flex.free);
  if (direct !== null) return direct;
  const bonds = flex.free_bonds;
  if (typeof bonds === 'number') return finite(bonds);
  return finite(bonds?.value);
}

/** The count the engine itself reported: a number, or the first engine's `{ value }` of the server's per-engine map. */
export function engineConfirmedOf(flex: RawFlex | null | undefined): number | null {
  const confirmed = flex?.engine_confirmed;
  if (typeof confirmed === 'number') return finite(confirmed);
  if (confirmed && typeof confirmed === 'object') {
    const first = Object.values(confirmed as Record<string, { value?: unknown }>)[0];
    return finite(first?.value);
  }
  return null;
}

/** `audit` is confirmed when the engine reported a count of its own and estimated when it did not (U11: an unreported count says so). */
function basisOf(flex: RawFlex, confirmed: number | null): FlexSummary['basis'] {
  if (flex.basis === 'engine' || flex.basis === 'estimated' || flex.basis === 'n/a') return flex.basis;
  return flex.basis === 'audit' ? (confirmed !== null ? 'engine' : 'estimated') : 'engine';
}

/** The summary the badge prints, or null when the row says nothing about how the molecule moves. */
export function flexSummaryOf(flex: RawFlex | null | undefined, rowFlags: readonly string[] = []): FlexSummary | null {
  if (!flex?.mode) return null;
  const confirmed = engineConfirmedOf(flex);
  return {
    mode: flex.mode,
    free: freeBondsOf(flex),
    rdkit_strict: finite(flex.rdkit_strict) ?? finite(flex.rdkit),
    frozen_by_user: flex.frozen_by_user ?? 0,
    engine_confirmed: confirmed,
    basis: basisOf(flex, confirmed),
    flags: (flex.flags ?? rowFlags) as FlexSummary['flags'],
    options_hash: flex.options_hash ?? null,
    label: flex.label ?? '',
  };
}
