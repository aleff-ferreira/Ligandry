// The Figure: the unit of every number (UX_SPEC 8.12, 11.4). The API sends the state; the page never infers it.
import type { Direction, Range, Unit } from '../units';

export type Evidence = 'measured_here' | 'your_history' | 'engine_docs' | 'estimate' | 'unverified';

export type FigureState = 'value' | 'zero' | 'estimated' | 'missing' | 'not_applicable' | 'nonfinite' | 'pending' | 'failed';

export const FIGURE_STATES: readonly FigureState[] = [
  'value',
  'zero',
  'estimated',
  'missing',
  'not_applicable',
  'nonfinite',
  'pending',
  'failed',
];

export interface Figure {
  state: FigureState;
  value?: number;
  unit?: Unit | string;
  direction?: Direction;
  /** For missing, not_applicable, pending and failed: the reason or what is awaited, in the server's words. */
  reason?: string;
  /** What the engine wrote, for nonfinite and failed. */
  raw?: string;
  uncertainty?: Range;
  evidence?: Evidence;
  /** Where the number comes from: a DLG line, a plan hash, a measurement. Required (L3). */
  basis: string;
}

/** The five parts of a provenance popover (6.4), loaded on demand from `explain?field=`. */
export interface ProvenanceParts {
  what: string;
  how: string;
  how_sure: string;
  compare: string;
  source: string;
  record_ref?: string;
}
