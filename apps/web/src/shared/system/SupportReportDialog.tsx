// The support report in a dialog: the exact text first, then Copy (UX_SPEC 3.10.2, 7.2). Nothing is ever sent anywhere.
import { copy } from '../messages';
import { Button, Dialog, useToast } from '../ui';
import { SupportReportPreview } from './SupportReportPreview';

export function SupportReportDialog({ open, onOpenChange, text }: { open: boolean; onOpenChange: (open: boolean) => void; text: string }) {
  const toast = useToast();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={copy('install.report.title')}
      actions={<Button onClick={() => onOpenChange(false)}>{copy('ui.action.close')}</Button>}
      className="w-[min(44rem,calc(100vw-2*var(--gutter)))]"
    >
      <SupportReportPreview text={text} onCopied={() => toast(copy('ui.toast.copied'))} />
    </Dialog>
  );
}
