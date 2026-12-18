// The arithmetic of the profile chart and the contact map (no React, no DOM): which positions get a tick, where a secondary-structure strip changes,
// which stretches of a profile stand out, and how a contact list becomes a grid. The chart files only draw what is computed here.
import { niceStep } from '../charts';

export interface ProfilePoint {
  /** `A24`: what the position is called on the axis and in the table. */
  label: string;
  /** `GLU`. */
  name: string;
  value: number | null;
  /** One letter of the secondary structure: H helix, E strand, anything else coil. */
  ss?: string | null;
}

/** A stretch of positions, from the first to the last (both included), that the page wants to point at. */
export interface ProfileBand {
  from: number;
  to: number;
  label: string;
}

/** The indices that get a label on the x axis: about one per `labelWidth` pixels, at a round step, starting at the first position. */
export function indexTicks(count: number, width: number, labelWidth = 52): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const slots = Math.max(2, Math.floor(width / labelWidth));
  const step = Math.max(1, Math.round(niceStep(count - 1, slots)));
  const out: number[] = [];
  for (let i = 0; i < count; i += step) out.push(i);
  return out;
}

export type SsClass = 'H' | 'E' | 'C';

export interface SsRun {
  from: number;
  to: number;
  kind: SsClass;
}

/** A secondary-structure string as runs of one class: helix (H), strand (E), and everything else as coil. */
export function ssRuns(ss: readonly (string | null | undefined)[]): SsRun[] {
  const out: SsRun[] = [];
  ss.forEach((letter, i) => {
    const kind: SsClass = letter === 'H' || letter === 'E' ? letter : 'C';
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.to = i;
    else out.push({ from: i, to: i, kind });
  });
  return out;
}

/** The stretches where the value is at or above `cut`, with runs separated by `join` or fewer positions merged. */
export function stretchesAbove(values: readonly (number | null)[], cut: number, join = 1): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  values.forEach((v, i) => {
    if (v === null || !(v >= cut)) return;
    const last = out[out.length - 1];
    if (last && i - last.to <= join + 1) last.to = i;
    else out.push({ from: i, to: i });
  });
  return out;
}

/** The index nearest to a pixel position on an axis that spreads `count` positions over [left, left + span]. */
export function indexAt(pixel: number, left: number, span: number, count: number): number {
  if (count <= 1 || !(span > 0)) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(((pixel - left) / span) * (count - 1))));
}

// ---- contacts -----------------------------------------------------------------------------------------------------------------
/** A contact held in at least this share of the models is held; one below it is lost (if the input had it) or only seen now (if it did not). */
export const HELD_FRACTION = 0.5;

export type ContactClass = 'kept' | 'lost' | 'gained';

/** `[i, j, frequency, in_input]` with i < j, as the worker writes them. */
export type ContactPair = readonly [number, number, number, number];

export function classify(pair: ContactPair): ContactClass {
  const [, , frequency, inInput] = pair;
  if (inInput) return frequency >= HELD_FRACTION ? 'kept' : 'lost';
  return 'gained';
}

export interface ContactCounts {
  /** The pairs that touch in the input structure. */
  native: number;
  kept: number;
  lost: number;
  /** Not in the input and held in at least `HELD_FRACTION` of the models. */
  gained: number;
}

export function countContacts(pairs: readonly ContactPair[]): ContactCounts {
  const out: ContactCounts = { native: 0, kept: 0, lost: 0, gained: 0 };
  for (const pair of pairs) {
    if (pair[3]) out.native += 1;
    const kind = classify(pair);
    if (kind === 'kept') out.kept += 1;
    else if (kind === 'lost') out.lost += 1;
    else if (pair[2] >= HELD_FRACTION) out.gained += 1;
  }
  return out;
}

export interface ContactCell {
  /** The cell's column and row, from 0, in a grid of `size` by `size`. */
  col: number;
  row: number;
  /** The largest frequency of the pairs in the cell. */
  frequency: number;
  kind: ContactClass;
  /** How many pairs the cell holds (more than one when positions are grouped). */
  pairs: number;
}

export interface ContactGrid {
  /** Cells per side. */
  size: number;
  /** Positions per cell, per side. */
  per: number;
  cells: ContactCell[];
}

/** The pairs as a grid with at most `maxSide` cells a side: positions are grouped when there are more, and a cell keeps its strongest pair. */
export function contactGrid(pairs: readonly ContactPair[], positions: number, maxSide: number): ContactGrid {
  const side = Math.max(1, Math.min(positions, maxSide));
  const per = Math.max(1, Math.ceil(positions / side));
  const size = Math.max(1, Math.ceil(positions / per));
  const cells = new Map<number, ContactCell>();
  const rank: Record<ContactClass, number> = { lost: 3, gained: 2, kept: 1 };
  for (const pair of pairs) {
    const col = Math.floor(pair[0] / per);
    const row = Math.floor(pair[1] / per);
    const key = row * size + col;
    const kind = classify(pair);
    const known = cells.get(key);
    if (!known) cells.set(key, { col, row, frequency: pair[2], kind, pairs: 1 });
    else {
      known.pairs += 1;
      known.frequency = Math.max(known.frequency, pair[2]);
      // A cell that holds a lost native contact says so before it says anything else: that is the one a reader looks for.
      if (rank[kind] > rank[known.kind]) known.kind = kind;
    }
  }
  return { size, per, cells: [...cells.values()] };
}
