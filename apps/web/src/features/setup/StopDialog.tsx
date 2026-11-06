// The stop dialog (UX_SPEC 3.10.1): the same words in the terminal and the browser, and buttons that name what they do.
// It says what stops (the step that is running and its unfinished files), what stays (finished and checked parts, the
// downloads), and what was never started. `Pause instead` is offered at the same place.
import { formatDuration, formatList, formatPercent } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { stepFraction, type InstallState } from '../../shared/system';
import { Button, Dialog } from '../../shared/ui';

export interface StopDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  install: InstallState;
  onStop: () => void;
  onPause: () => void;
  busy?: boolean;
}

export function stopFacts(install: InstallState) {
  const running = install.components.find((c) => c.status === 'running' || c.status === 'paused');
  const step = running?.steps.find((s) => s.status === 'running' || s.status === 'retrying') ?? null;
  const fraction = step ? stepFraction(step) : null;
  return {
    step: step ? `${running?.title ?? ''}: ${step.title}` : null,
    progress: step ? (fraction === null ? copy('install.stop.progress_time', { elapsed: formatDuration(step.progress.elapsed_s) }) : formatPercent(fraction)) : '',
    finished: install.components.filter((c) => c.status === 'installed').map((c) => c.title),
    notStarted: install.components.filter((c) => c.status === 'waiting' || c.status === 'not_attempted' || c.status === 'deferred').map((c) => c.title),
  };
}

export function StopDialog({ open, onOpenChange, install, onStop, onPause, busy }: StopDialogProps) {
  const facts = stopFacts(install);
  const none = copy('install.stop.none');
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={copy('install.stop.title')}
      actions={
        <>
          <Button onClick={() => onOpenChange(false)}>{copy('install.stop.keep')}</Button>
          <Button variant="danger" onClick={onStop} loading={busy}>
            {copy('install.stop.confirm')}
          </Button>
          <Button onClick={onPause} disabledReason={install.status === 'running' ? undefined : copy('install.stop.pause_unavailable')}>
            {copy('install.stop.pause')}
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-sm text-ink-2" data-stop-dialog="">
        {facts.step ? <p>{copy('install.stop.running', { step: facts.step, progress: facts.progress })}</p> : null}
        <p>{copy('install.stop.finished', { list: facts.finished.length > 0 ? formatList(facts.finished) : none })}</p>
        <p>{copy('install.stop.downloads')}</p>
        <p>{copy('install.stop.not_started', { list: facts.notStarted.length > 0 ? formatList(facts.notStarted) : none })}</p>
      </div>
    </Dialog>
  );
}
