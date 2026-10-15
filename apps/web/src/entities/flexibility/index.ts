// Flexibility (UX_SPEC 5, 11.4 FlexAudit). A view over the server's audit: no count, limit or flag is computed here (U1).
export type { FlexMode, RigidAck } from '../plan';

export type BondState = 'free' | 'frozen' | 'cut';

/** Reason codes of 5.3, stable ids. */
export type ReasonCode =
  | 'rotatable'
  | 'skeleton'
  | 'polar_h'
  | 'symmetric_top'
  | 'ester'
  | 'released_amide'
  | 'ring_opened'
  | 'cut'
  | 'order'
  | 'ring'
  | 'macro_rigid'
  | 'amide'
  | 'linear'
  | 'terminal'
  | 'user';

export type MacroSub = 'no_cc_bond' | 'rigid_macrocycles' | 'too_large';

/** Flags of 5.7, stable ids. */
export type FlexFlag =
  | 'RIGID_BODY'
  | 'SUPPLIED_FILE_UNAUDITED'
  | 'OVER_LIMIT'
  | 'ENGINE_CANNOT_HONOUR'
  | 'MACRO_KEPT_RIGID'
  | 'TORSDOF_MISMATCH'
  | 'AMIDES_FLEXIBLE'
  | 'FREEZE_NOOP'
  | 'HIGH_TORSIONS'
  | 'PENALTY'
  | 'UNEXPLAINED_FREEZE'
  | 'ENGINE_DISAGREES'
  | 'FROZEN_MOVED';

export type FlagSeverity = 'block' | 'warn' | 'info' | 'invalid' | 'fail';

export interface AuditBond {
  a: number;
  b: number;
  atoms: string;
  state: BondState;
  reason?: ReasonCode;
  sub?: MacroSub | string;
  overridable?: string;
  trivial?: boolean;
}

export interface AuditCounts {
  free: number;
  rdkit_strict: number;
  rdkit_nonstrict: number;
  torsdof: number;
  polar_h: number;
  ring_torsions: number;
  frozen: number;
  cut: number;
  merged_h: number;
  atoms: number;
  pseudo_atoms: number;
}

export interface DrawingAtom {
  i: number;
  el: string;
  x: number;
  y: number;
  charge?: number;
  h?: number;
}

export interface FlexAudit {
  schema: 1;
  ligand: string;
  source: { kind: string; conformer: string; input_sha: string };
  options: Record<string, unknown>;
  options_hash: string;
  counts: AuditCounts;
  bonds: AuditBond[];
  drawing: { atoms: DrawingAtom[]; viewBox: string };
  limits: Record<string, { free: number; max: number; atoms: number; max_atoms: number; ok: boolean }>;
  flags: string[];
  penalty_kcal: { per_free_bond: number; total: number };
  requested: { freeze_applied: unknown[]; freeze_ignored: unknown[] };
  engine_confirmed?: Record<string, { value: number; basis: 'engine' | 'estimated' }>;
  frozen_verified?: { ok: boolean; max_change_deg: number } | { state: 'not_verifiable'; reason: string };
}

/** What a result row's FlexBadge says (5.10). */
export type FlexBadgeKind =
  | 'free_bonds'
  | 'rigid_body_choice'
  | 'no_bond_can_rotate'
  | 'frozen_by_you'
  | 'ring_fixed_in_engine'
  | 'engine_decides'
  | 'prepared_elsewhere';
