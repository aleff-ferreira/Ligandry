// The Plan and everything inside it (UX_SPEC 11.4). The browser renders these; it never computes them (L11).
import type { Evidence } from '../figure';
import type { EngineId, Limits, ReadsFile } from '../engines';
import type { Range } from '../units';

export type Severity = 'info' | 'heads_up' | 'decision' | 'blocker' | 'failure' | 'invalid';

export interface JsonPatch {
  op: 'add' | 'remove' | 'replace';
  path: string;
  value?: unknown;
}

export type FixKind = 'apply' | 'navigate' | 'command' | 'link' | 'recheck';

export interface Fix {
  id: string;
  label: string;
  kind: FixKind;
  patch?: JsonPatch[];
  to?: string;
  command?: { text: string; needs_root: boolean };
  check_ids?: string[];
}

export type SubjectKind = 'engine' | 'ligand' | 'target' | 'box' | 'plan' | 'component';

export interface Notice {
  id: string;
  severity: Severity;
  title: string;
  cause?: string;
  effect?: string;
  raw?: string;
  subject?: { kind: SubjectKind; id: string };
  fixes: Fix[];
  evidence?: Evidence;
  persistent: boolean;
}

export type DecisionKind =
  | 'over_limit'
  | 'rigid_ack'
  | 'rigid_body_found'
  | 'supplied_pdbqt'
  | 'engine_cannot_honour'
  | 'hetero_group'
  | 'nonstandard_residue'
  | 'msa_server'
  | 'box_conflict'
  | 'metal_model'
  | 'over_limit_remainder'
  | 'prep_failed'
  | 'salts';

export interface DecisionOption {
  id: string;
  label: string;
  consequence: string;
  recommended?: boolean;
  patch: JsonPatch[];
  needs_ack?: boolean;
}

export interface Decision {
  id: string;
  kind: DecisionKind;
  question: string;
  required: boolean;
  options: DecisionOption[];
  affects: { ligands: number; engines: string[] };
  answered_by?: { option: string; at: string; policy?: string; reason?: string };
}

export type SentenceStatus = 'default' | 'chosen' | 'decision';
export type StepId = 'target' | 'pocket' | 'molecules' | 'engines' | 'flexibility';
export type WizardStepId = 'overview' | StepId | 'review';

export const NEW_WIZARD_STEPS: readonly { id: WizardStepId; href: string }[] = [
  { id: 'overview', href: '/screens/new' },
  { id: 'target', href: '/screens/new/target' },
  { id: 'pocket', href: '/screens/new/pocket' },
  { id: 'molecules', href: '/screens/new/molecules' },
  { id: 'engines', href: '/screens/new/engines' },
  { id: 'flexibility', href: '/screens/new/flexibility' },
  { id: 'review', href: '/screens/new/review' },
];

export interface SentenceToken {
  text: string;
  status?: SentenceStatus;
  ref?: { step: StepId; field: string };
}

export type FlexMode = 'flexible' | 'custom' | 'rigid';

export interface RigidAck {
  ack: 'user';
  at: string;
  molecules: number;
  text_version: string;
  reason?: string;
}

export interface PlanStep {
  id: string;
  title: string;
  seconds: Range;
  evidence: Evidence;
  reuse?: string;
}

export interface PlanEngine {
  id: EngineId;
  effective_params: Record<string, unknown>;
  command: string[];
  honours: Record<string, 'honoured' | 'changed' | 'n/a'>;
  limits: Limits;
  reads_file: ReadsFile;
}

export interface PlanFlexibility {
  headline: SentenceToken[];
  mode: FlexMode;
  ack?: RigidAck;
  histogram: number[];
  median: number;
  max: number;
  completeness: { audited: number; of: number; method: string; seed?: number; remaining_policy?: string };
}

export interface Plan {
  plan_id: string;
  plan_hash: string;
  draft_id: string;
  draft_hash: string;
  valid: boolean;
  can_start: boolean;
  sentence: SentenceToken[];
  sentence_plain: string;
  notices: Notice[];
  decisions: Decision[];
  steps: PlanStep[];
  estimates: { seconds: Range; disk_mb: number; vram_mb?: number; evidence: Evidence };
  engines: PlanEngine[];
  flexibility: PlanFlexibility;
  policies_applied: { decision: string; policy: string }[];
  reuse: { maps?: string; prepared?: number };
}

/** The one error object (11.1 rule 2) is also the shape of every plan notice. */
export interface ErrorObject {
  code: string;
  severity: Severity;
  title: string;
  cause?: string;
  effect?: string;
  fixes: Fix[];
  raw?: string;
  subject?: { kind: SubjectKind; id: string };
  evidence?: Evidence;
}
