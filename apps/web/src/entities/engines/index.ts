// Engines (UX_SPEC 8.3, 11.2 GET /api/engines describe()). Limits always carry their source and date (U12).
import type { Evidence } from '../figure';

export type EngineId = 'ad' | 'gn' | 'vg' | 'b2' | 'db';

/** The fixed display order of 4.4. */
export const ENGINE_ORDER: readonly EngineId[] = ['ad', 'gn', 'vg', 'b2', 'db'];

export type ReadsFile = 'pdbqt' | 'sdf' | 'smiles';

export interface Limits {
  max_torsions: number;
  max_atoms: number;
  max_atom_types: number;
  source: 'probe' | 'headers' | 'table';
  engine_version: string;
  checked_at: string;
}

/** Caution bands the interface draws (never computes): free bonds where quality degrades (5.5). */
export interface QualityBands {
  free_bonds_caution: number;
  free_bonds_unreliable: number;
  evidence: Evidence;
  source: string;
}

export type EngineState =
  | 'ready'
  | 'check_again'
  | 'needs_repair'
  | 'needs_rebuild'
  | 'not_installed'
  | 'not_available'
  | 'update'
  | 'installing';

export interface EngineHealth {
  ok: boolean;
  state: EngineState;
  message: string;
  code?: string;
  checked_at?: string;
  selftest_seconds?: number;
}

export interface EngineDescribe {
  id: EngineId;
  name: string;
  monogram: string;
  component: string;
  version?: string;
  verified: boolean;
  protein_sentence: string;
  molecule_sentence: string;
  score_sentence: string;
  reads_file: ReadsFile;
  needs_box: boolean;
  limits?: Limits;
  quality_bands?: QualityBands;
  capabilities: string[];
  devices: string[];
  health: EngineHealth;
  speed?: { low_s: number; high_s: number; evidence: Evidence };
}
