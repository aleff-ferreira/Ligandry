// SETUP.INSTALL (UX_SPEC 3.6 Install, 3.10, routes /setup/install and /setup/install/$installId): "Installing: you can
// start as soon as the first part is ready". It survives a reload and a closed tab: the job outlives the window (I-5)
// and this page re-attaches to it (AC-INSTALL-01). The bar is weighted and never shows a percentage it does not know;
// a step without one shows elapsed time, a line counter and the last log line (AC-INSTALL-02). Stop, pause and cancel
// name what they do; a part that failed says why, what it affects and what to do, and the others keep going.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, asAppError, componentsQuery, installCurrentQuery, installQuery, keys, profilesQuery, statusQuery, systemQuery, unwrap } from '../../shared/api';
import { announce, formatBytes, formatDuration, formatRate } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { usePageShortcut } from '../../shared/shell';
import {
  fillNodes,
  type InstallComponentState,
  InstallStepRow,
  installText,
  normalizeInstall,
  type LogLine,
  LogViewer,
  Measure,
  readRecord,
  redactLine,
  StateCard,
  supportReport,
  SupportReportDialog,
  SystemStepCard,
  updateSelection,
  writeRecord,
} from '../../shared/system';
import { engineDisplayName, engineKey, Banner, Button, EmptyState, ErrorPanel, Progress, Sheet, Skeleton } from '../../shared/ui';
import { engines as engineTokens } from '../../shared/theme';
import { FailureCard } from './FailureCard';
import { SetupFrame } from './SetupFrame';
import { StopDialog } from './StopDialog';
import { installWorkedSeconds, isActive, useInstallLogHistory, useInstallStream } from './installLive';

type Act =
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'cancel'; mode: 'stop_and_clean' | 'after_component' }
  | { kind: 'retry'; component: string; delay_s?: number }
  | { kind: 'skip'; component: string }
  | { kind: 'cleanup' };

function engineName(id: string): string {
  const key = engineKey(id);
  return key ? engineTokens[key].name : (engineDisplayName(id) ?? id);
}

