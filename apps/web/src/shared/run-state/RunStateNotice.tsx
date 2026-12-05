// The notice a page of results carries while the screen behind it is not over, or ended before the end (F203): a hit list, a
// rank, an enrichment curve or an export built from half a screen must not be read as the answer for the whole set.
import { Link } from '@tanstack/react-router';
import { copy } from '../messages';
import { Banner } from '../ui';
import { isLivePhase, isPartialPhase, progressText, runPhase, runProgress, type RunPhase, type RunStateDoc } from './runState';

const TITLE: Partial<Record<RunPhase, () => string>> = {
  queued: () => copy('results.partial.queued.title'),
  running: () => copy('results.partial.running.title'),
  paused: () => copy('results.partial.paused.title'),
  stopped: () => copy('results.partial.stopped.title'),
  interrupted: () => copy('results.partial.interrupted.title'),
  failed: () => copy('results.partial.failed.title'),
};

/** What the page holds: ranks, hits and charts (`results`), or the files an export would write (`export`). */
export type NoticeAbout = 'results' | 'export';

function effectOf(phase: RunPhase, about: NoticeAbout): string {
  if (about === 'export') {
    if (phase === 'queued' || phase === 'running') return copy('results.partial.export_live_effect');
    return phase === 'paused' ? copy('results.partial.export_paused_effect') : copy('results.partial.export_ended_effect');
  }
  if (phase === 'queued' || phase === 'running') return copy('results.partial.live_effect');
  if (phase === 'paused') return copy('results.partial.paused_effect');
  return copy('results.partial.ended_effect');
}

export interface RunStateNoticeProps {
  id: string;
  run: (RunStateDoc & { name?: string }) | null | undefined;
  about?: NoticeAbout;
  /** Name the screen in the title, for a page that shows more than one (Compare). */
  named?: boolean;
  className?: string;
}

export function RunStateNotice({ id, run, about = 'results', named = false, className }: RunStateNoticeProps) {
  const phase = runPhase(run);
  if (!isPartialPhase(phase)) return null;
  const progress = progressText(runProgress(run));
  const sentence = progress ? `${TITLE[phase]?.() ?? ''}: ${progress}.` : `${TITLE[phase]?.() ?? ''}.`;
  const title = named && run?.name ? copy('results.partial.named_title', { name: run.name, title: sentence }) : sentence;
  return (
    <div data-run-state={phase} data-run-state-id={id} className={className}>
      <Banner
        kind={isLivePhase(phase) ? 'info' : 'heads_up'}
        title={title}
        actions={
          <Link to="/screens/$id" params={{ id }} className="text-sm text-ink underline underline-offset-2">
            {copy('results.partial.open_live')}
          </Link>
        }
      >
        {effectOf(phase, about)}
      </Banner>
    </div>
  );
}
