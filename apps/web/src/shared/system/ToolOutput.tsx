// What a program wrote, shown as it wrote it (L7): the nvidia-smi complaint of S09, the last lines of a build, the raw
// results of the Doctor. A read-only text area, so it wraps, scrolls with the keyboard and can be selected, and it never
// needs a focus hack to be reachable (WCAG 2.1.1).
import { cn } from '../ui';

export function ToolOutput({ text, label, maxRows = 12, className }: { text: string; label: string; maxRows?: number; className?: string }) {
  const rows = Math.min(Math.max(text.split('\n').length, 2), maxRows);
  return (
    <textarea
      readOnly
      value={text}
      rows={rows}
      aria-label={label}
      spellCheck={false}
      className={cn('mono panel-scroll w-full resize-none whitespace-pre-wrap break-words rounded-2 border border-line-2 bg-inset p-2 text-xs text-ink', className)}
      data-tool-output=""
    />
  );
}
