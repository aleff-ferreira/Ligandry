// What NEW.FLEX knows about a Plan and a draft, as pure functions (UX_SPEC 5.5). Nothing here decides a scientific question:
// every count, limit, status and sentence is read from what the server sent (U1, L2, L11). The page only chooses what to show.
import type { Decision, Draft, EngineDoc, Plan } from '../../shared/api';
import { engineName, type FlexibilityOptionsPatch, type Limits, type QualityBands } from '../../shared/chem';

type PlanEngine = Plan['engines'][number];

/** The Decision kinds that belong to this step (5.7): a molecule's flag asks, the answer is stored with the draft. */
export const FLEX_DECISION_KINDS: ReadonlySet<string> = new Set(['over_limit', 'over_limit_remainder', 'rigid_ack', 'rigid_body_found', 'supplied_pdbqt', 'engine_cannot_honour', 'prep_failed']);

/** The Decisions this page shows: the server's own step, or a kind that is a flexibility flag wherever the server filed it. */
export const flexDecisions = (plan: Plan | null | undefined): Decision[] => (plan?.decisions ?? []).filter((d) => d.step === 'flexibility' || FLEX_DECISION_KINDS.has(d.kind));

export const openFlexDecisions = (plan: Plan | null | undefined): Decision[] => flexDecisions(plan).filter((d) => d.required && !d.answered_by);

export interface SelectedEngine {
  id: string;
  name: string;
  /** The limits the plan carries for this engine, else the engine description's, with their source and date (U12). */
  limits: Limits | null;
  readsFile: string | null;
  protein: { sentence: string; treatment: string } | null;
}

/** The engines this screen will use, in the plan's order. The name is the server's, else the token table's. */
export function selectedEngines(plan: Plan | null | undefined, docs: readonly EngineDoc[] = []): SelectedEngine[] {
  if (!plan) return [];
  return plan.engines
    .filter((e) => e.use !== false)
    .map((e: PlanEngine) => {
      const doc = docs.find((d) => d.id === e.id);
      return {
        id: e.id,
        name: e.name || doc?.name || engineName(e.id),
        limits: plan.flexibility?.limits?.[e.id] ?? e.limits ?? doc?.limits ?? null,
        readsFile: e.reads_file ?? doc?.reads_file ?? null,
        protein: e.protein ?? doc?.protein ?? null,
      };
    });
}

/** The caution band, from the plan, else from the description of a selected engine that has one (5.5). */
export function bandsOf(plan: Plan | null | undefined, docs: readonly EngineDoc[] = []): QualityBands | null {
  const fromPlan = plan?.flexibility?.quality_bands;
  if (fromPlan) return fromPlan;
  for (const e of plan?.engines ?? []) {
    const doc = docs.find((d) => d.id === e.id);
    if (doc?.quality_bands) return doc.quality_bands;
  }
  return null;
}

export interface Histogram {
  counts: readonly number[];
  /** `counts.length + 1` edges: bin i is `edges[i]` up to, not including, `edges[i + 1]`. */
  edges: readonly number[];
}

/** The server's histogram when it has the shape of the contract; anything else is not drawn (and not invented). */
export function histogramOf(plan: Plan | null | undefined): Histogram | null {
  const h = plan?.flexibility?.histogram as unknown;
  if (!h || typeof h !== 'object') return null;
  const { counts, edges } = h as { counts?: unknown; edges?: unknown };
  if (!Array.isArray(counts) || !Array.isArray(edges) || counts.length === 0 || edges.length !== counts.length + 1) return null;
  if (![...counts, ...edges].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return { counts: counts as number[], edges: edges as number[] };
}

/** The options the person has changed, as the draft keeps them (`flexibility` is the partial options object, 2.6). */
export const optionsOf = (draft: Pick<Draft, 'flexibility'> | null | undefined): FlexibilityOptionsPatch => (draft?.flexibility ?? {}) as FlexibilityOptionsPatch;

/** The audit is still running, so the ledger is filling and Continue waits (`plan.AUDIT_PENDING`). */
export const auditRunning = (plan: Plan | null | undefined): boolean => plan?.flexibility?.audit?.status === 'pending' || plan?.flexibility?.audit?.status === 'running';

/** The audit worker failed for the whole set: the step shows the written counts and offers no rigid path (5.5 states). */
export const auditFailed = (plan: Plan | null | undefined): boolean => plan?.flexibility?.audit?.status === 'failed';

/** Only a sample was checked; the rest are checked as they are prepared, and the remainder needs a policy (4.6). */
export const auditSampled = (plan: Plan | null | undefined): boolean => plan?.flexibility?.audit?.method === 'stratified_sample' || plan?.flexibility?.audit?.status === 'sampled';

/**
 * FX-11, U13: once the screen exists (the draft was started) its flexibility settings are read-only. The wizard never loads a
 * started draft, but a tab that held the draft while another one started it can still hold the old copy, so the page asks.
 */
export function readOnlyOf(draft: Pick<Draft, 'status' | 'run_id'> | null | undefined): { locked: boolean; screenId: string | null } {
  const locked = draft?.status === 'started';
  return { locked, screenId: locked ? (draft?.run_id ?? null) : null };
}

/** `?ligand=` of the drawer: the router parses a numeric-looking name as a number, so the value is read back as text. */
export function ligandParam(search: unknown): string | null {
  if (!search || typeof search !== 'object') return null;
  const value = (search as Record<string, unknown>).ligand;
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

/** kcal/mol per free bond in AutoDock scoring, from the description of a selected engine that states it (never typed here). */
export function perBondOf(plan: Plan | null | undefined, docs: readonly EngineDoc[] = []): number | null {
  for (const e of plan?.engines ?? []) {
    const value = docs.find((d) => d.id === e.id)?.torsional_term_kcal_per_bond;
    if (typeof value === 'number') return value;
  }
  return null;
}
