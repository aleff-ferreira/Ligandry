// Scores (UX_SPEC 6.3, 11.1 rule 5): every score carries direction and unit; the column header owns both.
import type { EngineId } from '../engines';
import type { Figure } from '../figure';
import type { Direction, Unit } from '../units';

export interface ScoreColumn {
  id: string;
  engine: EngineId | 'consensus';
  label: string;
  unit: Unit | string;
  direction: Direction;
  /** Table precision class (8.11): which formatter the cell uses. */
  kind: 'energy' | 'probability' | 'affinity' | 'distance' | 'count' | 'ki' | 'generic';
  primary?: boolean;
}

export type ScoreValue = Figure;

export interface ResultRow {
  rank?: number;
  ligand: string;
  smiles?: string;
  status: 'done' | 'failed' | 'skipped' | 'not_attempted' | 'pending';
  control?: 'binder' | 'non_binder';
  flags: string[];
  flex: {
    mode: 'flexible' | 'custom' | 'rigid';
    free_bonds: Figure;
    rdkit: Figure;
    frozen_by_user: number;
    engine_confirmed?: Record<string, { value: number; basis: 'engine' | 'estimated' }>;
    torsional_term: Figure;
  };
  scores: Record<string, Figure>;
  error?: { code: string; message: string; engine?: EngineId };
}
