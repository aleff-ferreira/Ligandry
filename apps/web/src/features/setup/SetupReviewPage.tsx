// SETUP.REVIEW (UX_SPEC 3.6, route /setup/review): "Here is exactly what will happen". The install equivalent of the
// Review screen: the dry-run plan from the server, in full, before anything is downloaded (I-2). The plan shown is the
// plan executed: Install posts its `plan_hash`, and a mismatch is a 409 that shows what changed (AC-REVIEW-01).
// A missing system package disables Install and says why as text beside it (AC-REVIEW-03).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo, useState } from 'react';
import { api, asAppError, componentsQuery, systemQuery, unwrap, type AppError, type InstallPlan } from '../../shared/api';
import { formatBytes, formatDuration, formatRate } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { usePageShortcut, usePrimaryAction } from '../../shared/shell';
import {
  applySelectionPatch,
  installText,
  saveTextFile,
  type SelectionPatch,
  StateCard,
  StorageCleanDialog,
  storageQuery,
  SystemStepCard,
  updateSelection,
  useSetupSelection,
  withId,
  writeRecord,
} from '../../shared/system';
import { Banner, Button, ErrorPanel, Skeleton, copyToClipboard, useToast } from '../../shared/ui';
import { FolderDialog } from './FolderDialog';
import { ReviewPlan } from './ReviewPlan';
import { SetupFrame } from './SetupFrame';
import { planKey, usePlan } from './usePlan';

interface Stale {
  added: string[];
  removed: string[];
  downloadBefore: number;
  downloadAfter: number;
}

function diffPlans(before: InstallPlan, after: InstallPlan, titles: Record<string, string>): Stale {
  const ids = (p: InstallPlan) => p.components.filter((c) => c.status === 'planned').map((c) => c.id);
  const a = new Set(ids(before));
  const b = new Set(ids(after));
  return {
    added: [...b].filter((id) => !a.has(id)).map((id) => titles[id] ?? id),
    removed: [...a].filter((id) => !b.has(id)).map((id) => titles[id] ?? id),
    downloadBefore: before.totals.download_bytes,
    downloadAfter: after.totals.download_bytes,
  };
}

