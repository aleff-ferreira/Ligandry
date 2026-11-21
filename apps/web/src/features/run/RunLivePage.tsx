// RUN.LIVE (UX_SPEC 6.1, route /screens/$id): live and finished screen view with SSE stream sync (snapshot is truth),
// Run Banner, molecule funnel, honest batch progress, capability-honest Stop/Pause notes, and virtualised log sheet.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TERMINAL_EVENTS,
  api,
  asAppError,
  keys,
  openStream,
  runQuery,
  type StreamEvent,
  type StreamHandle,
  type StreamState,
} from '../../shared/api';
import { Funnel, RunPipelineStrip, Sparkline, engineStyle } from '../../shared/charts';
import { formatCount, formatDecimal, formatDuration } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useFeature, usePageShortcut, useRunBanner } from '../../shared/shell';
import {
  AnimatedNumber,
  Banner,
  Button,
  EngineChip,
  ErrorPanel,
  EvidenceChip,
  Figure,
  Progress,
  RigidStamp,
  Sheet,
  Skeleton,
  StatusPill,
  Tag,
  TextField,
  type FigureProps,
  type StateKind,
} from '../../shared/ui';

type FigureLike = FigureProps['figure'];

const RUN_STATE: Record<string, StateKind> = {
  queued: 'queued',
  running: 'running',
  paused: 'paused',
  done: 'done',
  failed: 'failure',
  stopped: 'stopped',
  interrupted: 'stopped',
  waiting: 'waiting',
};

/** Four updates a second at most (UX_SPEC 8.8), and the strip holds a minute of them. */
const SPARK_INTERVAL_MS = 250;
const SPARK_CAPACITY = 60;

interface LiveLaneHint {
  done?: number;
  total?: number;
  rate_per_s?: number | null;
  eta_s?: number | null;
}

interface LiveScoredHit {
  ligand: string;
  engine: string;
  score: number;
  scoreFigure?: FigureLike;
}

