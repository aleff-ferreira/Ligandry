// RunPipelineStrip: interactive 5-stage pipeline telemetry strip (Queued -> Preparation -> Docking -> Ranking -> Sealed record)
// with proportional segmented molecule funnel bar for RUN.LIVE.
// @copy-domains: results
import { formatCount } from '../lib';
import { copy } from '../messages';
import { StatusPill, cn, type StateKind } from '../ui';

export interface RunPipelineStageInput {
  status: string;
  stage?: string | null;
  paused?: boolean;
  recordHash?: string | null;
  funnel?: {
    input: number;
    prepared: number;
    docked: number;
    failed: number;
    skipped: number;
  } | null;
  engines?: Array<{
    id: string;
    status: string;
    done: number;
    expected: number;
  }>;
}

type StageId = 'queued' | 'prep' | 'docking' | 'ranking' | 'sealed';

/** Diagonal stripes over the failure colour: a failed molecule is not told apart by colour alone. The stripes are the page's own background, so they follow the theme. */
const FAILED_HATCH = 'repeating-linear-gradient(135deg, transparent 0 3px, var(--bg-1) 3px 5px)';

function computeStages(input: RunPipelineStageInput): Array<{ id: StageId; label: string; state: StateKind }> {
  const { status, stage, paused, recordHash, funnel, engines = [] } = input;
  const isTerminalDone = status === 'done';
  const isFailed = status === 'failed';
  const isStopped = status === 'stopped' || status === 'interrupted';
  const anyEngineRunning = engines.some((e) => e.status === 'running');
  const allEnginesDone = engines.length > 0 && engines.every((e) => e.status === 'done');
  const prepDone =
    isTerminalDone ||
    anyEngineRunning ||
    allEnginesDone ||
    stage === 'engine' ||
    stage === 'docking' ||
    Boolean(funnel && funnel.prepared > 0 && funnel.docked > 0);
  const prepActive = !prepDone && status === 'running' && (stage === 'prep' || !anyEngineRunning);
  const dockingDone = isTerminalDone || allEnginesDone;
  const dockingActive = !dockingDone && (anyEngineRunning || (status === 'running' && prepDone));
  const rankingDone = isTerminalDone;
  const sealedDone = isTerminalDone && Boolean(recordHash);

  const resolveState = (done: boolean, active: boolean): StateKind => {
    if (done) return 'done';
    if (active) {
      if (paused) return 'paused';
      if (isFailed) return 'failure';
      if (isStopped) return 'stopped';
      return 'running';
    }
    if (isFailed) return 'not_available';
    if (isStopped) return 'stopped';
    return 'queued';
  };

  return [
    {
      id: 'queued',
      label: copy('results.live.stage.queued'),
      state: status === 'queued' ? (paused ? 'paused' : 'running') : 'done',
    },
    {
      id: 'prep',
      label: copy('results.live.stage.prep'),
      state: resolveState(prepDone, prepActive),
    },
    {
      id: 'docking',
      label: copy('results.live.stage.docking'),
      state: resolveState(dockingDone, dockingActive),
    },
    {
      id: 'ranking',
      label: copy('results.live.stage.ranking'),
      state: resolveState(rankingDone, false),
    },
    {
      id: 'sealed',
      label: copy('results.live.stage.sealed'),
      state: resolveState(sealedDone, isTerminalDone && !sealedDone),
    },
  ];
}