export function SetupReviewPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const selection = useSetupSelection();
  const system = useQuery(systemQuery());
  const components = useQuery(componentsQuery());
  const plan = usePlan(selection);
  const data = plan.data ?? null;
  const [stale, setStale] = useState<Stale | null>(null);
  const [slowDismissed, setSlowDismissed] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [cleanOpen, setCleanOpen] = useState(false);
  const [lockSaved, setLockSaved] = useState(false);
  const [stillMissing, setStillMissing] = useState<string[]>([]);

  const titles = useMemo(() => {
    const out: Record<string, string> = {};
    for (const c of components.data ?? []) out[c.id] = c.title ?? c.name;
    for (const c of data?.components ?? []) out[c.id] = c.title;
    return out;
  }, [components.data, data]);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['ligandry', 'install', 'plan'] });

  const recheck = useMutation({
    mutationFn: async (ids: string[]) => unwrap(await api.POST('/api/preflight/recheck', { body: { check_ids: ids, ...(selection.with.length > 0 ? { for: selection.with } : {}) } })),
    onSuccess: (next) => {
      setStillMissing(next.system_step ? next.system_step.lines.map((l) => l.package) : []);
      refresh();
    },
  });

  const start = useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/install', { body: { plan_hash: data?.plan_hash ?? '', source: 'browser' } })),
    onSuccess: (res) => {
      writeRecord({
        planned: (data?.components ?? []).filter((c) => c.status === 'planned' || c.status === 'installed').map((c) => c.id),
        options: selection.options,
        prefix: data?.prefix ?? null,
        command: data?.equivalent_command ?? null,
        install_id: res.install_id,
        result: null,
        installed: [],
        failed: [],
      });
      void navigate({ to: '/setup/install/$installId', params: { installId: res.install_id } });
    },
    onError: (error) => {
      const err = asAppError(error);
      if (err.code === 'PLAN_STALE' && err.current && typeof err.current === 'object' && data) {
        const fresh = err.current as InstallPlan;
        setStale(diffPlans(data, fresh, titles));
        queryClient.setQueryData(planKey(selection), fresh);
      } else if (err.code === 'E_SUDO_NEEDED' || err.code === 'E_DISK_FULL') {
        refresh();
      }
    },
  });

  const storage = useQuery({ ...storageQuery(), enabled: Boolean(data?.disk.by_mount.some((m) => !m.ok)) });

  const step = data?.prerequisites.system_step ?? null;
  const diskBad = data?.disk.by_mount.find((m) => !m.ok) ?? null;
  const blockers = (data?.blockers ?? []).filter((b) => b.code !== 'S16' && b.code !== 'E_DISK_FULL');
  const reason = (() => {
    if (!data) return copy('ui.setup.review.computing');
    if (stale) return copy('ui.setup.review.stale_reason');
    if (data.can_start) return undefined;
    if (step) return copy('ui.setup.review.needs_system_step');
    if (diskBad) return installText('S16', 'title') ?? undefined;
    return data.blockers[0]?.title ?? copy('ui.status.blocker');
  })();
  const parts = data?.totals.parts ?? 0;
  const canInstall = Boolean(data) && reason === undefined && !start.isPending;

  const goChoose = useCallback(() => void navigate({ to: '/setup/choose' }), [navigate]);
  const doStart = useCallback(() => start.mutate(), [start]);
  usePrimaryAction(canInstall ? doStart : null);
  const backKey = useMemo(() => ({ id: 'setup-prev', keys: 'alt+arrowleft', description: 'ui.keys.prev', scope: 'ui.keys.scope.wizard', handler: goChoose, allowInTextField: true }), [goChoose]);
  usePageShortcut(backKey);

  const startError: AppError | null = start.error ? asAppError(start.error) : null;
  const locked = startError?.code === 'E_LOCKED';
  const lockedState = locked ? (startError?.current as { id?: string; started_at?: string; source?: string; pid?: number | null; status?: string } | undefined) : undefined;
  // A lock whose process is gone means the earlier installation stopped without finishing (S33, stale).
  const staleLock = lockedState !== undefined && lockedState.pid === null && lockedState.status === 'interrupted';
  const lockedId = lockedState?.id ?? startError?.subject?.id ?? null;
  const clearStale = useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/install/{id}/cleanup', { params: { path: { id: lockedId ?? '' } }, body: {} })),
    onSuccess: () => {
      start.reset();
      refresh();
    },
  });

  const saveLock = () => {
    if (!data) return;
    saveTextFile('components.lock', JSON.stringify(data.lock, null, 2), 'application/json;charset=utf-8');
    setLockSaved(true);
    toast(copy('ui.setup.frame.lock_saved'));
  };

  const speed = data?.network_speed?.bytes_per_s ?? null;
  const slow = data?.slow_network && !slowDismissed ? data.slow_network : null;
  const cacheAction = storage.data?.categories.find((c) => c.id === 'caches')?.actions[0] ?? null;
  const otherCache = (tool: 'uv' | 'pip' | 'conda') => formatBytes(storage.data?.other_caches.find((o) => o.tool === tool)?.bytes ?? 0);
  const smallerFix = data?.disk.options.find((f) => f.kind === 'apply' && f.patch && f.patch.length > 0) ?? null;

  return (
    <SetupFrame step="review" screen="SETUP.REVIEW" title={copy('ui.setup.review.title')} command={data?.equivalent_command ?? null}>
      {plan.isPending ? (
        <div className="space-y-2" aria-busy="true">
          <p className="text-sm text-ink-2" role="status">
            {copy('ui.setup.review.computing')}
          </p>
          <Skeleton lines={5} label={copy('ui.state.loading')} />
        </div>
      ) : plan.error || !data ? (
        <ErrorPanel
          error={asAppError(plan.error)}
          alert
          actions={
            <>
              <Button variant="primary" size="sm" onClick={() => void plan.refetch()}>
                {copy('ui.action.try_again')}
              </Button>
              <Button size="sm" onClick={goChoose}>
                {copy('ui.setup.review.back')}
              </Button>
            </>
          }
        />
      ) : (
        <>
          {stale ? (
            <Banner
              kind="heads_up"
              live="status"
              title={installText('E_PLAN_STALE', 'title') ?? copy('ui.setup.review.stale')}
              actions={
                <Button size="sm" variant="primary" onClick={() => setStale(null)}>
                  {copy('ui.setup.review.stale_accept')}
                </Button>
              }
            >
              <ul className="list-inside list-disc space-y-0.5" data-stale-diff="">
                {stale.added.length > 0 ? <li>{copy('ui.setup.review.stale_added', { list: stale.added.join(', ') })}</li> : null}
                {stale.removed.length > 0 ? <li>{copy('ui.setup.review.stale_removed', { list: stale.removed.join(', ') })}</li> : null}
                {stale.downloadBefore !== stale.downloadAfter ? <li>{copy('ui.setup.review.stale_size', { before: formatBytes(stale.downloadBefore), after: formatBytes(stale.downloadAfter) })}</li> : null}
              </ul>
            </Banner>
          ) : null}

          {slow ? (
            <StateCard
              stateId="S23"
              kind="heads_up"
              params={{ speed: speed === null ? '' : formatRate(speed), component: titles[slow.component] ?? slow.component, time: formatDuration(slow.seconds) }}
              fallbackBody={installText('S23', 'resume_note')}
              actions={
                <>
                  <Button size="sm" variant="primary" onClick={() => updateSelection((s) => ({ defer: withId(s.defer, slow.component) }))}>
                    {installText('S23', 'small_now', { component: titles[slow.component] ?? slow.component })}
                  </Button>
                  <Button size="sm" onClick={goChoose}>
                    {installText('S23', 'smaller_set')}
                  </Button>
                  <Button size="sm" disabledReason={copy('ui.state.gated')}>
                    {installText('S23', 'use_bundle')}
                  </Button>
                  <Button size="sm" onClick={() => setSlowDismissed(true)}>
                    {installText('S23', 'continue')}
                  </Button>
                </>
              }
            />
          ) : null}

          {diskBad ? (
            <StateCard
              stateId="S16"
              kind="blocker"
              params={{ free: formatBytes(diskBad.free_bytes), need: formatBytes(diskBad.required_bytes) }}
              headingLevel={2}
            >
              <ul className="space-y-2 text-sm" data-disk-options="">
                {smallerFix ? (
                  <li className="flex flex-wrap items-center gap-2">
                    <span className="text-ink-2">{smallerFix.label}</span>
                    <Button size="sm" onClick={() => updateSelection((s) => applySelectionPatch(s, (smallerFix.patch ?? []) as SelectionPatch[]))}>
                      {installText('S16', 'apply')}
                    </Button>
                  </li>
                ) : null}
                <li className="flex flex-wrap items-center gap-2">
                  <span className="text-ink-2">{installText('S16', 'elsewhere')}</span>
                  <Button size="sm" onClick={() => setFolderOpen(true)}>
                    {installText('S16', 'choose_folder')}
                  </Button>
                </li>
                {cacheAction ? (
                  <li className="flex flex-wrap items-center gap-2">
                    <span className="text-ink-2">{installText('S16', 'clear', { y: formatBytes(cacheAction.frees_bytes) })}</span>
                    <Button size="sm" onClick={() => setCleanOpen(true)}>
                      {installText('S16', 'clear_button')}
                    </Button>
                  </li>
                ) : null}
              </ul>
              {storage.data && storage.data.other_caches.length > 0 ? (
                <p className="text-sm text-ink-2" data-other-caches="">
                  {installText('S16', 'other_caches', { a: otherCache('uv'), b: otherCache('pip'), c: otherCache('conda') })}
                </p>
              ) : null}
            </StateCard>
          ) : null}

          {blockers.length > 0 ? (
            <div className="space-y-2" data-blockers="">
              {blockers.map((b) => (
                <StateCard key={b.id} stateId={b.code} kind="blocker" fallbackTitle={b.title} fallbackBody={b.cause} />
              ))}
            </div>
          ) : null}

          {(data.notices ?? []).length > 0 ? (
            <div className="space-y-2" data-notices="">
              {data.notices.map((n) => (
                <StateCard key={n.id} stateId={n.code} kind="info" fallbackTitle={n.title} fallbackBody={n.cause} />
              ))}
            </div>
          ) : null}

          {step ? (
            <SystemStepCard
              step={step}
              onRecheck={() => recheck.mutate(step.check_ids)}
              rechecking={recheck.isPending}
              stillMissing={stillMissing}
              titles={titles}
              onLeaveOut={(component) => {
                updateSelection((s) => ({ without: withId(s.without, component) }));
                recheck.mutate(step.check_ids);
              }}
            />
          ) : null}

          <ReviewPlan plan={data} options={selection.options} onOptions={(next) => updateSelection((s) => ({ options: { ...s.options, ...next } }))} wsl={system.data?.wsl === true || system.data?.wsl_kind === 'wsl2'} titles={titles} />

          {startError && !locked && startError.code !== 'PLAN_STALE' ? <ErrorPanel error={startError} alert /> : null}
          {locked && staleLock ? (
            <StateCard
              stateId="S33"
              kind="heads_up"
              titleField="stale_title"
              bodyField="stale_body"
              headingLevel={2}
              actions={
                <>
                  <Button size="sm" onClick={() => clearStale.mutate()} loading={clearStale.isPending}>
                    {installText('S33', 'clear')}
                  </Button>
                  {lockedId ? (
                    <Button size="sm" variant="primary" onClick={() => void navigate({ to: '/setup/install/$installId', params: { installId: lockedId } })}>
                      {installText('S33', 'resume')}
                    </Button>
                  ) : null}
                </>
              }
            />
          ) : null}
          {locked && !staleLock ? (
            <StateCard
              stateId="S33"
              kind="blocker"
              // How long ago it started is the server's sentence ("It started 3 min ago from the browser."), counted on its one clock: the card must not subtract a timestamp
              // the server wrote from this browser's clock (they disagree after a sleep and on WSL2). With no `time` the catalogue's sentence is not used, the server's is.
              params={{ origin: lockedState?.source === 'terminal' ? copy('ui.setup.review.origin_terminal') : copy('ui.setup.review.origin_browser') }}
              fallbackTitle={startError?.title}
              fallbackBody={startError?.cause_text}
              actions={
                lockedId ? (
                  <Button size="sm" variant="primary" onClick={() => void navigate({ to: '/setup/install/$installId', params: { installId: lockedId } })}>
                    {installText('S33', 'watch')}
                  </Button>
                ) : undefined
              }
            />
          ) : null}

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <Button variant="primary" onClick={doStart} loading={start.isPending} disabledReason={reason}>
              {copy('ui.setup.review.install', { count: parts })}
            </Button>
            <Button onClick={goChoose}>{copy('ui.setup.review.back')}</Button>
            <Button
              onClick={() => {
                // Never throws, never rejects; when the browser will not copy, the message carries the command so that it can be copied by hand (N103).
                const command = data.equivalent_command;
                void copyToClipboard(command).then((ok) => toast(ok ? copy('ui.toast.copied') : copy('ui.toast.copy_failed', { text: command })));
              }}
            >
              {copy('ui.setup.review.copy_command')}
            </Button>
            <Button onClick={saveLock}>{lockSaved ? copy('ui.setup.review.lock_saved') : copy('ui.setup.review.save_lock')}</Button>
          </div>
        </>
      )}

      <FolderDialog
        key={data?.prefix ?? 'folder'}
        open={folderOpen}
        onOpenChange={setFolderOpen}
        current={selection.prefix ?? data?.prefix ?? ''}
        onUse={(path) => {
          updateSelection({ prefix: path });
          setFolderOpen(false);
        }}
      />
      {cacheAction ? <StorageCleanDialog open={cleanOpen} onOpenChange={setCleanOpen} actionIds={[cacheAction.id]} onDone={() => { refresh(); void storage.refetch(); }} /> : null}
    </SetupFrame>
  );
}
