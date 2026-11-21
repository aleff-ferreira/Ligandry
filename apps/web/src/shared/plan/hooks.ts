// The hooks every step of the journey uses (UX_SPEC 2.8, 4.0): `useDraft` to read and edit the one draft, `usePlan` to read the
// Plan computed for it. Both read the shared store, so a page that mounts, unmounts or is replaced by the next step never
// loses an edit and never starts a second request for the same thing.
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { keys, type AppError, type Decision, type Draft, type Plan } from '../api';
import { useFeature } from '../shell';
import { isEmptyPatch, jsonPatchAsChange, type LeafChange, type PatchOp, type Plain } from './patch';
import type { PatchMeta } from './history';
import { wizard, type DraftChange, type DraftSync, type HistorySummary, type WizardState } from './store';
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

export function useDecisionActions(): { answer: (decision: Decision, option: Decision['options'][number]) => void; applyFix: (fix: Fix) => void } {
  const patch = useCallback((change: DraftChange) => wizard.patch(change), []);
  const answer = useCallback((decision: Decision, option: Decision['options'][number]) => patch((draft) => answerChange(draft, decision, option)), [patch]);
  const applyFix = useCallback((fix: Fix) => patch((draft) => fixChange(draft, fix)), [patch]);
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
