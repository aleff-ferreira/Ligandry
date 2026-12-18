// What the Review does: start the screen (the server is the gate), run the same plan on a few molecules first, and export it
// as a script (UX_SPEC 4.6). Starting is never optimistic: nothing is shown as started until the server has answered 201.
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useState } from 'react';
import { api, asAppError, fetchText, unwrap, type AppError, type Decision, type Draft, type Plan, type Schemas } from '../../../shared/api';
import { isAwaitingApproval, type Submission } from '../../../shared/approval';
import { HOSTED, formatHash } from '../../../shared/lib';
import { adoptPlan, wizard } from '../../../shared/plan';

type PlanDiff = Schemas['PlanDiff'];

/** The size of the quick look the Review offers before a long screen (`Try 5 molecules first`, 4.6). */
export const TRIAL_MOLECULES = 5;

/** The fresh plan and what changed, from the body of a 409 `PLAN_STALE`. The older fake sends the plan itself as `current`. */
export function staleOf(error: AppError): { plan: Plan | null; diff: PlanDiff | null } {
  const cur = error.current as { plan?: Plan; diff?: PlanDiff; plan_id?: string } | undefined;
  if (!cur) return { plan: null, diff: null };
  if (cur.plan) return { plan: cur.plan, diff: cur.diff ?? null };
  return { plan: cur.plan_id ? (cur as unknown as Plan) : null, diff: cur.diff ?? null };
}

export function decisionsOf(error: AppError): Decision[] {
  const cur = error.current as { decisions?: Decision[] } | undefined;
  return cur?.decisions ?? [];
}

// Placement is an operator-only gateway option. It never alters the scientific plan or an exported script.
function routing(target: string) {
  return HOSTED && target !== 'auto' ? { headers: { 'x-ligandry-target': target } } : {};
}

export function useStartRun(target = 'auto') {
  const navigate = useNavigate();
  const [stale, setStale] = useState<{ plan: Plan | null; diff: PlanDiff | null } | null>(null);
  const [open, setOpen] = useState<Decision[] | null>(null);
  // On the hosted workstation a screen waits for the operator: the answer is 202 with the submission in place of the run, and nothing has started.
  const [held, setHeld] = useState<Submission | null>(null);
  const mutation = useMutation({
    mutationFn: async (planId: string): Promise<unknown> => unwrap(await api.POST('/api/runs', { ...routing(target), body: { plan_id: planId } })),
    onMutate: () => {
      setStale(null);
      setOpen(null);
      setHeld(null);
    },
    onSuccess: (run) => {
      if (HOSTED && isAwaitingApproval(run)) {
        setHeld(run.submission);
        return;
      }
      void navigate({ to: '/screens/$id', params: { id: (run as { id: string }).id } });
    },
    onError: (error) => {
      const e = asAppError(error);
      if (e.code === 'PLAN_STALE') setStale(staleOf(e));
      else if (e.code === 'DECISIONS_OPEN') {
        setOpen(decisionsOf(e));
        wizard.refreshPlan();
      }
    },
  });
  /** The person has read the changes: the fresh plan becomes the one on screen and Start can be pressed again. */
  const acknowledge = useCallback(() => {
    if (stale?.plan) adoptPlan(stale.plan);
    else wizard.refreshPlan();
    setStale(null);
    mutation.reset();
  }, [stale, mutation]);
  const e = mutation.error ? asAppError(mutation.error) : null;
  const shown = e && e.code !== 'PLAN_STALE' && e.code !== 'DECISIONS_OPEN' ? e : null;
  return { start: mutation.mutate, starting: mutation.isPending, error: shown, stale, openDecisions: open, acknowledge, reset: mutation.reset, held, clearHeld: () => setHeld(null) };
}

/** The draft as a new one with a random subset of a few molecules, planned and started on its own (4.6: a normal screen, seed recorded). */
export function useTrial(draft: Draft | null, target = 'auto') {
  const navigate = useNavigate();
  const [blocked, setBlocked] = useState<Plan | null>(null);
  const [held, setHeld] = useState<Submission | null>(null);
  const mutation = useMutation({
    mutationFn: async (name: string) => {
      if (!draft) throw new Error('no draft');
      const seed = Math.floor(Math.random() * 2_147_483_647);
      const { id: _id, etag: _etag, draft_hash: _hash, created_at: _c, updated_at: _u, status: _s, run_id: _r, plan: _p, needs_you: _n, is_example: _e, ...rest } = draft;
      const body = { ...rest, name, molecules: { ...draft.molecules, selection: { kind: 'random', n: TRIAL_MOLECULES, seed } } };
      const created = unwrap(await api.POST('/api/drafts', { body: body as never }));
      const plan = unwrap(await api.POST('/api/plan', { body: { draft_id: created.id, draft_hash: created.draft_hash } }));
      if (!plan.can_start) {
        setBlocked(plan);
        return null;
      }
      return unwrap(await api.POST('/api/runs', { ...routing(target), body: { plan_id: plan.plan_id, name } })) as unknown;
    },
    onMutate: () => {
      setBlocked(null);
      setHeld(null);
    },
    onSuccess: (run) => {
      if (HOSTED && isAwaitingApproval(run)) setHeld(run.submission);
      else if (run) void navigate({ to: '/screens/$id', params: { id: (run as { id: string }).id } });
    },
  });
  return { run: mutation.mutate, running: mutation.isPending, error: mutation.error ? asAppError(mutation.error) : null, blocked, held, clearHeld: () => setHeld(null) };
}

/** The script of this plan, as a file the browser saves. Every effective parameter is in it (I15, HT12): the server writes it from the stored Plan. */
export function useExportScript(plan: Plan | null) {
  const mutation = useMutation({
    mutationFn: async (format: 'bash' | 'slurm') => {
      if (!plan) throw new Error('no plan');
      const text = await fetchText('/api/export/script', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan_id: plan.plan_id, format }) });
      return { text, format };
    },
    onSuccess: ({ text, format }) => {
      if (!plan) return;
      saveAs(`ligandry-${formatHash(plan.plan_hash)}.${format === 'slurm' ? 'sbatch' : 'sh'}`, text);
    },
  });
  return { exportScript: mutation.mutate, exporting: mutation.isPending, error: mutation.error ? asAppError(mutation.error) : null };
}

function saveAs(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