export function SetupInstallPage() {
  const params = useParams({ strict: false }) as { installId?: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const system = useQuery(systemQuery());
  const docs = useQuery(componentsQuery());
  const profiles = useQuery(profilesQuery());
  const current = useQuery({ ...installCurrentQuery(), enabled: !params.installId });
  const id = params.installId ?? current.data?.install?.id ?? null;
  const snapshot = useQuery({
    ...installQuery(id ?? ''),
    select: normalizeInstall,
    enabled: id !== null,
    refetchInterval: (q) => (isActive(q.state.data?.status) ? 2_000 : false),
  });
  const install = snapshot.data;
  const active = isActive(install?.status);
  const stream = useInstallStream(id, install);

  const [logOpen, setLogOpen] = useState(false);
  const [logFilter, setLogFilter] = useState({ component: '', stream: '' });
  const [stopOpen, setStopOpen] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [pausing, setPausing] = useState<string | null>(null);
  const [stillMissing, setStillMissing] = useState<string[]>([]);
  const anyFailed = Boolean(install?.components.some((c) => c.status === 'failed'));
  const history = useInstallLogHistory(id, logOpen || report !== null || anyFailed, logFilter.component, logFilter.stream);
  const wasActive = useRef(false);
  const announced = useRef<Map<string, string>>(new Map());

  const titles = useMemo(() => Object.fromEntries((install?.components ?? []).map((c) => [c.id, c.title])), [install]);
  const refresh = useCallback(() => {
    if (id) void queryClient.invalidateQueries({ queryKey: keys.install(id) });
    void queryClient.invalidateQueries({ queryKey: keys.installCurrent() });
    // the strip's status says whether an install is on, and the pill asks about its progress only then
    void queryClient.invalidateQueries({ queryKey: keys.status() });
  }, [id, queryClient]);

  const act = useMutation({
    mutationFn: async (a: Act) => {
      const path = { id: id ?? '' };
      switch (a.kind) {
        case 'pause':
          return unwrap(await api.POST('/api/install/{id}/pause', { params: { path }, body: {} }));
        case 'resume':
          return unwrap(await api.POST('/api/install/{id}/resume', { params: { path }, body: {} }));
        case 'cancel':
          return unwrap(await api.POST('/api/install/{id}/cancel', { params: { path }, body: { mode: a.mode } }));
        case 'retry':
          return unwrap(await api.POST('/api/install/{id}/retry-step', { params: { path }, body: { component: a.component, ...(a.delay_s ? { delay_s: a.delay_s } : {}) } }));
        case 'skip':
          return unwrap(await api.POST('/api/install/{id}/skip', { params: { path }, body: { component: a.component } }));
        case 'cleanup':
          return unwrap(await api.POST('/api/install/{id}/cleanup', { params: { path }, body: {} }));
      }
    },
    onSuccess: (result, a) => {
      if (a.kind === 'pause' && result && typeof result === 'object' && 'waiting_for' in result) {
        const waiting = (result as { waiting_for: { component: string } }).waiting_for;
        setPausing(titles[waiting.component] ?? waiting.component);
      } else setPausing(null);
      setStopOpen(false);
      refresh();
    },
  });
  const recheck = useMutation({
    mutationFn: async (ids: string[]) => unwrap(await api.POST('/api/preflight/recheck', { body: { check_ids: ids } })),
    onSuccess: (next) => {
      setStillMissing(next.system_step ? next.system_step.lines.map((l) => l.package) : []);
      refresh();
    },
  });

  // Milestones are announced politely and at most every 10 s; a failure is always announced (9.1 4.1.3).
  useEffect(() => {
    if (!install) return;
    for (const c of install.components) {
      const seen = announced.current.get(c.id);
      if (seen === c.status) continue;
      announced.current.set(c.id, c.status);
      if (seen === undefined) continue;
      if (c.status === 'installed') announce(copy('ui.setup.install.live_done', { component: c.title }), { throttleKey: 'install-progress', throttleMs: 10_000 });
      if (c.status === 'failed') announce(copy('ui.setup.install.live_failed', { component: c.title }), { politeness: 'assertive' });
    }
  }, [install]);

  // What the install left behind, for the Done screen; and the move to the tests once it finished while this page watched.
  useEffect(() => {
    if (!install) return;
    if (active) wasActive.current = true;
    if (install.status !== 'finished') return;
    writeRecord({
      install_id: install.id,
      result: install.result,
      installed: install.components.filter((c) => c.status === 'installed').map((c) => c.id),
      failed: install.components.filter((c) => c.status === 'failed' || c.status === 'installed_not_working').map((c) => c.id),
      log_path: install.log_path,
      prefix: install.prefix,
    });
    void queryClient.invalidateQueries({ queryKey: keys.engines() });
    void queryClient.invalidateQueries({ queryKey: keys.components() });
    void queryClient.invalidateQueries({ queryKey: keys.status() });
    if (install.result === 'success' && wasActive.current) {
      const t = window.setTimeout(() => void navigate({ to: '/setup/test' }), 1_500);
      return () => window.clearTimeout(t);
    }
  }, [install, active, navigate, queryClient]);

  const togglePause = useCallback(() => {
    if (!install) return;
    if (install.status === 'running' || install.status === 'needs_input') act.mutate({ kind: 'pause' });
    else if (install.status === 'paused') act.mutate({ kind: 'resume' });
  }, [install, act]);
  const toggleLog = useCallback(() => setLogOpen((v) => !v), []);
  // A cancelled install resumes from its journal when the server allows it, and otherwise goes back to the plan.
  const resumeCancelled = () => {
    act.mutateAsync({ kind: 'resume' }).catch(() => void navigate({ to: '/setup/review' }));
  };
  const pauseKey = useMemo(() => (active ? { id: 'install-pause', keys: 'p', description: 'ui.keys.setup_pause', scope: 'ui.keys.scope.wizard', handler: togglePause } : null), [active, togglePause]);
  const logKey = useMemo(() => ({ id: 'install-log', keys: 'l', description: 'ui.keys.setup_log', scope: 'ui.keys.scope.wizard', handler: toggleLog }), [toggleLog]);
  usePageShortcut(pauseKey);
  usePageShortcut(logKey);

  const logLines: LogLine[] = useMemo(() => {
    const merged = new Map<number, LogLine>();
    history.lines.forEach((text, i) => merged.set(i, { id: i, text }));
    stream.lines.forEach((line, i) => merged.set(i, line));
    return [...merged.entries()].sort((a, b) => a[0] - b[0]).map(([, line]) => line);
  }, [history.lines, stream.lines]);

  const tailOf = (componentId: string): string[] => logLines.filter((l) => !l.component || l.component === componentId).map((l) => l.text).slice(-15);
  const reportFor = (c: InstallComponentState): string =>
    supportReport({
      system: system.data,
      failing: { component: c.title, step: c.steps.find((s) => s.status === 'failed')?.title ?? null, code: c.error?.code ?? null, message: c.error?.title ?? '' },
      logTail: logLines.map((l) => l.text),
    });

  const alternativeFor = (c: InstallComponentState) => {
    const engineId = (docs.data ?? []).find((d) => d.id === c.id)?.engine_id;
    if (!engineId) return null;
    const p = (profiles.data?.profiles ?? []).find((x) => x.available && x.engine && x.engine !== engineId && x.id !== 'starter');
    if (!p || !p.engine) return null;
    return {
      engine: engineName(p.engine),
      size: formatBytes(p.download_bytes),
      onUse: () => {
        updateSelection({ profile: p.id, with: [], without: [c.id] });
        void navigate({ to: '/setup/review' });
      },
    };
  };

  const needsFirst = (c: InstallComponentState): string | null => {
    const requires = (docs.data ?? []).find((d) => d.id === c.id)?.requires ?? [];
    const waitingOn = requires.map((r) => install?.components.find((x) => x.id === r)).find((x) => x && x.status !== 'installed');
    return waitingOn?.title ?? null;
  };

  const gpu = system.data?.gpus[0]?.name ?? null;
  const port = typeof window !== 'undefined' && window.location.port ? window.location.port : '';
  const err = snapshot.error ? asAppError(snapshot.error) : null;
  const total = install?.components.length ?? 0;
  const done = install?.components.filter((c) => c.status === 'installed').length ?? 0;
  const fraction = install?.progress.indeterminate ? null : (install?.progress.fraction ?? null);
  const runningIndex = install ? install.components.findIndex((c) => c.status === 'running' || c.status === 'paused') : -1;
  const failed = install?.components.filter((c) => c.status === 'failed') ?? [];
  const runningStep = install?.components.flatMap((c) => c.steps).find((s) => s.status === 'running');
  // The bar's elapsed time is the server's (monotonic), not this browser's clock minus `started_at`: see installWorkedSeconds.
  const workedSeconds = install ? installWorkedSeconds(install) : 0;
  const actError = act.error ? asAppError(act.error) : null;

  const statusText = (() => {
    if (!install) return copy('ui.setup.install.connecting');
    if (install.status === 'cancelling') return copy('ui.setup.install.cancelling');
    if (pausing && install.status === 'running') return copy('ui.setup.install.pausing', { component: pausing });
    return null;
  })();

  const body = (() => {
    if (id === null && current.isSuccess) {
      return (
        <EmptyState
          sentence={copy('ui.setup.install.none')}
          action={
            <Link to="/setup/check" className="no-underline">
              <Button variant="primary">{copy('ui.setup.install.none_action')}</Button>
            </Link>
          }
        />
      );
    }
    if (err && !install) {
      return err.isNetwork ? (
        <StateCard stateId="S38" kind="heads_up" params={{ port }} headingLevel={2} />
      ) : (
        <ErrorPanel
          error={err}
          alert
          actions={
            <Button variant="primary" size="sm" onClick={() => void snapshot.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      );
    }
    if (!install) {
      return (
        <div aria-busy="true" className="space-y-2">
          <p className="text-sm text-ink-2" role="status">
            {copy('ui.setup.install.connecting')}
          </p>
          <Skeleton lines={4} label={copy('ui.state.loading')} />
        </div>
      );
    }

    const stage = install.status;
    const finished = stage === 'finished';
    const success = finished && install.result === 'success';
    const cancelled = finished && install.result === 'cancelled';
    const stalledPart = install.stall ? install.components.find((c) => c.status === 'running') : undefined;
    const diskFullPart = install.components.find((c) => c.error?.code === 'E_DISK_FULL' && (c.status === 'paused' || c.status === 'failed'));

    return (
      <>
        {err ? <StateCard stateId="S38" kind="heads_up" params={{ port }} headingLevel={2} /> : null}

        {stage === 'interrupted' ? (
          <StateCard
            stateId="S32"
            kind="heads_up"
            params={{ component: install.components.find((c) => c.status !== 'installed')?.title ?? '' }}
            headingLevel={2}
            actions={
              <>
                <Button size="sm" variant="primary" onClick={() => act.mutate({ kind: 'resume' })} loading={act.isPending}>
                  {installText('S32', 'resume')}
                </Button>
                <Button size="sm" onClick={() => act.mutate({ kind: 'cleanup' })} loading={act.isPending}>
                  {installText('S32', 'cleanup')}
                </Button>
              </>
            }
          />
        ) : null}

        {cancelled ? (
          <StateCard
            stateId="S28"
            kind="info"
            headingLevel={2}
            fallbackTitle={copy('install.finished.cancelled')}
            actions={
              <>
                <Button size="sm" variant="primary" onClick={resumeCancelled} loading={act.isPending}>
                  {installText('S28', 'resume')}
                </Button>
                <Button size="sm" onClick={() => act.mutate({ kind: 'cleanup' })} loading={act.isPending}>
                  {installText('S28', 'remove')}
                </Button>
              </>
            }
          />
        ) : null}

        {finished && !success && !cancelled ? (
          <div className="space-y-1" data-summary="partial">
            <h2 className="text-lg font-[600] text-ink">
              {installText('S29', 'summary', { ok: done, n: total, component: failed.map((c) => c.title).join(', ') })}
            </h2>
          </div>
        ) : null}

        {success ? (
          <Banner
            kind="ok"
            live="status"
            title={copy('ui.setup.install.finished_ok')}
            actions={
              <Link to="/setup/test" className="no-underline">
                <Button variant="primary">{copy('ui.setup.install.verify')}</Button>
              </Link>
            }
          >
            {copy('ui.setup.install.finished_next')}
          </Banner>
        ) : null}

        {active || stage === 'interrupted' ? (
          <section aria-label={copy('ui.setup.install.bar_label')} className="space-y-3 panel p-5" data-install-status={stage}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-md font-[600] text-ink">{copy('ui.setup.install.heading', { current: runningIndex >= 0 ? runningIndex + 1 : Math.min(done + 1, total), total })}</h2>
              {active ? (
                <div className="flex flex-wrap items-center gap-2">
                  {stage === 'paused' ? (
                    <Button size="sm" variant="primary" onClick={() => act.mutate({ kind: 'resume' })} loading={act.isPending}>
                      {copy('ui.setup.install.resume')}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => act.mutate({ kind: 'pause' })}
                      loading={act.isPending}
                      // Pause is offered while the install runs and while a part waits for the system step: the server accepts a pause in `needs_input` and then reports `paused` (the install state
                      // is `cancelling`, then `paused`, then `needs_input`), which the page answers with Resume while the open step stays below. It is disabled only while stopping (`cancelling`).
                      disabledReason={stage === 'running' || stage === 'needs_input' ? undefined : (statusText ?? copy('ui.setup.install.cancelling'))}
                    >
                      {copy('ui.setup.install.pause')}
                    </Button>
                  )}
                  <Button size="sm" variant="danger" onClick={() => setStopOpen(true)} disabledReason={stage === 'cancelling' ? copy('ui.setup.install.cancelling') : undefined}>
                    {copy('ui.setup.install.stop')}
                  </Button>
                  <Button size="sm" onClick={() => act.mutate({ kind: 'cancel', mode: 'after_component' })} disabledReason={stage === 'cancelling' ? copy('ui.setup.install.cancelling') : undefined}>
                    {copy('ui.setup.install.cancel_after')}
                  </Button>
                </div>
              ) : null}
            </div>
            <Progress
              label={copy('ui.setup.install.bar_label')}
              fraction={fraction}
              elapsedSeconds={fraction === null ? workedSeconds : undefined}
              estimate={fraction !== null && install.progress.eta_s !== null}
              detail={
                fraction !== null && install.progress.eta_s !== null
                  ? runningStep?.progress.rate_bps != null
                    ? copy('ui.setup.install.bar_detail', { eta: formatDuration(install.progress.eta_s), rate: formatRate(runningStep.progress.rate_bps) })
                    : copy('ui.setup.install.bar_detail_eta', { eta: formatDuration(install.progress.eta_s) })
                  : null
              }
            />
            {active ? <p className="text-xs text-ink-3">{copy('ui.setup.install.pause_note')}</p> : null}
            {statusText ? (
              <p className="text-sm text-ink" role="status" data-status-text="">
                {statusText}
              </p>
            ) : null}
            {install.progress.label ? <p className="sr-only">{install.progress.label}</p> : null}
          </section>
        ) : null}

        {install.can_run_example && active ? (
          <Banner
            kind="ok"
            live="status"
            title={copy('ui.setup.install.example_title')}
            actions={
              <Link to="/examples" className="no-underline">
                <Button variant="primary">{copy('ui.setup.install.example_button')}</Button>
              </Link>
            }
          >
            {copy('ui.setup.install.example_body')}
          </Banner>
        ) : null}

        {actError ? <ErrorPanel error={actError} /> : null}

        <ul className="space-y-2" aria-label={copy('ui.setup.install.parts')}>
          {install.components.map((c) => (
            <InstallStepRow key={c.id} component={c} gpu={gpu} titles={titles} needsFirst={needsFirst(c)} stall={c.id === stalledPart?.id ? install.stall : null}>
              {c.status === 'paused' && install.needs_input ? (
                <SystemStepCard
                  step={install.needs_input}
                  headingLevel={3}
                  pausedComponent={c.id}
                  titles={titles}
                  onRecheck={() => recheck.mutate(install.needs_input?.check_ids ?? [])}
                  rechecking={recheck.isPending}
                  stillMissing={stillMissing}
                  onLeaveOut={(component) => act.mutate({ kind: 'skip', component })}
                />
              ) : null}
              {c.error?.code === 'E_NET_HOST' ? (
                <StateCard
                  stateId="S22"
                  kind="heads_up"
                  params={{ component: c.title }}
                  fallbackTitle={c.error?.title ?? null}
                  headingLevel={3}
                  actions={
                    <>
                      <Button size="sm" variant="primary" onClick={() => act.mutate({ kind: 'retry', component: c.id })} loading={act.isPending} data-net-action="retry_now">
                        {installText('S22', 'retry_now')}
                      </Button>
                      <Button size="sm" onClick={() => act.mutate({ kind: 'retry', component: c.id, delay_s: 600 })} data-net-action="retry_later">
                        {installText('S22', 'retry_later')}
                      </Button>
                      <Button size="sm" onClick={() => act.mutate({ kind: 'skip', component: c.id })} data-net-action="install_rest">
                        {installText('S22', 'install_rest')}
                      </Button>
                      <Button size="sm" onClick={() => act.mutate({ kind: 'skip', component: c.id })} data-net-action="skip">
                        {installText('S22', 'skip', { component: c.title })}
                      </Button>
                    </>
                  }
                />
              ) : null}
              {diskFullPart?.id === c.id ? (
                <StateCard
                  stateId="S47"
                  kind="failure"
                  headingLevel={3}
                  actions={
                    <>
                      <Button size="sm" variant="primary" onClick={() => act.mutate({ kind: 'resume' })} loading={act.isPending}>
                        {installText('S47', 'continue')}
                      </Button>
                      <Button size="sm" onClick={() => setStopOpen(true)}>
                        {installText('S47', 'stop')}
                      </Button>
                    </>
                  }
                >
                  <DiskMeter />
                </StateCard>
              ) : null}
              {c.status === 'installed_not_working' ? (
                <StateCard
                  stateId="S35"
                  kind="failure"
                  params={{ engine: c.title, component: c.title }}
                  fallbackTitle={c.error?.title ?? null}
                  fallbackBody={c.smoke_test?.detail ?? c.error?.cause}
                  headingLevel={3}
                />
              ) : null}
              {c.status === 'failed' ? (
                <FailureCard
                  component={c}
                  engine={c.title}
                  logTail={tailOf(c.id)}
                  busy={act.isPending}
                  onRetry={() => act.mutate({ kind: 'retry', component: c.id })}
                  onShowLog={() => {
                    setLogFilter({ component: c.id, stream: '' });
                    setLogOpen(true);
                  }}
                  onCopyReport={() => setReport(reportFor(c))}
                  alternative={alternativeFor(c)}
                  onOtherEngine={() => void navigate({ to: '/setup/choose' })}
                />
              ) : null}
            </InstallStepRow>
          ))}
        </ul>

        {finished ? (
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
            {done > 0 && !success ? (
              <Link to="/setup/test" className="no-underline">
                <Button variant="primary">{copy('ui.setup.install.verify')}</Button>
              </Link>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <p className="text-sm text-ink-2">{copy('ui.setup.install.ready_hint')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => setLogOpen(true)}>{copy('ui.setup.install.show_details')}</Button>
              <Button onClick={() => void navigate({ to: '/' })}>{copy('ui.setup.install.background')}</Button>
            </div>
          </div>
        )}
        {finished ? (
          <div>
            <Button size="sm" variant="ghost" onClick={() => setLogOpen(true)}>
              {copy('ui.setup.install.show_details')}
            </Button>
          </div>
        ) : null}
      </>
    );
  })();

  return (
    <SetupFrame step="install" screen="SETUP.INSTALL" title={copy('ui.setup.install.title')} command={readRecord().command}>
      <p className="sr-only" role="status" aria-live="polite" data-stream-state={stream.state ?? ''}>
        {stream.state === 'quiet' ? copy('ui.state.stream_quiet') : ''}
      </p>
      {body}
      {install ? (
        <StopDialog open={stopOpen} onOpenChange={setStopOpen} install={install} busy={act.isPending} onStop={() => act.mutate({ kind: 'cancel', mode: 'stop_and_clean' })} onPause={() => act.mutate({ kind: 'pause' })} />
      ) : null}
      <Sheet open={logOpen} onOpenChange={setLogOpen} title={copy('ui.setup.install.drawer_title')}>
        <div className="space-y-3">
          {stream.command ? (
            <p className="mono break-all text-xs text-ink-3" data-current-command="">
              {copy('ui.setup.install.current_command', { command: redactLine(stream.command.join(' ')) })}
            </p>
          ) : null}
          <LogViewer
            lines={logLines}
            parts={(install?.components ?? []).map((c) => ({ id: c.id, title: c.title }))}
            component={logFilter.component}
            stream={logFilter.stream}
            onFilter={setLogFilter}
            logPath={install?.log_path}
            saveName={id ? `install-${id}.log` : 'install.log'}
            loading={history.loading}
            hasOlder={history.hasOlder}
            onLoadOlder={history.loadOlder}
          />
        </div>
      </Sheet>
      <SupportReportDialog open={report !== null} onOpenChange={(open) => !open && setReport(null)} text={report ?? ''} />
    </SetupFrame>
  );
}

/** The free space of the disk that filled up, live while the install is paused (S47). */
function DiskMeter() {
  const status = useQuery({ ...statusQuery(2_000) });
  const free = status.data?.disk.prefix_free_bytes;
  if (free === undefined) return null;
  return (
    <p className="text-sm text-ink" role="status" data-disk-meter="">
      {fillNodes(copy('install.S47.meter'), { free: <Measure kind="free" text={formatBytes(free)} basis="status:disk.prefix_free_bytes" what={copy('ui.setup.install.meter_what')} /> })}
    </p>
  );
}

