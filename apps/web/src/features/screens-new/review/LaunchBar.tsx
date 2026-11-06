// The launch bar of NEW.REVIEW (UX_SPEC 4.6): one button whose label always names the consequence, in five states. In the blocked
// state the button is announced as unavailable but stays focusable: pressing it moves focus to the first thing that blocks Start
// (L5), and the reasons beside it are links, never a tooltip. Everything it says comes from `buildLaunch`.
import { copy } from '../../../shared/messages';
import { Button, cn } from '../../../shared/ui';
import type { Launch } from './launch';

/** The id of the list of reasons beside the page's launch panel, which the blocked button points at (2.8 Why-not). */
export const REASONS_ID = 'launch-reasons';

export interface LaunchButtonProps {
  launch: Launch;
  onStart: () => void;
  onBlocked: () => void;
  className?: string;
}

// A label that names the consequence can be long (`Start screening 1,198 molecules (3 will be skipped for AutoDock-GPU)`): it wraps.
const LONG_LABEL = 'h-auto min-h-[var(--target-primary)] py-2 text-left [white-space:normal]';

export function LaunchButton({ launch, onStart, onBlocked, className }: LaunchButtonProps) {
  const { state, label } = launch;
  const cls = cn(LONG_LABEL, className);
  switch (state) {
    case 'ready':
    case 'ready_skips':
      return (
        <Button variant="primary" className={cls} onClick={onStart} data-launch={state}>
          {label}
        </Button>
      );
    case 'blocked':
      return (
        <Button variant="primary" className={cls} onClick={onBlocked} aria-disabled="true" aria-describedby={REASONS_ID} data-disabled="true" data-launch="blocked">
          {label}
        </Button>
      );
    case 'computing':
      return (
        <Button variant="primary" className={cls} loading disabledReason={copy('plan.review.launch_computing_note')} data-launch="computing">
          {label}
        </Button>
      );
    case 'stale':
      return (
        <Button variant="primary" className={cls} disabledReason={copy('plan.review.stale_why')} data-launch="stale">
          {label}
        </Button>
      );
    case 'starting':
      return (
        <Button variant="primary" className={cls} loading disabledReason={copy('plan.review.launch_starting_note')} data-launch="starting">
          {label}
        </Button>
      );
  }
}
