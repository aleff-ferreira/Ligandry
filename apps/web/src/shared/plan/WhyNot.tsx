// Why-not (UX_SPEC 2.8): every disabled control shows a visible reason as text next to it, never only a tooltip, linked with
// aria-describedby, and a fix link when one exists: `Vina-GPU needs OpenCL. This computer has none. [See why]`.
// `Button` already prints its own reason; this is the same line for the controls that are not buttons (a checkbox, a card,
// a radio group) and for any place that explains a state.
import type { ReactNode } from 'react';
import { cn } from '../ui';
import { SoftLink } from './SoftLink';

export interface WhyNotProps {
  /** The id the disabled control lists in `aria-describedby`. */
  id: string;
  reason: ReactNode;
  fix?: { label: string; onClick?: () => void; href?: string };
  className?: string;
}

export function WhyNot({ id, reason, fix, className }: WhyNotProps) {
  return (
    <p id={id} className={cn('text-sm text-ink-2', className)} data-why-not="">
      {reason}
      {fix ? (
        <>
          {' '}
          {fix.href ? (
            <SoftLink href={fix.href}>{fix.label}</SoftLink>
          ) : (
            <button type="button" className="underline underline-offset-2 text-ink" onClick={fix.onClick}>
              {fix.label}
            </button>
          )}
        </>
      ) : null}
    </p>
  );
}
