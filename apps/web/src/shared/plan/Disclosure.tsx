// A native disclosure (`details` and `summary`): keyboard operable and announced by every screen reader without a line of script.
// Used for Fine-tuning, the exact commands, the Methods paragraph and every other fold of the wizard.
import type { ReactNode } from 'react';
import { cn } from '../ui';

export interface DisclosureProps {
  summary: ReactNode;
  children: ReactNode;
  open?: boolean;
  className?: string;
  /** Marks the fold for tests and for the focus helpers. */
  id?: string;
}

export function Disclosure({ summary, children, open, className, id }: DisclosureProps) {
  return (
    <details id={id} className={cn('rounded-2 border border-line-2 bg-surface-1', className)} open={open}>
      <summary className="cursor-pointer px-3 py-2 text-sm font-[500] text-ink">{summary}</summary>
      <div className="space-y-2 px-3 pb-3">{children}</div>
    </details>
  );
}