export function RunPipelineStrip(props: RunPipelineStageInput) {
  const stages = computeStages(props);
  const funnel = props.funnel;
  const inputTotal = Math.max(1, funnel?.input ?? 0);
  const dockedPct = funnel ? Math.min(100, Math.max(0, (funnel.docked / inputTotal) * 100)) : 0;
  const skippedPct = funnel ? Math.min(100 - dockedPct, Math.max(0, (funnel.skipped / inputTotal) * 100)) : 0;
  const failedPct = funnel ? Math.min(100 - dockedPct - skippedPct, Math.max(0, (funnel.failed / inputTotal) * 100)) : 0;
  const prepWaitPct = Math.max(0, 100 - dockedPct - skippedPct - failedPct);
  const waiting = funnel ? Math.max(0, funnel.input - funnel.docked - funnel.failed - funnel.skipped) : 0;

  return (
    <section
      aria-label={copy('results.live.pipeline_label')}
      className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-4"
      data-pipeline-strip=""
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-[600] uppercase tracking-[0.02em] text-ink-3">{copy('results.live.pipeline_label')}</h2>
        {funnel ? (
          <p className="num text-xs text-ink-2">
            {copy('ui.run.live.funnel_line', {
              input: formatCount(funnel.input),
              prepared: formatCount(funnel.prepared),
              docked: formatCount(funnel.docked),
              failed: formatCount(funnel.failed),
              skipped: formatCount(funnel.skipped),
            })}
          </p>
        ) : null}
      </div>

      <ol className="grid gap-2 sm:grid-cols-5">
        {stages.map((st, idx) => {
          const isCurrent = st.state === 'running' || st.state === 'paused';
          const isDone = st.state === 'done';
          return (
            <li
              key={st.id}
              data-pipeline-stage={st.id}
              data-stage-state={st.state}
              className={cn(
                'flex flex-col justify-between gap-1.5 rounded-2 border px-3 py-2.5',
                isCurrent ? 'border-ink bg-surface-2' : isDone ? 'border-line-2 bg-surface-1' : 'border-line bg-inset',
              )}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="num text-xs font-[500] text-ink-3">{idx + 1}</span>
                <StatusPill kind={st.state} className="text-xs" />
              </div>
              <span className={cn('text-sm', isCurrent ? 'font-[600] text-ink' : isDone ? 'font-[500] text-ink' : 'text-ink-2')}>
                {st.label}
              </span>
            </li>
          );
        })}
      </ol>

      {funnel && funnel.input > 0 ? (
        <div className="space-y-1.5" data-funnel-bar="">
          <div className="flex h-2.5 w-full overflow-hidden rounded-pill border border-line bg-inset" role="img" aria-label={copy('ui.run.live.funnel')}>
            {dockedPct > 0 ? (
              <div
                data-funnel-segment="docked"
                style={{ width: `${dockedPct}%` }}
                className="h-full bg-ink"
                title={`${copy('results.live.funnel_docked')}: ${formatCount(funnel.docked)}`}
              />
            ) : null}
            {skippedPct > 0 ? (
              <div
                data-funnel-segment="skipped"
                style={{ width: `${skippedPct}%` }}
                className="h-full bg-ink-3"
                title={`${copy('results.live.funnel_skipped')}: ${formatCount(funnel.skipped)}`}
              />
            ) : null}
            {failedPct > 0 ? (
              <div
                data-funnel-segment="failed"
                style={{ width: `${failedPct}%`, backgroundImage: FAILED_HATCH }}
                className="h-full bg-crit"
                title={`${copy('results.live.funnel_failed')}: ${formatCount(funnel.failed)}`}
              />
            ) : null}
            {prepWaitPct > 0 ? (
              <div data-funnel-segment="waiting" style={{ width: `${prepWaitPct}%` }} className="h-full" title={`${copy('results.live.funnel_waiting')}: ${formatCount(waiting)}`} />
            ) : null}
          </div>
          {/* The words that key the colours (the counts are in the line above): a failed molecule is a hatch and a word as well as a colour. */}
          <p data-funnel-legend="" aria-hidden="true" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2 rounded-1 bg-ink" />
              {copy('results.live.funnel_docked')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2 rounded-1 bg-crit" style={{ backgroundImage: FAILED_HATCH }} />
              {copy('results.live.funnel_failed')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2 rounded-1 bg-ink-3" />
              {copy('results.live.funnel_skipped')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2 rounded-1 bg-inset ring-1 ring-line-2" />
              {copy('results.live.funnel_waiting')}
            </span>
          </p>
        </div>
      ) : null}
    </section>
  );
}
