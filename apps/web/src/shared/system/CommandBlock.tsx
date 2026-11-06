// A command to copy (UX_SPEC 3.9): the prompt is drawn and is not selectable, the line wraps instead of scrolling so
// that it is always readable with no focus trick (WCAG 1.4.10, 2.1.1), and a command that needs an administrator says so
// in a word. Ligandry never runs it (I-1).
import { Check, Copy } from 'lucide-react';
import { copy } from '../messages';
import { Button, cn, useCopy } from '../ui';

export interface CommandBlockProps {
  lines: string[];
  label?: string;
  prompt?: boolean;
  needsRoot?: boolean;
  className?: string;
}

export function CommandBlock({ lines, label, prompt = true, needsRoot, className }: CommandBlockProps) {
  const { copied, copyText } = useCopy();
  const name = label ?? copy('ui.codeblock.label');
  return (
    <div className={cn('relative rounded-2 border border-line-2 bg-inset', className)} data-command-block="">
      <pre className="mono whitespace-pre-wrap break-all p-3 pr-24 text-sm text-ink" aria-label={name}>
        {lines.map((line, i) => (
          <span key={i} className="block">
            {prompt ? (
              <span className="select-none text-ink-3" aria-hidden="true">
                $&nbsp;
              </span>
            ) : null}
            {line}
          </span>
        ))}
      </pre>
      <Button size="sm" className="absolute right-2 top-2" onClick={() => void copyText(lines.join('\n'))} icon={copied ? <Check size={14} /> : <Copy size={14} />} aria-label={copy('ui.copyfield.label', { what: name })}>
        {copied ? copy('ui.codeblock.copied') : copy('ui.codeblock.copy')}
      </Button>
      {needsRoot ? <p className="max-w-none border-t border-line px-3 py-1 text-xs text-ink-3">{copy('install.S02.root_word')}</p> : null}
    </div>
  );
}