export function RunLivePage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const queryClient = useQueryClient();
  const stopKeepsPartial = useFeature('stop_keeps_partial');
  const { data, error, isPending, refetch } = useQuery(runQuery(id));

  const [streamState, setStreamState] = useState<StreamState>('closed');
  const [laneHints, setLaneHints] = useState<Record<string, LiveLaneHint>>({});
  // The last samples of each engine's speed, for its sparkline: at most four a second (8.8), never invented for a finished run.
  const [rateHistory, setRateHistory] = useState<Record<string, number[]>>({});
  const lastSample = useRef<Record<string, number>>({});
  const [liveHits, setLiveHits] = useState<LiveScoredHit[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [logFilter, setLogFilter] = useState('');
  const [serverLogLines, setServerLogLines] = useState<string[]>([]);
  const [logTick, setLogTick] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const streamRef = useRef<StreamHandle | null>(null);
  const logParentRef = useRef<HTMLDivElement>(null);

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: data?.name ?? id, state: data?.is_example ? copy('ui.breadcrumb.state.example') : undefined },
  ]);

  useRunBanner(
    data?.banner
      ? {
          protein: data.banner.protein,
          molecules: data.banner.molecules,
          seed: data.banner.seed,
          skipped: data.banner.skipped ?? null,
          policies: data.banner.policies ?? [],
          plan_short: data.banner.plan_short,
          stamp: data.banner.stamp === 'rigid_body' ? 'rigid_body' : null,
          engine_changes: data.banner.engine_changes ?? [],
          ledgerHref: `/screens/${id}/problems`,
        }
      : null,
  );

  const isLiveStatus = data?.status === 'running' || data?.status === 'queued';

  useEffect(() => {
    if (!isLiveStatus) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isLiveStatus]);

  useEffect(() => {
    if (!isLiveStatus || !data) {
      streamRef.current?.close();
      streamRef.current = null;
      return;
    }
    const url = data.urls?.events ?? `/api/runs/${encodeURIComponent(id)}/events`;
    const handle = openStream({
      url,
      scope: 'run',
      after: data.last_event_seq,
      epoch: data.epoch,
      onState: (next) => setStreamState(next),
      onResync: () => void refetch(),
      onEvents: (batch: StreamEvent[]) => {
        let shouldRefetch = false;
        const updates: Record<string, LiveLaneHint> = {};
        const incomingHits: LiveScoredHit[] = [];
        let sawLog = false;
        for (const ev of batch) {
          if (
            TERMINAL_EVENTS.has(ev.type) ||
            ev.type === 'run.paused' ||
            ev.type === 'run.resumed' ||
            ev.type === 'engine.finished' ||
            ev.type === 'decision.opened'
          ) {
            shouldRefetch = true;
          }
          if (ev.type === 'engine.progress' && 'engine' in ev && typeof ev.engine === 'string') {
            const p = ev as unknown as { engine: string; done?: number; total?: number; rate_per_s?: number | null; eta_s?: number | null };
            updates[p.engine] = { done: p.done, total: p.total, rate_per_s: p.rate_per_s, eta_s: p.eta_s };
            const at = performance.now();
            if (typeof p.rate_per_s === 'number' && Number.isFinite(p.rate_per_s) && at - (lastSample.current[p.engine] ?? -Infinity) >= SPARK_INTERVAL_MS) {
              lastSample.current[p.engine] = at;
              const rate = p.rate_per_s;
              setRateHistory((prev) => ({ ...prev, [p.engine]: [...(prev[p.engine] ?? []).slice(-(SPARK_CAPACITY - 1)), rate] }));
            }
          }
          if (ev.type === 'result' && 'ligand' in ev && 'score' in ev) {
            const r = ev as unknown as {
              ligand?: string;
              engine?: string;
              status?: string;
              score?: number | null;
              invalid?: string | null;
              score_figure?: FigureLike;
            };
            if (r.status === 'done' && !r.invalid && typeof r.ligand === 'string' && typeof r.engine === 'string' && typeof r.score === 'number' && Number.isFinite(r.score)) {
              incomingHits.push({ ligand: r.ligand, engine: r.engine, score: r.score, scoreFigure: r.score_figure });
            }
          }
          if (ev.type === 'log.batch') sawLog = true;
        }
        if (Object.keys(updates).length > 0) {
          setLaneHints((prev) => ({ ...prev, ...updates }));
        }
        if (incomingHits.length > 0) {
          setLiveHits((prev) => {
            const merged = new Map<string, LiveScoredHit>();
            for (const item of [...prev, ...incomingHits]) {
              merged.set(`${item.engine}:${item.ligand}`, item);
            }
            return [...merged.values()].sort((a, b) => a.score - b.score).slice(0, 5);
          });
        }
        if (sawLog) setLogTick((n) => n + 1);
        if (shouldRefetch) void refetch();
      },
    });
    streamRef.current = handle;
    return () => {
      handle.close();
      if (streamRef.current === handle) streamRef.current = null;
    };
  }, [id, isLiveStatus, data?.urls?.events, data?.epoch, refetch]);

  useEffect(() => {
    if (!logOpen) return;
    let active = true;
    void api
      .GET('/api/runs/{id}/log', { params: { path: { id } } })
      .then((res) => {
        const lines = (res.data as { lines?: string[] } | undefined)?.lines;
        if (active && Array.isArray(lines)) setServerLogLines(lines);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [id, logOpen]);

  const control = useMutation({
    mutationFn: async (action: 'pause' | 'resume' | 'stop' | 'restart') => {
      if (action === 'pause') return api.POST('/api/runs/{id}/pause', { params: { path: { id } }, body: {} });
      if (action === 'resume') return api.POST('/api/runs/{id}/resume', { params: { path: { id } }, body: {} });
      if (action === 'stop') return api.POST('/api/runs/{id}/stop', { params: { path: { id } }, body: {} });
      return api.POST('/api/runs/{id}/restart', { params: { path: { id } }, body: {} });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.run(id) }),
  });

  const canTogglePause = Boolean(data && (data.status === 'running' || data.paused || data.status === 'interrupted'));
  const onTogglePause = useCallback(() => {
    if (!data || control.isPending) return;
    if (data.paused || data.status === 'interrupted') control.mutate('resume');
    else if (data.status === 'running') control.mutate('pause');
  }, [data, control]);

  const pauseShortcut = useMemo(
    () =>
      canTogglePause
        ? {
            id: 'run.pause',
            keys: 'p',
            description: 'ui.keys.run_pause',
            scope: 'ui.keys.scope.outside_text',
            handler: () => onTogglePause(),
          }
        : null,
    [canTogglePause, onTogglePause],
  );
  const logShortcut = useMemo(
    () => ({
      id: 'run.log',
      keys: 'l',
      description: 'ui.keys.run_log',
      scope: 'ui.keys.scope.outside_text',
      handler: () => setLogOpen((v) => !v),
    }),
    [],
  );
  usePageShortcut(pauseShortcut);
  usePageShortcut(logShortcut);

  const combinedLogLines = useMemo(() => {
    void logTick;
    const ringLines = streamRef.current?.log.snapshot() ?? [];
    if (ringLines.length === 0) return serverLogLines;
    const seen = new Set(serverLogLines);
    return [...serverLogLines, ...ringLines.filter((l) => !seen.has(l))];
  }, [serverLogLines, logTick]);

  const filteredLogLines = useMemo(() => {
    const q = logFilter.trim().toLowerCase();
    return q ? combinedLogLines.filter((l) => l.toLowerCase().includes(q)) : combinedLogLines;
  }, [combinedLogLines, logFilter]);

  const logVirtualizer = useVirtualizer({
    count: filteredLogLines.length,
    getScrollElement: () => logParentRef.current,
    estimateSize: () => 22,
    overscan: 12,
  });

  if (isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] py-6">
        <span className="sr-only">RUN.LIVE</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] py-6">
        <span className="sr-only">RUN.LIVE</span>
        <ErrorPanel
          error={asAppError(error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      </div>
    );
  }

  const reconciled = (data as typeof data & { reconciled?: { reason?: string } | null }).reconciled;
  const openDecisionCount = (data.decisions_open ?? []).length;
  const droppedLogs = streamRef.current?.log.droppedCount ?? 0;
  const vLogs = logVirtualizer.getVirtualItems();

  const rawTiming = data as typeof data & {
    started_at?: string | null;
    created_at?: string | null;
    finished_at?: string | null;
    stage?: string | null;
    record_hash?: string | null;
  };
  const startIso = rawTiming.started_at ?? rawTiming.created_at ?? null;
  const endIso = rawTiming.finished_at ?? null;
  const startMs = startIso ? Date.parse(startIso) : NaN;
  const endMs = endIso ? Date.parse(endIso) : NaN;
  const elapsedSec = Number.isFinite(startMs)
    ? Math.max(0, Math.round(((Number.isFinite(endMs) ? endMs : nowMs) - startMs) / 1000))
    : null;

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-run-live={data.id}>
      <span className="sr-only">RUN.LIVE</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">{data.name}</h1>
          <StatusPill kind={RUN_STATE[data.paused ? 'paused' : data.status] ?? 'info'} />
          {data.is_example ? <Tag>{copy('ui.breadcrumb.state.example')}</Tag> : null}
          {data.banner?.stamp === 'rigid_body' ? <RigidStamp /> : null}
          {isLiveStatus ? <Tag>{copy('results.live.stream_state', { state: streamState })}</Tag> : null}
          {elapsedSec !== null ? <Tag>{copy('results.live.elapsed', { duration: formatDuration(elapsedSec) })}</Tag> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => setLogOpen(true)}>
            {copy('results.live.log_toggle')}
          </Button>
          {data.status === 'running' && !data.paused ? (
            <Button size="sm" onClick={() => control.mutate('pause')} loading={control.isPending}>
              {copy('ui.run.live.pause')}
            </Button>
          ) : null}
          {data.paused || data.status === 'interrupted' ? (
            <Button size="sm" variant="primary" onClick={() => control.mutate('resume')} loading={control.isPending}>
              {copy('ui.run.live.resume')}
            </Button>
          ) : null}
          {data.status === 'running' || data.paused ? (
            <Button size="sm" variant="danger" onClick={() => control.mutate('stop')} loading={control.isPending}>
              {copy('ui.run.live.stop')}
            </Button>
          ) : null}
          {data.status === 'stopped' || data.status === 'failed' ? (
            <Button size="sm" onClick={() => control.mutate('restart')} loading={control.isPending}>
              {copy('ui.run.live.restart')}
            </Button>
          ) : null}
        </div>
      </div>

      {data.status === 'running' || data.paused ? (
        <p className="text-xs text-ink-3" data-control-honesty="">
          {copy('results.live.pause_help')} {stopKeepsPartial ? copy('results.live.stop_keeps') : copy('results.live.stop_discards')}
        </p>
      ) : null}

      {streamState === 'quiet' && isLiveStatus ? <Banner kind="info" title={copy('results.live.stream_quiet')} /> : null}

      {reconciled?.reason ? (
        <Banner kind="heads_up" title={copy('results.live.reconciled', { reason: reconciled.reason })} />
      ) : null}

      {openDecisionCount > 0 ? (
        <Banner kind="decision" title={copy('results.live.decisions_open')}>
          {(data.decisions_open ?? []).map((d) => (d as { title?: string }).title ?? d.question).join(' · ')}
        </Banner>
      ) : null}

      <nav aria-label={copy('ui.run.live.title')} className="flex flex-wrap gap-2 border-b border-line pb-3 text-sm">
        <Link to="/screens/$id/results" params={{ id }} className="no-underline">
          <Button variant="primary" size="sm">
            {copy('ui.run.live.open_results')}
          </Button>
        </Link>
        <Link to="/screens/$id/problems" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_problems', { count: formatCount(data.problems ?? 0) })}</Button>
        </Link>
        <Link to="/screens/$id/consensus" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_consensus')}</Button>
        </Link>
        <Link to="/screens/$id/receipts" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_receipts')}</Button>
        </Link>
        <Link to="/screens/$id/record" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_record')}</Button>
        </Link>
        <Link to="/screens/$id/export" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_export')}</Button>
        </Link>
      </nav>

      {data.summary ? <p className="text-base text-ink">{data.summary}</p> : null}
      {data.sentence_plain ? <p className="text-sm text-ink-2">{data.sentence_plain}</p> : null}

      <RunPipelineStrip
        status={data.status}
        stage={rawTiming.stage}
        paused={data.paused}
        recordHash={rawTiming.record_hash}
        funnel={data.funnel ?? null}
        engines={data.engines ?? []}
      />

      {data.funnel ? (
        <section className="panel space-y-4 p-5" aria-labelledby="run-funnel-title">
          <h2 id="run-funnel-title" className="legend">
            {copy('ui.run.live.funnel')}
          </h2>
          <Funnel counts={{ input: data.funnel.input, prepared: data.funnel.prepared, docked: data.funnel.docked, failed: data.funnel.failed, skipped: data.funnel.skipped }} />
        </section>
      ) : null}

      {liveHits.length > 0 ? (
        <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-4" data-live-top-hits="">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-[600] text-ink">{copy('results.live.top_so_far')}</h2>
            <p className="text-xs text-ink-3">{copy('results.live.top_honesty')}</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-5">
            {liveHits.map((hit) => (
              <Link
                key={`${hit.engine}:${hit.ligand}`}
                to="/screens/$id/results/$ligand"
                params={{ id, ligand: hit.ligand }}
                className="flex flex-col justify-between gap-1 rounded-2 border border-line bg-surface-2 p-2.5 no-underline hover:bg-hover"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-xs font-[600] text-ink">{hit.ligand}</span>
                  <EngineChip engine={hit.engine} />
                </div>
                <div className="text-xs font-[600] text-ink">
                  <Figure
                    figure={
                      hit.scoreFigure ?? {
                        state: 'value',
                        value: hit.score,
                        unit: 'kcal/mol',
                        basis: `live:${hit.engine}:${hit.ligand}`,
                      }
                    }
                    basis={`live:${hit.engine}:${hit.ligand}`}
                    kind="energy"
                  />
                </div>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      <section className="space-y-3">
        <h2 className="legend">{copy('ui.run.live.engines')}</h2>
        <div className="space-y-3">
          {(data.engines ?? []).map((eng) => {
            const hint = laneHints[eng.id];
            const doneCount = hint?.done ?? eng.done;
            const totalCount = hint?.total ?? eng.expected;
            const rate = hint?.rate_per_s !== undefined ? hint.rate_per_s : eng.rate_per_s;
            const eta = hint?.eta_s !== undefined ? hint.eta_s : eng.eta_s;
            // AC-RUN.LIVE-02: if an engine only reports batches without molecule-level counts yet, never fake a percentage.
            const batchOnly = Boolean(
              eng.batches && ((eng as { source?: string }).source === 'batch' || (eng.status === 'running' && doneCount === 0 && eng.batches.total > 0)),
            );
            const fraction = batchOnly ? null : totalCount > 0 ? doneCount / totalCount : 0;
            const style = engineStyle(eng.id);
            // The running pill is the live-state marker (the one thing that may loop, 8.8); the sparkline's newest dot belongs to a running lane only.
            const liveLane = isLiveStatus && !data.paused && eng.status === 'running';
            const history = rateHistory[eng.id] ?? [];

            return (
              <div key={eng.id} className="panel relative space-y-3 p-4 pl-5" data-engine-lane={eng.id}>
                <span aria-hidden="true" className="absolute inset-y-3 left-0 w-[3px] rounded-r-1" style={{ background: style.color }} />
                <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <EngineChip engine={eng.id} full />
                      <StatusPill kind={RUN_STATE[eng.status] ?? 'info'} />
                    </div>
                    {!batchOnly ? (
                      <p className="flex items-baseline gap-2" aria-label={copy('results.live.lane_done', { done: formatCount(doneCount), total: formatCount(totalCount) })}>
                        <span className="font-display text-3xl font-medium leading-none tracking-[-0.015em] text-ink">
                          <AnimatedNumber value={doneCount} format={(n) => formatCount(Math.round(n))} />
                        </span>
                        <span className="num text-sm text-ink-3">/ {formatCount(totalCount)}</span>
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-col items-end gap-1 text-right">
                    <div className="num flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs text-ink-2">
                      {eng.batches ? <span>{copy('ui.run.live.batch', { done: formatCount(eng.batches.done), total: formatCount(eng.batches.total) })}</span> : null}
                      {typeof rate === 'number' ? <span className="readout text-sm text-ink">{copy('ui.run.live.rate', { rate: formatDecimal(rate, 1) })}</span> : null}
                    </div>
                    <Sparkline values={history} label={copy('results.live.lane_rate_label', { engine: style.name })} unit={copy('results.live.lane_unit')} capacity={SPARK_CAPACITY} live={liveLane} />
                    <div className="num flex flex-wrap items-center justify-end gap-x-2 text-xs text-ink-2">
                      {typeof eta === 'number' ? <span>{copy('results.live.lane_eta', { eta: formatDuration(eta) })}</span> : null}
                      {eng.eta_evidence ? <EvidenceChip evidence={eng.eta_evidence} /> : null}
                    </div>
                  </div>
                </div>
                <Progress fraction={fraction} label={eng.id} />
                {batchOnly && eng.batches ? (
                  <p className="text-xs text-ink-3">
                    {copy('results.live.batch_only', {
                      done: formatCount(eng.batches.done),
                      total: formatCount(eng.batches.total),
                    })}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      <Sheet open={logOpen} onOpenChange={setLogOpen} title={copy('results.live.log_title')}>
        <div className="space-y-3">
          {combinedLogLines.length > 0 ? (
            <TextField
              label={copy('results.live.log_filter')}
              labelHidden
              placeholder={copy('results.live.log_filter')}
              value={logFilter}
              onChange={(e) => setLogFilter(e.target.value)}
              type="search"
            />
          ) : null}
          {droppedLogs > 0 ? (
            <p className="text-xs text-ink-3">{copy('results.live.log_dropped', { count: formatCount(droppedLogs) })}</p>
          ) : null}
          {combinedLogLines.length === 0 ? (
            <p className="text-sm text-ink-2">{copy('results.live.log_empty')}</p>
          ) : filteredLogLines.length === 0 ? (
            <p className="text-sm text-ink-2">{copy('results.live.log_no_matches')}</p>
          ) : (
            <div ref={logParentRef} tabIndex={0} role="region" aria-label={copy('results.live.log_title')} className="max-h-[65vh] overflow-auto rounded-2 border border-line bg-inset p-3">
              {vLogs.length > 0 ? (
                <div style={{ height: `${logVirtualizer.getTotalSize()}px`, position: 'relative' }}>
                  {vLogs.map((vi) => (
                    <div
                      key={vi.index}
                      style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vi.start}px)` }}
                      className="mono truncate text-xs text-ink-2"
                    >
                      {filteredLogLines[vi.index]}
                    </div>
                  ))}
                </div>
              ) : (
                <pre className="mono whitespace-pre-wrap text-xs text-ink-2">{filteredLogLines.slice(0, 100).join('\n')}</pre>
              )}
            </div>
          )}
        </div>
      </Sheet>
    </div>
  );
}
