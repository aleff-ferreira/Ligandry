// Units and directions (UX_SPEC 0.6, 8.11, 11.1 rule 4). Types only; formatting lives in shared/lib/format.ts.

export type Unit =
  | 'kcal/mol'
  | 'Å'
  | 'nM'
  | 'µM'
  | 'mM'
  | 's'
  | 'min'
  | 'h'
  | 'MB'
  | 'GB'
  | 'bytes'
  | 'percent'
  | 'points'
  | 'molecules'
  | 'free bonds'
  | 'atoms'
  | 'degrees'
  | '';

export type Direction = 'lower_better' | 'higher_better';

/** A closed numeric range, as the server sends estimates (seconds, kcal/mol, ranks). */
export interface Range {
  low: number;
  high: number;
}

/** Non-finite numbers travel as this object, never as NaN (11.1 rule 5). */
export interface NonFinite {
  nonfinite: 'nan' | 'inf' | '-inf';
}

export type Numeric = number | NonFinite;

export const isNonFinite = (value: unknown): value is NonFinite =>
  typeof value === 'object' && value !== null && 'nonfinite' in value;
