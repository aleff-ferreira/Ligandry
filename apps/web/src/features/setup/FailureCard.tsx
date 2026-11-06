// A part that could not be installed (UX_SPEC 3.10.2, states S29, S30, S31): a stable code, one sentence, the cause, what
// it affects, and buttons that name what they do. The others keep going. `Retry this step` re-runs only the failed step
// with the cache intact; `Copy support report` shows the exact text first; nothing is ever sent anywhere.
import { copy } from '../../shared/messages';
import { StateCard, ToolOutput, installText, type InstallComponentState } from '../../shared/system';
import { Button } from '../../shared/ui';

export interface FailureCardProps {
  component: InstallComponentState;
  /** The engine's display name, for `{engine} could not be built for your GPU`. */
  engine?: string | null;
  /** The last lines of this part's log, folded. */
  logTail: string[];
  onRetry: () => void;
  onShowLog: () => void;
  onCopyReport: () => void;
  /** Another engine the person could use instead (`Use GNINA instead (2.0 GB + 2.3 GB)`). */
  alternative?: { engine: string; size: string; onUse: () => void } | null;
  /** S30: go back to the choice of engine. */
  onOtherEngine?: () => void;
  busy?: boolean;
}

export function failureState(code: string | undefined): 'S29' | 'S30' | 'S31' {
  if (code === 'E_BUILD_FAILED') return 'S30';
  if (code === 'E_CHECKSUM_MISMATCH') return 'S31';
  return 'S29';
}

export function FailureCard({ component, engine, logTail, onRetry, onShowLog, onCopyReport, alternative, onOtherEngine, busy }: FailureCardProps) {
  const error = component.error;
  const stateId = failureState(error?.code);
  const failedStep = component.steps.find((s) => s.status === 'failed') ?? component.steps[component.steps.length - 1] ?? null;
  const params = { component: component.title, engine: engine ?? component.title };
  const hint = stateId === 'S30' && /compiler|out of memory|cannot allocate/i.test(logTail.join('\n')) ? installText('S30', 'hint') : null;
  return (
    <StateCard
      stateId={stateId}
      kind="failure"
      params={params}
      fallbackTitle={error?.title ?? component.title}
      fallbackBody={null}
      headingLevel={3}
      className="mt-2"
    >
      <dl className="space-y-1 text-sm" data-failure={error?.code ?? 'unknown'}>
        {failedStep ? (
          <div className="flex flex-wrap items-baseline gap-2">
            <dt className="sr-only">{copy('install.failure.step')}</dt>
            <dd className="text-ink-2">
              {installText('S29', 'step_of', { step: failedStep.index + 1, count: component.steps.length, title: failedStep.title })}
              {error ? <span className="mono ml-2 text-xs text-ink-3">{error.code}</span> : null}
            </dd>
          </div>
        ) : null}
        {stateId !== 'S31' && error?.cause ? (
          <div className="flex gap-2">
            <dt className="font-[500] text-ink">{installText('S29', 'why')}</dt>
            <dd className="text-ink-2">{error.cause}</dd>
          </div>
        ) : null}
        {error?.effect ? (
          <div className="flex gap-2">
            <dt className="font-[500] text-ink">{installText('S29', 'affects')}</dt>
            <dd className="text-ink-2">{error.effect}</dd>
          </div>
        ) : null}
      </dl>
      {hint ? <p className="text-sm text-ink-2">{hint}</p> : null}
      <div className="flex flex-wrap items-center gap-2 pt-1" data-failure-fix="">
        <span className="text-sm font-[500] text-ink">{installText('S29', 'fix')}</span>
        <Button size="sm" variant="primary" onClick={onRetry} loading={busy} data-failure-action="retry">
          {installText(stateId, 'retry')}
        </Button>
        {stateId === 'S30' && onOtherEngine ? (
          <Button size="sm" onClick={onOtherEngine} data-failure-action="other-engine">
            {installText('S30', 'other_engine')}
          </Button>
        ) : null}
        {alternative ? (
          <Button size="sm" onClick={alternative.onUse} data-failure-action="alternative">
            {installText('S29', 'use_other', { engine: alternative.engine, size: alternative.size })}
          </Button>
        ) : null}
        {stateId === 'S29' ? (
          <Button size="sm" onClick={onShowLog} data-failure-action="log">
            {installText('S29', 'show_log')}
          </Button>
        ) : null}
        <Button size="sm" onClick={onCopyReport} data-failure-action="report">
          {installText(stateId, 'copy_report') ?? installText('S29', 'copy_report')}
        </Button>
      </div>
      {logTail.length > 0 ? (
        <details className="text-sm" data-failure-log="">
          <summary className="cursor-pointer text-ink-2">{installText('S30', 'last_lines')}</summary>
          <ToolOutput text={logTail.join('\n')} label={installText('S30', 'last_lines') ?? ''} className="mt-2" />
        </details>
      ) : null}
    </StateCard>
  );
}
