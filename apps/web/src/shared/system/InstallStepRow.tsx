// One part of an install (UX_SPEC 3.6 Install): its state as shape plus word, the phase it is in written out
// (`Downloading 812 MB of 3.6 GB`, `Compiling for your RTX 5070 - this step has no percentage - 3 min 20 s so far`),
// and for a step without a percentage the elapsed time, a line counter and the last log line. A percentage is never
// invented: only a step that knows its bytes shows one (AC-SETUP.INSTALL-02).
import type { ReactNode } from 'react';
import { formatBytes, formatCount, formatDuration, formatRate } from '../lib';
import { copy, copyCode } from '../messages';
import { Progress, StatusPill, type StateKind } from '../ui';
import { installText } from './text';
import type { InstallComponentState, InstallState } from './types';

type ComponentStatus = InstallComponentState['status'];
type StepProgress = InstallComponentState['steps'][number];

export const COMPONENT_KIND: Record<ComponentStatus, StateKind> = {
  waiting: 'queued',
  running: 'running',
  installed: 'done',
  installed_not_working: 'failure',
  failed: 'failure',
  rolled_back: 'stopped',
  skipped: 'skipped',
  not_attempted: 'queued',
  cancelled: 'stopped',
  deferred: 'skipped',
  paused: 'paused',
};

export function componentWord(status: ComponentStatus): string {
  if (status === 'installed_not_working') return installText('S35', 'chip') ?? status;
  return copyCode('install', 'step.status', status, undefined, status);
}

/** The phase line of a step, written the way UX_SPEC 3.6 words it; `gpu` names the card a build is for. */
export function phaseText(step: StepProgress, gpu?: string | null): string {
  const p = step.progress;
  switch (step.phase) {
    case 'downloading': {
      if (p.bytes_done !== null && p.bytes_total !== null && p.rate_bps !== null && p.eta_s !== null) {
        return copy('install.phase.downloading', { done: formatBytes(p.bytes_done), total: formatBytes(p.bytes_total), rate: formatRate(p.rate_bps), eta: formatDuration(p.eta_s) });
      }
      if (p.bytes_done !== null && p.bytes_total !== null) return copy('install.phase.downloading_no_eta', { done: formatBytes(p.bytes_done), total: formatBytes(p.bytes_total) });
      if (p.bytes_done !== null) return copy('install.phase.downloading_open', { done: formatBytes(p.bytes_done) });
      return copy('install.phase.downloading_plain');
    }
    case 'compiling':
      return gpu
        ? copy('install.phase.compiling', { gpu, elapsed: formatDuration(p.elapsed_s) })
        : copy('install.phase.compiling_generic', { elapsed: formatDuration(p.elapsed_s) });
    case 'extracting':
      return copy('install.phase.unpacking');
    case 'linking':
      return copy('install.phase.linking');
    case 'verifying':
    case 'testing':
      return copy('install.phase.checking');
    case 'cloning':
      return copy('install.phase.cloning');
    case 'resolving':
      return copy('install.phase.resolving');
    case 'writing':
      return copy('install.phase.writing');
    default:
      return step.title;
  }
}

/** The fraction of a step that knows its size; null for a step that does not, which then shows time instead. */
export function stepFraction(step: StepProgress): number | null {
  const p = step.progress;
  if (p.indeterminate || p.bytes_total === null || p.bytes_done === null || p.bytes_total <= 0) return null;
  return Math.max(0, Math.min(1, p.bytes_done / p.bytes_total));
}

export interface InstallStepRowProps {
  component: InstallComponentState;
  /** The card a build is for; the phase line says `your graphics card` when unknown. */
  gpu?: string | null;
  /** The part this one waits for, by display name. */
  needsFirst?: string | null;
  /** Display names for part ids, for `Waiting for AutoDock-GPU`. */
  titles?: Record<string, string>;
  /** The page-level stall of the running step. */
  stall?: InstallState['stall'];
  /** A failure card or the System step card for this part. */
  children?: ReactNode;
}

export function InstallStepRow({ component, gpu, needsFirst, titles = {}, stall, children }: InstallStepRowProps) {
  const running = component.steps.find((s) => s.status === 'running' || s.status === 'retrying') ?? null;
  const kind = COMPONENT_KIND[component.status] ?? 'queued';
  const fraction = running ? stepFraction(running) : null;
  const elapsed = running?.progress.elapsed_s ?? 0;
  const lineCount = running?.progress.lines ?? 0;
  const lastLine = running?.progress.last_line ?? null;
  const showStall = Boolean(stall) && component.status === 'running';

  let line: ReactNode = null;
  if (component.status === 'running' && running) {
    line = (
      <div className="space-y-1">
        <p className="text-sm text-ink-2">{running.title}</p>
        <Progress label={phaseText(running, gpu)} fraction={fraction} elapsedSeconds={fraction === null ? elapsed : undefined} />
        {fraction === null ? (
          <p className="mono text-xs text-ink-3" data-heartbeat="">
            <span>{copy('install.step.lines', { count: lineCount, lines: formatCount(lineCount) })}</span>
            {lastLine ? (
              <span aria-hidden="true" data-last-line="">
                {' '}
                – {lastLine}
              </span>
            ) : null}
          </p>
        ) : null}
        {showStall && stall ? (
          <p className="text-sm text-ink" role="status" data-stall="">
            {copy('install.stall.body', { seconds: formatCount(stall.since_s), attempt: stall.attempt, of: stall.max_attempts, delay: formatCount(stall.next_retry_s) })}
          </p>
        ) : null}
      </div>
    );
  } else if (component.status === 'installed') {
    line = (
      <p className="text-sm text-ink-2">
        {copy('install.component.done', { elapsed: component.duration_s === null ? '' : formatDuration(component.duration_s) }).trim()}
        {component.smoke_test && component.smoke_test.status === 'ok' ? <span> – {component.smoke_test.title}</span> : null}
      </p>
    );
  } else if (component.status === 'not_attempted' && component.waiting_for) {
    line = <p className="text-sm text-ink-2">{copy('install.waiting_for.title', { component: titles[component.waiting_for] ?? component.waiting_for })}</p>;
  } else if (component.status === 'waiting') {
    line = <p className="text-sm text-ink-2">{needsFirst ? copy('install.component.waiting_needs', { component: needsFirst }) : copy('install.component.waiting')}</p>;
  } else if (component.status === 'paused') {
    line = <p className="text-sm text-ink-2">{copy('install.step.paused_note')}</p>;
  }

  return (
    <li className="space-y-2 rounded-2 border border-line-2 bg-surface-1 px-4 py-3" data-install-component={component.id} data-status={component.status}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-[500] text-ink">{component.title}</span>
        <StatusPill kind={kind} word={componentWord(component.status)} />
      </div>
      {line}
      {children}
    </li>
  );
}
