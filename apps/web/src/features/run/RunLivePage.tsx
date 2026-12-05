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
  type Notice,
  unwrap,
  type StreamEvent,
  type StreamHandle,
  type StreamState,
} from '../../shared/api';
import { Funnel, RunPipelineStrip, Sparkline, engineStyle } from '../../shared/charts';
import { formatCount, formatDecimal, formatDuration } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { NoticeRow, groupNotices } from '../../shared/notices';
import { useBreadcrumb, useFeature, usePageShortcut, useRunBanner } from '../../shared/shell';
import { LIVE_TOP_K, addLiveHits, hitsFromResultRows, type LiveHitsByEngine, type LiveScoredHit } from './liveHits';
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
import { elapsedSeconds } from './elapsed';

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

/** What a control answers (API_CONTRACT 8.6): the state it left the screen in and, for Pause and Stop, what it does in words. */
interface ControlAnswer {
  message?: string;
  state?: string;
}

type ControlAction = 'pause' | 'resume' | 'stop' | 'restart';

interface ControlsFirstState {
  enabled?: boolean;
  phase?: string | null;
  engine?: string | null;
  controls_done?: number;
  controls_total?: number;
  failed_controls?: string[];
  roc_auc?: number | null;
  passed?: boolean | null;
  by_engine?: Record<string, ControlsFirstState>;
}

function liveScoreKind(unit?: string | null): FigureProps['kind'] {
  if (unit === 'kcal/mol') return 'energy';
  if (unit === 'probability' || unit === 'confidence' || unit === '0 to 1') return 'probability';
  if (unit === 'pKd' || unit === 'pK' || (unit ?? '').includes('IC50')) return 'affinity';
  return 'generic';
}

/**
 * The route component. The live view keeps what the stream told it (lane figures, leading molecules, the log, the controls-first
 * state), so it is keyed by the screen: the command palette's "find screen" moves /screens/A to /screens/B without remounting the
 * route, and B must not show A's counts, rates and molecules (F205).
 */
export function RunLivePage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  return <RunLive key={id} id={id} />;
}

