// The hooks every step of the journey uses (UX_SPEC 2.8, 4.0): `useDraft` to read and edit the one draft, `usePlan` to read the
// Plan computed for it. Both read the shared store, so a page that mounts, unmounts or is replaced by the next step never
// loses an edit and never starts a second request for the same thing.
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { keys, receptorQuery, type AppError, type Decision, type Draft, type Plan, type ReceptorChoices } from '../api';
import { useFeature } from '../shell';
import { isEmptyPatch, jsonPatchAsChange, type LeafChange, type PatchOp, type Plain } from './patch';
import type { PatchMeta } from './history';
import { patchReceptorChoices } from './receptorChoices';
import { wizard, type DraftChange, type DraftElsewhere, type DraftSync, type HistorySummary, type WizardState } from './store';
import type { Fix } from '../api';

function useWizardState(): WizardState {
  return useSyncExternalStore(wizard.subscribe, wizard.getState, wizard.getState);
}

/** Keeps the Query cache in step with the store and starts the lookup of the active draft. */
function useWizardBinding(): void {
  const queryClient = useQueryClient();
  const streaming = useFeature('streaming_audit').enabled;
  useEffect(() => {
    wizard.bind({
      streamingAudit: streaming,
      onDraft: (draft) => {
        queryClient.setQueryData(keys.draft(draft.id), draft);
        void queryClient.invalidateQueries({ queryKey: keys.drafts() });
      },
      onPlan: (plan) => queryClient.setQueryData(keys.plan(plan.plan_id), plan),
    });
  }, [queryClient, streaming]);
}

/** Looks the active draft up again when a step page mounts, unless this tab has unsent changes (those are never replaced). */
export function useActiveDraftLookup(): void {
  useWizardBinding();
  useEffect(() => {
    void wizard.resolveActive({ force: true });
  }, []);
}

export interface DraftApi {
  /** The draft as the person sees it: the server's document with unsent changes laid over it. `null` until the first edit creates one. */
  draft: Draft | null;
  /** True until the active draft has been looked up, so a page shows a skeleton instead of an empty state. */
  loading: boolean;
  /**
   * An edit: a merge patch of the draft (RFC 7396), or a function of the draft returning one. The first call creates the draft; saving is
   * debounced 800 ms. With `meta.label` the edit is a recorded settings edit that Undo takes back (4.4).
   */
  patch: (change: DraftChange, meta?: PatchMeta) => void;
  /** Saves now (Ctrl+S, `Save draft`). */
  saveNow: () => Promise<void>;
  sync: DraftSync;
  /** Unsent changes exist in this tab. */
  unsaved: boolean;
}

export function useDraft(): DraftApi {
  useWizardBinding();
  const state = useWizardState();
  useEffect(() => {
    void wizard.resolveActive();
  }, []);
  const patch = useCallback((change: DraftChange, meta?: PatchMeta) => wizard.patch(change, meta), []);
  const saveNow = useCallback(() => wizard.saveNow(), []);
  return useMemo(
    () => ({
      draft: state.effective,
      loading: !state.resolved,
      patch,
      saveNow,
      sync: state.sync,
      unsaved: !isEmptyPatch(state.pending) || !isEmptyPatch(state.inflight),
    }),
    [state.effective, state.resolved, state.sync, state.pending, state.inflight, patch, saveNow],
  );
}

/** Why the wizard has no draft when the address names one that cannot be edited here (it started a screen, or it is not there); null otherwise (F163). */
export function useDraftElsewhere(): DraftElsewhere | null {
  return useWizardState().elsewhere;
}

/** Takes the Plan an error response carried (the fresh one of a `PLAN_STALE`) as the Plan on screen. */
export function adoptPlan(plan: Plan): void {
  wizard.adoptPlan(plan);
}

export type PlanPhaseWord = 'idle' | 'updating' | 'ready' | 'failed';

