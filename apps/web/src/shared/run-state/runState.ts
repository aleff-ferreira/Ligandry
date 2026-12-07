// What a screen's run document says about whether the numbers built from its results are final (F203), and how far it got.
// The server's run states (API_CONTRACT 8.3): queued, running (with `paused` set once the gate is reached), done, stopped,
// interrupted (found running with no process after a restart) and failed. A stopped, interrupted or failed screen is partial
// by design; a live one is partial until it ends. The page that reads a screen's results says so (RunStateNotice).
import { formatCount } from '../lib';
import { copy } from '../messages';

export type RunPhase = 'queued' | 'running' | 'paused' | 'stopped' | 'interrupted' | 'failed' | 'finished' | 'unknown';

/** The fields of a run document (or a run list row) this module reads. */
export interface RunStateDoc {
  status?: string | null;
  paused?: boolean | null;
  counts?: { done?: number | null } | null;
  /** Only the run document has it. */
  expected?: { ligands?: number | null; pairs?: number | null; per_engine?: Record<string, number> | null } | null;
  /** The molecule count; with the engine ids it stands in for `expected` on a run list row. */
  total?: number | null;
  engines?: ReadonlyArray<unknown> | null;
}

export function runPhase(run: RunStateDoc | null | undefined): RunPhase {
  switch (run?.status) {
    case 'queued':
      return 'queued';
    case 'running':
      return run.paused ? 'paused' : 'running';
    case 'stopped':
      return 'stopped';
    case 'interrupted':
      return 'interrupted';
    case 'failed':
      return 'failed';
    case 'done':
    case 'finished':
      return 'finished';
    default:
      return 'unknown';
  }
}

/** The screen may still change what its results say (a paused one can be resumed). */
export function isLivePhase(phase: RunPhase): boolean {
  return phase === 'queued' || phase === 'running' || phase === 'paused';
}

/** The results describe only part of the screen: it is live, or it ended before the end. */
export function isPartialPhase(phase: RunPhase): boolean {
  return isLivePhase(phase) || phase === 'stopped' || phase === 'interrupted' || phase === 'failed';
}

export interface RunProgress {
  done: number;
  total: number;
  /** More than one engine: `total` counts molecule and engine pairs. */
  engines: number;
}

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/** Finished results against the pairs the screen expects; null when the total is not known. */
export function runProgress(run: RunStateDoc | null | undefined): RunProgress | null {
  if (!run) return null;
  const perEngine = run.expected?.per_engine ? Object.keys(run.expected.per_engine).length : 0;
  const engines = Math.max(1, perEngine || (Array.isArray(run.engines) ? run.engines.length : 0));
  const total = count(run.expected?.pairs) ?? (count(run.total) !== null ? (count(run.total) as number) * engines : null);
  if (total === null || total <= 0) return null;
  return { done: count(run.counts?.done) ?? 0, total, engines };
}

export function progressText(progress: RunProgress | null): string | null {
  if (!progress) return null;
  const params = { done: formatCount(progress.done), total: formatCount(progress.total) };
  return progress.engines > 1 ? copy('results.partial.progress_pairs', params) : copy('results.partial.progress_molecules', params);
}
