// FlexBadge (UX_SPEC 5.10, FX-9, owner W7): what travels with every score. The labels are the final copy of 5.10: `14 free
// bonds`, `Rigid body (your choice)`, `No bond can rotate`, `3 frozen by you`, `Large ring fixed in GNINA`, `The engine
// decides`, `Prepared elsewhere`. A shape and a word, never a colour (L12). A count an engine does not report is labelled
// `estimated` (U11); a flag is never dropped from the badge (U5).
import type { ReactNode } from 'react';
import { copy } from '../messages';
import { cn } from '../ui';
import type { AuditFlagCode, FlexSummary } from './types';

type Mode = FlexSummary['mode'];

function Mark({ mode }: { mode: Mode }) {
  const common = { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true as const, focusable: false, className: 'shrink-0' };
  switch (mode) {
    case 'flexible':
      return (
        <svg {...common} data-mark="free">
          <path d="M3.4 9.2A4.8 4.8 0 1 1 9.4 12.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M7 14.2l3-2.9 1.8 3.2z" fill="currentColor" />
        </svg>
      );
    case 'custom':
      return (
        <svg {...common} data-mark="user">
          <rect x="3" y="2.5" width="2.4" height="11" rx="0.8" fill="currentColor" />
          <circle cx="10.6" cy="5.4" r="2.2" fill="currentColor" />
          <path d="M7.4 13Q10.6 8.2 13.8 13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'rigid':
      return (
        <svg {...common} data-mark="rigid">
          <rect x="2" y="2" width="12" height="12" rx="1" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="M5 5h6v6H5z" fill="currentColor" />
        </svg>
      );
    case 'chemistry_rigid':
      return (
        <svg {...common} data-mark="nothing">
          <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M5 8h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'engine_decides':
      return (
        <svg {...common} data-mark="engine">
          <path d="M8 1.5l6.5 6.5L8 14.5 1.5 8z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M6.2 6.3a1.9 1.9 0 1 1 2.6 1.8c-.5.3-.8.6-.8 1.2M8 11.6v.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case 'supplied':
      return (
        <svg {...common} data-mark="supplied">
          <path d="M3.5 1.8h6l3 3v9.4h-9z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M9.5 1.8v3h3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
      );
  }
}

export interface FlexBadgeProps {
  summary: FlexSummary;
  /** Engines (display names) that keep a large ring fixed in this molecule: the ledger's `changed` cells (FX-8). */
  ringFixedIn?: readonly string[];
  /** The engine this badge speaks for, so `does not report this` can name it. */
  engine?: string;
  /** Show the qualifier of the count (`estimated`, `engine confirmed 14`). On by default (U11). */
  qualifier?: boolean;
  /** Show the flags the molecule carries (never dropped, I13). On by default. */
  showFlags?: boolean;
  className?: string;
}

function lead(summary: FlexSummary): string {
  switch (summary.mode) {
    case 'flexible':
      return summary.free === null ? copy('flex.badge.free_unknown') : copy('flex.badge.free_bonds', { count: summary.free });
    case 'custom':
      return copy('flex.badge.frozen_by_you', { count: summary.frozen_by_user });
    case 'rigid':
      return copy('flex.badge.rigid_body_choice');
    case 'chemistry_rigid':
      return copy('flex.badge.no_bond_can_rotate');
    case 'engine_decides':
      return copy('flex.badge.engine_decides');
    case 'supplied':
      return copy('flex.badge.prepared_elsewhere');
  }
}

/** The free count that sits beside a label which does not already say it (custom and supplied molecules). */
function secondary(summary: FlexSummary): string | null {
  if (summary.free === null) return null;
  if (summary.mode === 'custom' || summary.mode === 'supplied') return copy('flex.badge.free_bonds', { count: summary.free });
  return null;
}

export function FlexBadge({ summary, ringFixedIn = [], engine, qualifier = true, showFlags = true, className }: FlexBadgeProps) {
  const extra: ReactNode[] = [];
  const second = secondary(summary);
  if (second) extra.push(<span key="free">{second}</span>);
  for (const e of ringFixedIn) extra.push(<span key={`ring-${e}`}>{copy('flex.badge.ring_fixed_in_engine', { engine: e })}</span>);
  let qual: string | null = null;
  if (qualifier) {
    if (summary.basis === 'estimated') qual = copy('flex.badge.estimated');
    else if (summary.basis === 'engine' && summary.engine_confirmed !== null) qual = copy('flex.badge.engine_confirmed', { n: summary.engine_confirmed });
    else if (summary.basis === 'n/a' && engine) qual = copy('flex.badge.not_reported', { engine });
  }
  const rigid = summary.mode === 'rigid';
  return (
    <span className={cn('inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 align-middle text-sm', className)} data-flex-badge={summary.mode} data-basis={summary.basis}>
      <span className={cn('inline-flex items-center gap-1.5 rounded-1 border px-2 py-0.5 font-[500]', rigid ? 'border-2 border-ink font-[600] uppercase tracking-[0.02em] text-ink' : 'border-line-2 bg-surface-2 text-ink')}>
        <Mark mode={summary.mode} />
        <span>{lead(summary)}</span>
      </span>
      {extra.length > 0 ? <span className="inline-flex flex-wrap items-center gap-x-2 text-ink-2">{extra}</span> : null}
      {qual ? (
        <span className="rounded-1 border border-dashed border-line-2 px-1.5 text-xs text-ink-2" data-qualifier={summary.basis}>
          {qual}
        </span>
      ) : null}
      {showFlags && summary.flags.length > 0 ? (
        <span className="inline-flex flex-wrap items-center gap-1" data-flex-flags="">
          {summary.flags.map((flag: AuditFlagCode) => (
            <span key={flag} className="mono rounded-1 border border-line-2 px-1 text-xs text-ink-2" data-flag={flag}>
              {flag}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}