export interface PlanApi {
  /** The latest Plan for the saved draft. It may be a step behind the edits on screen: see `phase`. */
  plan: Plan | null;
  /** `updating` while an edit is unsent or unsaved, or while the server is computing: only the affected clauses show it (2.8). */
  phase: PlanPhaseWord;
  error: AppError | null;
  /** The molecule audit of a large set, while it runs. */
  audit: { done: number; total: number } | null;
  refresh: () => void;
}

export function usePlan(): PlanApi {
  useWizardBinding();
  const state = useWizardState();
  const refresh = useCallback(() => wizard.refreshPlan(), []);
  const unsaved = !isEmptyPatch(state.pending) || !isEmptyPatch(state.inflight);
  const behind = Boolean(state.server && (!state.plan || state.plan.draft_hash !== state.server.draft_hash));
  let phase: PlanPhaseWord = 'idle';
  if (state.planPhase === 'failed') phase = 'failed';
  else if (state.server && (unsaved || behind || state.planPhase === 'computing')) phase = 'updating';
  else if (state.plan) phase = 'ready';
  return useMemo(() => ({ plan: state.plan, phase, error: state.planError, audit: state.audit, refresh }), [state.plan, phase, state.planError, state.audit, refresh]);
}

/** Both at once, for the frame and for pages that read the Plan while they edit the draft. */
export function useWizard(): DraftApi & { planApi: PlanApi } {
  const draftApi = useDraft();
  const planApi = usePlan();
  return useMemo(() => ({ ...draftApi, planApi }), [draftApi, planApi]);
}

// ---- answering a Decision and applying a fix: both are edits of the draft ------------------------------------------------------------------------

/** The first key of every choice of a receptor (`PATCH /api/receptors/{id}`, API_CONTRACT 5.3): none of them is a part of the draft. */
const RECEPTOR_CHOICE_KEYS: readonly string[] = ['chains', 'model', 'altloc', 'waters', 'selected_waters', 'additives', 'hetero', 'nonstandard', 'ph', 'histidines'];

