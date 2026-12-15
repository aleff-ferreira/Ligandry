// What the buttons of a card do (UX_SPEC 7.1). Self-test, update, repair, rebuild and remove never run before a preview
// the person has seen (L1); every action that changes the prefix is a job that is followed to its end; and Install and
// Update go through the Setup Review, because a plan is shown before any work starts. Used by the list and the detail.
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useState, type ReactNode } from 'react';
import { api, keys, unwrap, type AppError, type ComponentDoc, type EngineDoc, type StatusDoc, type SystemDoc } from '../../shared/api';
import { copy } from '../../shared/messages';
import { SupportReportDialog, installText, jobFailure, supportReport, updateSelection, useJobRun, type CardAction, type ComponentState } from '../../shared/system';
import { RemoveDialog, RepairDialog, PlanDialog } from './dialogs';
import { causeOf, titleOf, updateVersion } from './model';

type DialogKind = 'remove' | 'repair' | 'rebuild' | 'plan';

export interface ComponentActions {
  handlers: (component: ComponentDoc, engine: EngineDoc | null, state: ComponentState) => Partial<Record<CardAction, () => void>>;
  disabledReasons: (component: ComponentDoc, state: ComponentState) => Partial<Record<CardAction, string>>;
  busy: (component: ComponentDoc) => CardAction | null;
  skipped: ReadonlySet<string>;
  dialogs: ReactNode;
  /** Why the last job of a card did not finish, as an error of four parts: one that could not be started or followed, or one that failed on the server (H6). */
  error: AppError | null;
}

export function useComponentActions(options: { system?: SystemDoc | null; status?: StatusDoc; titles: Record<string, string> }): ComponentActions {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { system, status, titles } = options;
  const [dialog, setDialog] = useState<{ kind: DialogKind; component: ComponentDoc } | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const [running, setRunning] = useState<{ id: string; action: CardAction } | null>(null);
  // What the job is, in words, for the error of one that failed ("The self-test of GNINA did not finish").
  const [jobWhat, setJobWhat] = useState('');

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: keys.components() });
    void queryClient.invalidateQueries({ queryKey: keys.engines() });
    void queryClient.invalidateQueries({ queryKey: keys.status() });
    void queryClient.invalidateQueries({ queryKey: keys.all });
  }, [queryClient]);

  const job = useJobRun(() => {
    setRunning(null);
    refresh();
  });

  const closeDialog = () => setDialog(null);
  const changed = () => {
    setDialog(null);
    refresh();
  };

  const handlers: ComponentActions['handlers'] = (c, engine, state) => {
    // A dependency alias is managed through the component that owns its runtime.
    if (c.provided_by) return {};
    const title = titleOf(c);
    const out: Partial<Record<CardAction, () => void>> = {
      selftest: () => {
        setRunning({ id: c.id, action: 'selftest' });
        setJobWhat(c.engine_id ? copy('engines.manage.selftest.job', { title }) : copy('engines.manage.check.job', { title }));
        job.start(async () => (c.engine_id ? unwrap(await api.POST('/api/engines/{id}/selftest', { params: { path: { id: c.engine_id } }, body: {} })) : unwrap(await api.POST('/api/doctor', { body: {} }))));
      },
      repair: () => setDialog({ kind: 'repair', component: c }),
      rebuild: () => setDialog({ kind: 'rebuild', component: c }),
      remove: () => setDialog({ kind: 'remove', component: c }),
      see_plan: () => setDialog({ kind: 'plan', component: c }),
      watch: () => void navigate({ to: '/setup/install' }),
      skip_update: () => setSkipped((s) => new Set(s).add(c.id)),
      copy_report: () => {
        const cause = causeOf(c, engine, titles);
        setReport(supportReport({ system, failing: { component: title, step: null, code: cause?.code ?? null, message: cause?.text ?? '' } }));
      },
    };
    if (state === 'not_installed' || state === 'update_available') {
      // The same Setup flow re-opens as "Add engines" (3.6): the part is chosen, the Review shows the plan before any work.
      out.install = () => {
        updateSelection({ profile: null, with: [c.id], without: [], defer: [], acknowledged: [] });
        void navigate({ to: '/setup/review' });
      };
      out.update = out.install;
    }
    if (state !== 'update_available') delete out.update;
    if (status?.install && status.install.id && state === 'installing') {
      const id = status.install.id;
      out.pause = () => {
        setRunning({ id: c.id, action: 'pause' });
        void api.POST('/api/install/{id}/pause', { params: { path: { id } }, body: {} }).finally(() => {
          setRunning(null);
          refresh();
        });
      };
    }
    return out;
  };

  const disabledReasons: ComponentActions['disabledReasons'] = (c, state) => ({
    update: state === 'installed' || state === 'check_stale' ? (updateVersion(c) ? undefined : copy('engines.manage.no_update')) : undefined,
    stop: copy('engines.manage.stop_there'),
    pause: copy('engines.manage.pause_there'),
    another_computer: installText('S14', 'coming_later') ?? undefined,
  });

  const dialogs = (
    <>
      {dialog?.kind === 'remove' ? <RemoveDialog component={dialog.component} onClose={closeDialog} onDone={changed} /> : null}
      {dialog?.kind === 'repair' || dialog?.kind === 'rebuild' ? <RepairDialog component={dialog.component} mode={dialog.kind} onClose={closeDialog} onDone={changed} /> : null}
      {dialog?.kind === 'plan' ? <PlanDialog component={dialog.component} onClose={closeDialog} /> : null}
      <SupportReportDialog open={report !== null} onOpenChange={(open) => !open && setReport(null)} text={report ?? ''} />
    </>
  );

  // Installation and maintenance belong to the host on a shared workstation.
  const hosted = import.meta.env.VITE_LIGANDRY_HOSTED === '1';
  return {
    handlers: hosted ? () => ({}) : handlers,
    disabledReasons: hosted ? () => ({}) : disabledReasons,
    busy: (c) => (running && running.id === c.id ? running.action : null),
    skipped,
    dialogs,
    error: jobFailure(job, jobWhat),
  };
}
