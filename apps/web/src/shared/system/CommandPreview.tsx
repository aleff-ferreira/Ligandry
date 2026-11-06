// The footer of every Setup screen (UX_SPEC 3.6): `Equivalent command: ligandry install --profile starter [Copy]` and
// `[Save plan as components.lock]`. Either face can drive the install (I-4), so the terminal twin is always on screen.
// The command wraps instead of scrolling, so it is readable at any width and needs no focus trick.
import { Check, Copy } from 'lucide-react';
import { useId } from 'react';
import { copy } from '../messages';
import { Button, cn, useCopy } from '../ui';

export interface CommandPreviewProps {
  command: string;
  /** Writes the plan as a reproducible `components.lock`; absent when there is nothing to save yet. */
  onSaveLock?: () => void;
  lockBusy?: boolean;
  lockSaved?: boolean;
  /** Why saving is not possible right now (shown as text next to the button, 2.8). */
  lockDisabledReason?: string;
  className?: string;
}

export function CommandPreview({ command, onSaveLock, lockBusy = false, lockSaved = false, lockDisabledReason, className }: CommandPreviewProps) {
  const labelId = useId();
  const { copied, copyText } = useCopy();
  return (
    <section aria-labelledby={labelId} className={cn('space-y-2', className)} data-command-preview="">
      <p id={labelId} className="text-sm font-[500] text-ink">
        {copy('ui.setup.frame.equivalent')}
      </p>
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 items-stretch">
          <code className="mono min-w-0 flex-1 break-all rounded-2 rounded-r-none border border-r-0 border-line-input bg-inset px-3 py-2 text-sm text-ink" data-command="">
            {command}
          </code>
          <Button className="rounded-l-none" aria-label={copy('ui.copyfield.label', { what: copy('ui.setup.frame.equivalent_what') })} onClick={() => void copyText(command)} icon={copied ? <Check size={16} /> : <Copy size={16} />}>
            {copied ? copy('ui.action.copied') : copy('ui.action.copy')}
          </Button>
        </div>
        {onSaveLock ? (
          <Button onClick={onSaveLock} loading={lockBusy} disabledReason={lockDisabledReason}>
            {lockSaved ? copy('ui.setup.frame.lock_saved') : copy('ui.setup.frame.save_lock')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