const segments = (path: string): string[] => path.replace(/^\//, '').split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));

/**
 * The receptor choices an option makes, when its patch is rooted at the receptor's choices document (`/hetero/ZN`, `/nonstandard/MSE`: the
 * target's own Decisions, ligandry/targets.py) rather than at the draft (`/target/hetero/ZN`). Null for any other patch, and for a patch that
 * mixes the two. The answer to such a Decision is a choice of the receptor, and only the receptor holds it (F230).
 */
export function receptorChoicesOf(ops: readonly PatchOp[] | undefined): ReceptorChoices | null {
  if (!ops || ops.length === 0) return null;
  const out: Record<string, unknown> = {};
  for (const op of ops) {
    if (op.op === 'remove') return null;
    const [field, key, ...deeper] = segments(op.path);
    if (!field || !RECEPTOR_CHOICE_KEYS.includes(field) || deeper.length > 0) return null;
    if (key === undefined) out[field] = op.value;
    else out[field] = { ...((out[field] as Record<string, unknown> | undefined) ?? {}), [key]: op.value };
  }
  return out as ReceptorChoices;
}

/** The edit that answers a Decision: its answer under `decisions`, plus the draft change the option itself names (a JSON Patch). */
export function answerChange(draft: Draft, decision: Pick<Decision, 'id'>, option: { id: string; patch?: readonly PatchOp[] }, now: string = new Date().toISOString()): Plain {
  const answer: Plain = { decisions: { [decision.id]: { option: option.id, reason: null, at: now } } };
  const ops = option.patch ?? [];
  return ops.length === 0 ? answer : { ...jsonPatchAsChange(draft, ops), ...answer };
}

/** The edit a Plan's `apply` fix names (`Switch the automatic budget off and set 2,500,000 evaluations`). */
export function fixChange(draft: Draft, fix: Pick<Fix, 'patch'>): Plain {
  return jsonPatchAsChange(draft, (fix.patch ?? []) as PatchOp[]);
}

/**
 * Answers a Decision that belongs to the receptor: the choice goes to the receptor (`PATCH /api/receptors/{id}`, which refreshes the Plan), and the Plan
 * counts the Decision answered when the receptor says so. Nothing is recorded on the draft first: an answer written there is laid over the receptor's own by
 * the server, so a failed request would leave the Plan saying `decided` for a choice that was never made. An answer an earlier version left on the draft
 * is taken back once the receptor holds the choice, so it cannot contradict it. Rejects with the error of the request.
 */
async function answerOnReceptor(queryClient: QueryClient, receptorId: string, decision: Pick<Decision, 'id'>, choices: ReceptorChoices): Promise<void> {
  // The request carries the document's ETag: have it, and a document the person did not open here is asked for first.
  await queryClient.ensureQueryData(receptorQuery(receptorId));
  await patchReceptorChoices(queryClient, receptorId, choices);
  if (wizard.getState().effective?.decisions?.[decision.id]) wizard.patch({ decisions: { [decision.id]: null } });
}

const FIX_STEPS: readonly string[] = ['target', 'pocket', 'molecules', 'engines', 'flexibility'];

/**
 * What Undo says it undoes for an applied fix: the fix's own words (`Retype 2 tertiary-amine and sulfonamide nitrogens ... to N`). An applied fix is a settings edit
 * like any other, so Ctrl+Z takes it back (4.4); its id is its setting, so the same fix pressed twice in a moment is one step.
 */
export function fixMeta(fix: Pick<Fix, 'id' | 'label' | 'patch'>): PatchMeta {
  const top = ((fix.patch ?? [])[0]?.path ?? '').split('/')[1] ?? '';
  return { label: fix.label, setting: `fix:${fix.id}`, ...(FIX_STEPS.includes(top) ? { step: top } : {}) };
}

export interface DecisionActions {
  /** Records the answer. For a Decision of the receptor it is a request, so it returns the promise of it (the card shows it busy, and shows its failure). */
  answer: (decision: Decision, option: Decision['options'][number]) => void | Promise<void>;
  applyFix: (fix: Fix) => void;
}

export function useDecisionActions(): DecisionActions {
  const queryClient = useQueryClient();
  const patch = useCallback((change: DraftChange, meta?: PatchMeta) => wizard.patch(change, meta), []);
  const answer = useCallback(
    (decision: Decision, option: Decision['options'][number]): void | Promise<void> => {
      const choices = receptorChoicesOf(option.patch as PatchOp[] | undefined);
      const receptorId = wizard.getState().effective?.target?.receptor_id ?? null;
      if (choices && receptorId) return answerOnReceptor(queryClient, receptorId, decision, choices);
      patch((draft) => answerChange(draft, decision, option));
    },
    [patch, queryClient],
  );
  const applyFix = useCallback((fix: Fix) => patch((draft) => fixChange(draft, fix), fixMeta(fix)), [patch]);
  return { answer, applyFix };
}

/** For `See differences`: what keeping this tab's unsent changes would change in the other tab's draft. */
export function useConflict(): { differences: LeafChange[]; keepMine: () => void; takeTheirs: () => void; retry: () => void } {
  const state = useWizardState();
  return useMemo(
    () => ({
      differences: state.sync.phase === 'conflict' ? wizard.differences() : [],
      keepMine: () => void wizard.keepMine(),
      takeTheirs: () => wizard.takeTheirs(),
      retry: () => void wizard.retry(),
    }),
    [state],
  );
}

// ---- undo and redo of settings (4.4) ------------------------------------------------------------------------------------------------------------

export interface HistoryApi extends HistorySummary {
  undo: () => void;
  redo: () => void;
}

/** What Undo and Redo would do, and doing it. The stacks hold only recorded settings edits, never a name, a file or a Decision. */
export function useHistory(): HistoryApi {
  const state = useWizardState();
  return useMemo(() => ({ ...state.history, undo: () => void wizard.undo(), redo: () => void wizard.redo() }), [state.history]);
}
