// The support report with a preview of the exact text before it can be copied (UX_SPEC 3.10.2, 7.2). The text shown is
// the text that is copied (AC-DOCTOR-02); the home folder is `~`, no token is in it, and nothing is ever sent anywhere.
import { Check, Copy } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { copy } from '../messages';
import { Button, cn, useCopy } from '../ui';

export interface SupportReportPreviewProps {
  text: string;
  /** Called after the text was copied, so a page can say so once. */
  onCopied?: () => void;
  /** An extra button, for instance `Close` when the preview sits in a dialog. */
  extraAction?: ReactNode;
  className?: string;
}

export function SupportReportPreview({ text, onCopied, extraAction, className }: SupportReportPreviewProps) {
  const noteId = useId();
  const { copied, copyText } = useCopy();
  return (
    <section className={cn('space-y-3', className)} aria-describedby={noteId} data-support-report-preview="">
      <p id={noteId} className="text-sm text-ink-2">
        {copy('install.report.note')}
      </p>
      <textarea
        readOnly
        value={text}
        rows={Math.min(text.split('\n').length + 1, 16)}
        className="mono panel-scroll w-full resize-none whitespace-pre-wrap break-words rounded-2 border border-line-2 bg-inset p-3 text-xs text-ink"
        aria-label={copy('install.report.label')}
        data-support-report=""
        spellCheck={false}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          icon={copied ? <Check size={16} /> : <Copy size={16} />}
          onClick={() => {
            void copyText(text).then((ok) => {
              if (ok) onCopied?.();
            });
          }}
        >
          {copied ? copy('ui.action.copied') : copy('install.report.copy')}
        </Button>
        {extraAction}
      </div>
    </section>
  );
}
