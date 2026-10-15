// Consensus (UX_SPEC 6.6): recipes with visible formulas, URL-safe ids, and the one browser-side computation (preview).
import type { Direction } from '../units';

export type NormalisationMethod = 'minmax' | 'rank';

export interface ConsensusTerm {
  id: string;
  label: string;
  direction: Direction;
  weight: number;
}

export interface ConsensusPreset {
  id: string;
  name: string;
  formula: string;
  terms: ConsensusTerm[];
  method: NormalisationMethod;
  compatibility?: boolean;
  warning?: string;
}

export interface ConsensusWeights {
  terms: Record<string, number>;
  method: NormalisationMethod;
}