function RunLive({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const stopKeepsPartial = useFeature('stop_keeps_partial');
  const { data, error, isPending, refetch, dataUpdatedAt } = useQuery(runQuery(id));

  const [streamState, setStreamState] = useState<StreamState>('closed');
  const [laneHints, setLaneHints] = useState<Record<string, LiveLaneHint>>({});
  // The last samples of each engine's speed, for its sparkline: at most four a second (8.8), never invented for a finished run.
  const [rateHistory, setRateHistory] = useState<Record<string, number[]>>({});
  const lastSample = useRef<Record<string, number>>({});
  // The best few of each engine since this tab connected: five per engine is all the panel shows, so it is all that is kept (F019).
  const [liveHits, setLiveHits] = useState<LiveHitsByEngine>({});
  const [selectedTopEngine, setSelectedTopEngine] = useState<string>('all');
  const [controlsByEngine, setControlsByEngine] = useState<Record<string, ControlsFirstState>>({});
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

  const engineMetaById = useMemo(() => {
    const map: Record<string, { label?: string | null; unit?: string | null; direction?: 'lower_better' | 'higher_better' | null }> = {};
    for (const eng of data?.engines ?? []) {
      const sm = (eng as { score_meta?: { label?: string | null; unit?: string | null; direction?: 'lower_better' | 'higher_better' | null } | null }).score_meta;
      if (sm) map[eng.id] = sm;
    }
    return map;
  }, [data?.engines]);

  const isLiveStatus = data?.status === 'running' || data?.status === 'queued';

  // The stream's handler reads the lane metadata as it is when an event arrives. The map is a new object whenever the run document is read again
  // (a lane's progress is enough), so it is a ref and not a dependency of the effect below: that would close the stream and open it again on
  // every read, and events arriving in between are missed or replayed (N083).
  const engineMetaRef = useRef(engineMetaById);
  useEffect(() => {
    engineMetaRef.current = engineMetaById;
  }, [engineMetaById]);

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
          if (ev.type === 'run.stage' && (ev as { stage?: string }).stage === 'controls_first') {
            const cf = ev as unknown as {
              state?: string;
              engine?: string | null;
              counts?: { done?: number; total?: number };
              controls_passed?: boolean | null;
              failed_controls?: string[];
              roc_auc?: number | null;
            };
            const engineKey = cf.engine || 'default';
            const passed = typeof cf.controls_passed === 'boolean' ? cf.controls_passed : cf.state === 'done' ? true : cf.state === 'failed' ? false : null;
            setControlsByEngine((prev) => ({
              ...prev,
              [engineKey]: {
                enabled: true,
                phase: cf.state === 'running' ? 'controls' : 'controls_done',
                engine: cf.engine ?? null,
                controls_done: cf.counts?.done,
                controls_total: cf.counts?.total,
                failed_controls: cf.failed_controls ?? [],
                roc_auc: cf.roc_auc ?? null,
                passed,
              },
            }));
            shouldRefetch = true;
          }
          if (ev.type === 'result' && 'ligand' in ev && 'score' in ev) {
            const r = ev as unknown as {
              ligand?: string;
              engine?: string;
              status?: string;
              score?: number | null;
              invalid?: string | null;
              score_figure?: FigureLike & { label?: string | null };
            };
            if (r.status === 'done' && !r.invalid && typeof r.ligand === 'string' && typeof r.engine === 'string' && typeof r.score === 'number' && Number.isFinite(r.score)) {
              const laneMeta = engineMetaRef.current[r.engine];
              incomingHits.push({
                ligand: r.ligand,
                engine: r.engine,
                score: r.score,
                direction: r.score_figure?.direction ?? laneMeta?.direction ?? null,
                unit: r.score_figure?.unit ?? laneMeta?.unit ?? null,
                label: r.score_figure?.label ?? laneMeta?.label ?? null,
                scoreFigure: r.score_figure,
              });
            }
          }
          if (ev.type === 'log.batch') sawLog = true;
        }
        if (Object.keys(updates).length > 0) {
          setLaneHints((prev) => ({ ...prev, ...updates }));
        }
        if (incomingHits.length > 0) setLiveHits((prev) => addLiveHits(prev, incomingHits));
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

  // After a reload the stream replays only what comes next, so "leading molecules" would be the leading ones since this tab
  // connected. Once, when a screen that has scored molecules is opened, start from the server's best rows of each engine (F019).
  const seededRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const scoredSoFar = data?.counts?.done ?? 0;
  const laneIds = (data?.engines ?? []).map((eng) => eng.id).join('\n');
  useEffect(() => {
    if (!isLiveStatus || seededRef.current || scoredSoFar === 0 || laneIds === '') return;
    seededRef.current = true;
    void Promise.all(
      laneIds.split('\n').map(async (engine) => {
        try {
          const res = await api.GET('/api/runs/{id}/results', { params: { path: { id }, query: { sort: `${engine}.score:best`, limit: LIVE_TOP_K } } });
          return hitsFromResultRows(engine, (res.data as { rows?: unknown } | undefined)?.rows);
        } catch {
          return []; // the live preview is a convenience: the stream still fills it
        }
      }),
    ).then((lists) => {
      const seeded = lists.flat();
      if (mountedRef.current && seeded.length > 0) setLiveHits((prev) => addLiveHits(prev, seeded));
    });
  }, [id, isLiveStatus, scoredSoFar, laneIds]);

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

  // What Stop answered about what it discards ("the molecule in progress is discarded and will be redone if you continue").
  // The run document carries `stopping` until the screen has ended; the sentence is only in the answer.
  const [stopNote, setStopNote] = useState<string | null>(null);
  useEffect(() => {
    setStopNote(null);
  }, [data?.status, data?.paused]);

  // Resume continues a PAUSED screen (a gate in the running process). A screen that is not running (interrupted, stopped, failed) has
  // no process to resume: Continue is the restart, from the stored plan (UX_SPEC 6.1, API_CONTRACT 8.6). A refusal is shown (F198, F206).
  const control = useMutation({
    mutationFn: async (action: ControlAction): Promise<ControlAnswer> => {
      const body = { params: { path: { id } }, body: {} };
      if (action === 'pause') return unwrap(await api.POST('/api/runs/{id}/pause', body)) as ControlAnswer;
      if (action === 'resume') return unwrap(await api.POST('/api/runs/{id}/resume', body)) as ControlAnswer;
      if (action === 'stop') return unwrap(await api.POST('/api/runs/{id}/stop', body)) as ControlAnswer;
      return (unwrap(await api.POST('/api/runs/{id}/restart', body)) ?? {}) as ControlAnswer;
    },
    onSuccess: (answer, action) => {
      setStopNote(action === 'stop' && typeof answer?.message === 'string' ? answer.message : null);
      void queryClient.invalidateQueries({ queryKey: keys.run(id) });
    },
    // A refusal usually means the screen changed state under the page (it ended while Stop was pressed): read it again.
    onError: () => void queryClient.invalidateQueries({ queryKey: keys.run(id) }),
  });
  const pendingAction: ControlAction | null = control.isPending ? (control.variables ?? null) : null;

  const canResume = Boolean(data && data.paused && !data.stopping);
  const canPause = Boolean(data && data.status === 'running' && !data.paused && !data.stopping && !data.pausing);
  const canTogglePause = canPause || canResume;
  const { mutate: sendControl, isPending: controlPending } = control;
  const onTogglePause = useCallback(() => {
    if (controlPending) return;
    if (canResume) sendControl('resume');
    else if (canPause) sendControl('pause');
  }, [canPause, canResume, controlPending, sendControl]);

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

  const hitsByEngine = useMemo(() => {
    const order: string[] = [];
    for (const eng of data?.engines ?? []) {
      if ((liveHits[eng.id]?.length ?? 0) > 0) order.push(eng.id);
    }
    for (const engId of Object.keys(liveHits)) {
      if ((liveHits[engId]?.length ?? 0) > 0 && !order.includes(engId)) order.push(engId);
    }
    return order.map((engId) => {
      const items = (liveHits[engId] ?? []).slice(0, LIVE_TOP_K);       // already best first (liveHits.ts)
      const laneMeta = engineMetaById[engId];
      const sample = items.find((h) => h.direction || h.unit || h.label) ?? items[0];
      const direction: 'lower_better' | 'higher_better' = sample?.direction ?? laneMeta?.direction ?? 'lower_better';
      const unit = sample?.unit ?? laneMeta?.unit ?? '';
      const label = sample?.label ?? laneMeta?.label ?? null;
      return { engine: engId, direction, unit, label, hits: items };
    });
  }, [liveHits, data?.engines, engineMetaById]);

  const visibleHitGroups = useMemo(() => {
    if (selectedTopEngine === 'all' || !hitsByEngine.some((g) => g.engine === selectedTopEngine)) {
      return hitsByEngine;
    }
    return hitsByEngine.filter((g) => g.engine === selectedTopEngine);
  }, [hitsByEngine, selectedTopEngine]);

  const controlsFirstMeta = (data as typeof data & { controls_first?: ControlsFirstState | null } | undefined)?.controls_first ?? null;
  const activeControlsFirst = useMemo<ControlsFirstState | null>(() => {
    const mergedByEngine: Record<string, ControlsFirstState> = {
      ...(controlsFirstMeta?.by_engine ?? {}),
      ...controlsByEngine,
    };
    const entries = Object.values(mergedByEngine);
    if (entries.length === 0) return controlsFirstMeta;
    const failedSet = new Set<string>();
    const aucs: number[] = [];
    let anyFailed = false;
    let anyPending = false;
    let maxTotal = controlsFirstMeta?.controls_total;
    for (const entry of entries) {
      for (const c of entry.failed_controls ?? []) failedSet.add(c);
      if (typeof entry.roc_auc === 'number' && Number.isFinite(entry.roc_auc)) aucs.push(entry.roc_auc);
      if (entry.passed === false) anyFailed = true;
      else if (entry.passed !== true) anyPending = true;
      if (typeof entry.controls_total === 'number') {
        maxTotal = typeof maxTotal === 'number' ? Math.max(maxTotal, entry.controls_total) : entry.controls_total;
      }
    }
    const failedControls = Array.from(failedSet).sort();
    const passed = anyFailed ? false : anyPending ? null : true;
    const rocAuc = aucs.length > 0 ? Math.min(...aucs) : null;
    const controlsDone =
      entries.length === 1
        ? (entries[0]?.controls_done ?? controlsFirstMeta?.controls_done)
        : typeof maxTotal === 'number'
          ? Math.max(0, maxTotal - failedControls.length)
          : controlsFirstMeta?.controls_done;
    return {
      enabled: true,
      phase: anyPending ? 'controls' : 'controls_done',
      engine: entries[entries.length - 1]?.engine ?? controlsFirstMeta?.engine ?? null,
      controls_done: controlsDone,
      controls_total: maxTotal,
      failed_controls: failedControls,
      roc_auc: rocAuc,
      passed,
      by_engine: mergedByEngine,
    };
  }, [controlsFirstMeta, controlsByEngine]);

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
  // `resumable` is the server's own answer (interrupted, stopped or failed, with no process); the states are the fallback for an older server.
  const resumable = (data as typeof data & { resumable?: boolean }).resumable ?? ['interrupted', 'stopped', 'failed'].includes(data.status);
  const canContinue = resumable && data.active !== true;
  const stopping = Boolean(data.stopping);
  const pausing = data.status === 'running' && !data.paused ? (data.pausing ?? null) : null;
  const finishedResults = data.counts?.done ?? 0;
  const openDecisionCount = (data.decisions_open ?? []).length;
  const droppedLogs = streamRef.current?.log.droppedCount ?? 0;
  const vLogs = logVirtualizer.getVirtualItems();

  const rawTiming = data as typeof data & {
    elapsed_s?: number | null;
    stage?: string | null;
    record_hash?: string | null;
    notices?: Notice[];
    notices_total?: number;
  };
  // The server's figure for how long the screen has worked (see ./elapsed): not a difference of two timestamps on two clocks.
  const elapsedSec = elapsedSeconds({
    serverElapsed: rawTiming.elapsed_s,
    live: data.status === 'running' && !data.paused,
    snapshotAtMs: dataUpdatedAt,
    nowMs,
  });
  // Heads-ups the engines raised while the screen ran (a capture on a zinc pseudo-atom, a search that ended at its limit):
  // the Problems count does not include them, so they are said here, grouped by cause.
  const runNotices = rawTiming.notices ?? [];
  const noticesTotal = Math.max(rawTiming.notices_total ?? 0, runNotices.length);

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
            <Button
              size="sm"
              onClick={() => control.mutate('pause')}
              loading={pendingAction === 'pause'}
              disabledReason={
                stopping
                  ? copy('results.live.stopping_reason_pause')
                  : pausing
                    ? typeof pausing.eta_s === 'number'
                      ? copy('results.live.pausing_reason_eta', { waiting_for: pausing.waiting_for ?? '', eta: formatDuration(pausing.eta_s) })
                      : copy('results.live.pausing_reason', { waiting_for: pausing.waiting_for ?? '' })
                    : undefined
              }
            >
              {copy('ui.run.live.pause')}
            </Button>
          ) : null}
          {data.paused ? (
            <Button
              size="sm"
              variant="primary"
              onClick={() => control.mutate('resume')}
              loading={pendingAction === 'resume'}
              disabledReason={stopping ? copy('results.live.stopping_reason_resume') : undefined}
            >
              {copy('ui.run.live.resume')}
            </Button>
          ) : null}
          {data.status === 'running' || data.paused ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => control.mutate('stop')}
              loading={pendingAction === 'stop'}
              disabledReason={stopping ? copy('results.live.stopping_reason_stop') : undefined}
            >
              {copy('ui.run.live.stop')}
            </Button>
          ) : null}
          {canContinue ? (
            <Button size="sm" variant="primary" onClick={() => control.mutate('restart')} loading={pendingAction === 'restart'}>
              {copy('ui.run.live.continue')}
            </Button>
          ) : null}
        </div>
      </div>

      {control.error ? <ErrorPanel alert error={asAppError(control.error)} /> : null}

      {data.status === 'running' || data.paused ? (
        <p className="text-xs text-ink-3" data-control-honesty="">
          {copy('results.live.pause_help')} {stopKeepsPartial ? copy('results.live.stop_keeps') : copy('results.live.stop_discards')}
        </p>
      ) : null}

      {stopNote || stopping ? <Banner kind="info" live="status" title={stopNote ?? copy('results.live.stopping_banner')} /> : null}

      {canContinue ? (
        <p className="text-xs text-ink-3" data-continue-help="">
          {finishedResults > 0
            ? copy('results.live.continue_help', { count: finishedResults, done: formatCount(finishedResults) })
            : copy('results.live.continue_help_none')}
        </p>
      ) : null}

      {data.status === 'interrupted' && !reconciled?.reason ? <Banner kind="heads_up" title={copy('results.live.interrupted')} /> : null}

      {streamState === 'quiet' && isLiveStatus ? <Banner kind="info" title={copy('results.live.stream_quiet')} /> : null}

      {reconciled?.reason ? (
        <Banner kind="heads_up" title={copy('results.live.reconciled', { reason: reconciled.reason })} />
      ) : null}

      {runNotices.length > 0 ? (
        <section className="space-y-2" data-run-notices="" aria-labelledby="run-notices-title">
          <h2 id="run-notices-title" className="legend">
            {copy('results.live.notices_title')}
          </h2>
          <ul className="space-y-2">
            {groupNotices(runNotices).map((group) => (
              <NoticeRow key={group.key} notice={group.notices[0]!} count={group.notices.length} />
            ))}
          </ul>
          {noticesTotal > runNotices.length ? (
            <p className="text-xs text-ink-3">
              {copy('results.live.notices_more', { shown: formatCount(runNotices.length), total: formatCount(noticesTotal) })}
            </p>
          ) : null}
        </section>
      ) : null}

      {openDecisionCount > 0 ? (
        <Banner kind="decision" title={copy('results.live.decisions_open')}>
          {(data.decisions_open ?? []).map((d) => (d as { title?: string }).title ?? d.question).join(' · ')}
        </Banner>
      ) : null}

      {activeControlsFirst?.enabled ? (
        <div data-testid="controls-first-banner" data-controls-passed={activeControlsFirst.passed === false ? 'false' : activeControlsFirst.passed === true ? 'true' : 'pending'}>
          {activeControlsFirst.passed === false ? (
            <Banner
              kind="heads_up"
              title={copy('results.live.controls_first_failed', {
                detail:
                  activeControlsFirst.failed_controls && activeControlsFirst.failed_controls.length > 0
                    ? activeControlsFirst.failed_controls.join(', ')
                    : typeof activeControlsFirst.roc_auc === 'number'
                      ? `ROC-AUC ${formatDecimal(activeControlsFirst.roc_auc, 2)}`
                      : 'control check',
              })}
            />
          ) : activeControlsFirst.passed === true ? (
            <Banner
              kind="info"
              title={
                typeof activeControlsFirst.roc_auc === 'number'
                  ? copy('results.live.controls_first_passed_auc', {
                      done: formatCount(activeControlsFirst.controls_done ?? activeControlsFirst.controls_total ?? 0),
                      total: formatCount(activeControlsFirst.controls_total ?? activeControlsFirst.controls_done ?? 0),
                      auc: formatDecimal(activeControlsFirst.roc_auc, 2),
                    })
                  : copy('results.live.controls_first_passed', {
                      done: formatCount(activeControlsFirst.controls_done ?? activeControlsFirst.controls_total ?? 0),
                      total: formatCount(activeControlsFirst.controls_total ?? activeControlsFirst.controls_done ?? 0),
                    })
              }
            />
          ) : (
            <Banner
              kind="info"
              title={copy('results.live.controls_first_running', {
                count: formatCount(activeControlsFirst.controls_total ?? 0),
              })}
            />
          )}
        </div>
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

      {hitsByEngine.length > 0 ? (
        <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-4" data-live-top-hits="">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-[600] text-ink">{copy('results.live.top_so_far')}</h2>
            <p className="text-xs text-ink-3">{copy('results.live.top_honesty')}</p>
          </div>
          {hitsByEngine.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={copy('results.live.top_filter_label')} data-live-engine-filter="">
              <Button
                size="sm"
                variant={selectedTopEngine === 'all' ? 'primary' : 'ghost'}
                onClick={() => setSelectedTopEngine('all')}
              >
                {copy('results.live.top_all_engines')}
              </Button>
              {hitsByEngine.map((group) => (
                <Button
                  key={group.engine}
                  size="sm"
                  variant={selectedTopEngine === group.engine ? 'primary' : 'ghost'}
                  onClick={() => setSelectedTopEngine(group.engine)}
                >
                  <EngineChip engine={group.engine} full />
                </Button>
              ))}
            </div>
          ) : null}
          <div className="space-y-3">
            {visibleHitGroups.map((group) => (
              <div key={group.engine} className="space-y-2" data-live-engine-group={group.engine}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <EngineChip engine={group.engine} full />
                    {group.label ? <span className="font-[500] text-ink">{group.label}</span> : null}
                    {group.unit ? <span className="unit text-ink-3">({group.unit})</span> : null}
                  </div>
                  <span className="text-ink-3">
                    {group.direction === 'higher_better' ? `↑ ${copy('results.grid.dir_higher')}` : `↓ ${copy('results.grid.dir_lower')}`}
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-5">
                  {group.hits.map((hit) => {
                    const hitUnit = hit.scoreFigure?.unit ?? hit.unit ?? group.unit ?? '';
                    const hitFigure: FigureLike =
                      hit.scoreFigure && typeof hit.scoreFigure === 'object' && 'state' in hit.scoreFigure && hit.scoreFigure.state
                        ? hit.scoreFigure
                        : {
                            state: 'value',
                            value: hit.score,
                            unit: hitUnit,
                            direction: hit.direction ?? group.direction,
                            basis: `live:${hit.engine}:${hit.ligand}`,
                          };
                    return (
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
                            figure={hitFigure}
                            basis={hitFigure.basis ?? `live:${hit.engine}:${hit.ligand}`}
                            kind={liveScoreKind(hitUnit)}
                            decimals={hitUnit === 'confidence' || hitUnit === 'probability' ? 3 : undefined}
                          />
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </div>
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
