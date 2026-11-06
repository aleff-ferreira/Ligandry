// The System step card (UX_SPEC 3.9, state S02): the one place that asks for an administrator. It is inline, never a
// modal, never a password field, and Ligandry never runs the command (I-1, L10). It lists only what the selected plan
// needs and is missing now; `I ran it - check again` re-runs only the checks the card owns.
import { useId } from 'react';
import { copy } from '../messages';
import { Button, useCopy } from '../ui';
import { CommandBlock } from './CommandBlock';
import { installText } from './text';
import type { SystemStep } from './types';

export interface SystemStepCardProps {
  step: SystemStep;
  /** Re-runs the checks this card owns (`POST /api/preflight/recheck` with `step.check_ids`). */
  onRecheck: () => void;
  rechecking?: boolean;
  /** Packages still missing after the last re-check; the card says so instead of silently staying. */
  stillMissing?: string[];
  /** Removes a dependent part from the plan; each button names what that loses. */
  onLeaveOut?: (component: string) => void;
  /** Display names for component ids (`autodock-gpu` -> `AutoDock-GPU`). */
  titles?: Record<string, string>;
  /** The one part that paused during an install; the others keep going. */
  pausedComponent?: string | null;
  headingLevel?: 2 | 3;
  className?: string;
}

export function SystemStepCard({ step, onRecheck, rechecking = false, stillMissing, onLeaveOut, titles = {}, pausedComponent, headingLevel = 2, className }: SystemStepCardProps) {
  const titleId = useId();
  const { copied, copyText } = useCopy();
  const Heading = `h${headingLevel}` as 'h2' | 'h3';
  const name = (id: string) => titles[id] ?? id;
  const neededBy = Array.from(new Set(step.lines.flatMap((line) => line.needed_by))).map(name);
  const packages = step.lines.map((line) => line.package);
  const instruction = step.wsl ? installText('S02', 'wsl') : installText('S02', 'copy_into');

  return (
    <section
      aria-labelledby={titleId}
      className={`space-y-3 rounded-3 border border-line-2 bg-surface-1 p-4 ${className ?? ''}`}
      data-system-step={step.id}
      data-paused-component={pausedComponent ?? undefined}
    >
      <Heading id={titleId} className="text-base font-[600] text-ink">
        {installText('S02', 'title')}
      </Heading>
      <p className="text-sm text-ink-2">{step.title}</p>
      {step.lines.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {step.lines.map((line) => (
            <li key={line.package} data-package={line.package}>
              <span className="mono font-[500] text-ink">{line.package}</span>
              <span className="text-ink-2"> – {line.why}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="space-y-1">
        {instruction ? <p className="text-sm text-ink">{instruction}</p> : null}
        <CommandBlock lines={step.command.text.split('\n')} label={instruction ?? copy('ui.codeblock.label')} needsRoot />
      </div>
      {neededBy.length > 0 ? (
        <p className="text-sm text-ink-2">{installText('S02', 'needed_by', { packages: packages.join(', '), components: neededBy.join(', ') })}</p>
      ) : null}
      {stillMissing && stillMissing.length > 0 ? (
        <p className="text-sm text-ink" role="status" data-still-missing="">
          {installText('S02', 'still_missing', { packages: stillMissing.join(', ') })}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={onRecheck} loading={rechecking}>
          {rechecking ? installText('S02', 'checking') : installText('S02', 'recheck')}
        </Button>
        <Button onClick={() => void copyText(step.message_for_admin)}>{copied ? copy('ui.action.copied') : installText('S02', 'copy_admin')}</Button>
      </div>
      {onLeaveOut && step.leave_out.length > 0 ? (
        <ul className="space-y-2 border-t border-line pt-3">
          {step.leave_out.map((item) => (
            <li key={item.component} className="flex flex-wrap items-center gap-x-3 gap-y-1" data-leave-out={item.component}>
              <Button variant="ghost" onClick={() => onLeaveOut(item.component)}>
                {installText('S02', 'leave_out', { component: name(item.component) })}
              </Button>
              <span className="text-sm text-ink-2">{item.loses}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
