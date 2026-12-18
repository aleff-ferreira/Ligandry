// A study that has not finished: where it is in the six stages, how far overall (weighted by what each stage is expected to take, so the bar does not stall on a
// stage that is short), how long it should still take, and what the simulation is saying. The server's job is the truth and is polled; the event stream adds the
// estimate of the time left and the log lines as they arrive.
// @copy-sections: results.cabs
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CABS_STAGES, jobQuery, LogRing, openStream, type CabsStudyDocument, type StreamHandle } from '../../shared/api';
import { EstimateCard } from '../../shared/estimate';
import { formatDuration } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { Legend, Progress, StateGlyph, cn, type StateKind } from '../../shared/ui';
import { stageDetail, stageRows, stageWord, statusView, type StageState } from './model';

const GLYPH: Record<StageState, StateKind> = { done: 'done', running: 'running', pending: 'queued' };
const STATE_WORD: Record<StageState, () => string> = {
  done: () => copy('results.cabs.stage.state_done'),
  running: () => copy('results.cabs.stage.state_running'),
  pending: () => copy('results.cabs.stage.state_pending'),
};

/** Follows the job of a study: its progress by polling, and the time left and the log by the event stream. */
export function useStudyFollow(study: CabsStudyDocument) {
  const live = statusView(study.status).live;
  const jobId = study.job_id;
  const job = useQuery({ ...jobQuery(jobId ?? ''), enabled: live && Boolean(jobId), retry: false, refetchInterval: live ? 800 : false });
  const [eta, setEta] = useState<number | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const ring = useRef(new LogRing(500));
  useEffect(() => {
    if (!live || !jobId) return undefined;
    ring.current.clear();
    const handle: StreamHandle = openStream({
      url: `/api/jobs/${encodeURIComponent(jobId)}/events`,
      scope: `cabs-${jobId}`,
      onEvents: (events) => {
        let added = false;
        for (const event of events) {
          if (event.type === 'job.progress' && typeof event.eta_s === 'number') setEta(event.eta_s);
          if (event.type === 'job.log') {
            ring.current.push(event.lines);
            added = true;
          }
        }
        if (added) setLines(ring.current.snapshot());
      },
    });
    return () => handle.close();
  }, [live, jobId]);
  const progress = job.data?.progress;
  const total = progress?.total ?? 0;
  const fraction = progress && total > 0 && progress.done !== null ? Math.min(1, progress.done / total) : null;
  return { fraction, eta, lines, stage: progress?.phase ?? study.stage, elapsed: progress?.elapsed_s ?? null };
}

export function RunningView({ study }: { study: CabsStudyDocument }) {
  const follow = useStudyFollow(study);
  const queued = study.status === 'queued';
  const rows = useMemo(() => stageRows(study.estimate, queued ? null : follow.stage, queued ? 0 : follow.fraction), [study.estimate, queued, follow.stage, follow.fraction]);
  const expected = study.estimate?.seconds.typical ?? null;
  const left = follow.eta ?? (expected !== null && follow.fraction !== null ? expected * (1 - follow.fraction) : null);
  const [showLog, setShowLog] = useState(false);
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_23rem]" data-cabs-running={study.status}>
      <section className="panel space-y-5 p-5" aria-labelledby="cabs-progress-title">
        <div className="space-y-1">
          <Legend as="p">{copy('results.cabs.running.legend')}</Legend>
          <h2 id="cabs-progress-title" className="font-display text-xl font-medium tracking-[-0.01em] text-ink">
            {queued ? copy('results.cabs.running.queued') : copy('results.cabs.running.title')}
          </h2>
        </div>
        <Progress
          label={copy('results.cabs.running.overall')}
          fraction={queued ? null : follow.fraction}
          elapsedSeconds={follow.elapsed ?? undefined}
          detail={left !== null ? copy('results.cabs.running.left', { time: formatDuration(left) }) : undefined}
          estimate={left !== null}
        />
        <ol className="space-y-0" aria-label={copy('results.cabs.running.stages')}>
          {rows.map((row, i) => (
            <li key={row.id} className="relative flex gap-3 pb-5 last:pb-0" data-stage={row.id} data-stage-state={row.state} aria-current={row.state === 'running' ? 'step' : undefined}>
              <div className="flex flex-col items-center">
                <StateGlyph kind={GLYPH[row.state]} size={20} className={row.state === 'pending' ? 'text-ink-3' : 'text-ink'} />
                {i < CABS_STAGES.length - 1 ? <span className={cn('mt-1.5 w-px flex-1', row.state === 'done' ? 'bg-ink-3' : 'bg-line-2')} aria-hidden="true" /> : null}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className={cn('font-[500]', row.state === 'pending' ? 'text-ink-2' : 'text-ink')}>
                    {stageWord(row.id)}
                    <span className="sr-only">, {STATE_WORD[row.state]()}</span>
                  </span>
                  <span className="num text-xs text-ink-3">{copy('results.cabs.running.expected', { time: formatDuration(row.seconds) })}</span>
                </div>
                <p className="text-sm text-ink-2">{stageDetail(row.id)}</p>
                {row.state === 'running' ? (
                  <div className="h-1 w-full overflow-hidden rounded-pill bg-surface-3" aria-hidden="true">
                    <div className="chart-fill h-full bg-ink" style={{ width: `${Math.round(row.fraction * 100)}%`, transition: 'width var(--dur-3) var(--ease-out)' }} />
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
        <div className="border-t border-line pt-3">
          <button type="button" className="text-sm text-ink-2 underline underline-offset-4 hover:text-ink" aria-expanded={showLog} onClick={() => setShowLog((v) => !v)} data-cabs-log-toggle="">
            {showLog ? copy('results.cabs.running.log_hide') : copy('results.cabs.running.log_show', { count: follow.lines.length })}
          </button>
          {showLog ? (
            <pre className="panel-well mono mt-2 max-h-64 overflow-auto p-3 text-xs text-ink-2" tabIndex={0} aria-label={copy('results.cabs.running.log')} data-cabs-log="">
              {follow.lines.length > 0 ? follow.lines.join('\n') : copy('results.cabs.running.log_empty')}
            </pre>
          ) : null}
        </div>
      </section>
      {study.estimate ? <EstimateCard estimate={study.estimate} variant="compact" heading={copy('results.cabs.running.estimate_heading')} /> : null}
    </div>
  );
}
