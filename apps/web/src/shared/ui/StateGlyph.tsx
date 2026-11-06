// The status shapes of UX_SPEC 8.4, drawn as inline SVG on a 16 px grid (never a font character, 8.9). Colour is the
// mark token; in light mode base.css adds the 1.5 px ink outline; under forced colours the border carries the shape.
// A glyph never stands alone: StatusPill and the callers always print the word next to it (L12).
import type { SVGProps } from 'react';
import { cn } from './cn';

export type StateKind =
  | 'ok'
  | 'done'
  | 'info'
  | 'heads_up'
  | 'decision'
  | 'blocker'
  | 'failure'
  | 'invalid'
  | 'running'
  | 'queued'
  | 'paused'
  | 'skipped'
  | 'not_available'
  | 'waiting'
  | 'stopped';

/** Which colour token fills the shape; null means ink (a request or a neutral state, not a defect). */
const MARK: Record<StateKind, 'ok' | 'warn' | 'crit' | null> = {
  ok: 'ok',
  done: 'ok',
  info: null,
  heads_up: 'warn',
  decision: null,
  blocker: 'crit',
  failure: 'crit',
  invalid: 'crit',
  running: null,
  queued: null,
  paused: null,
  skipped: null,
  not_available: null,
  waiting: null,
  stopped: null,
};

const FILL: Record<'ok' | 'warn' | 'crit', string> = { ok: 'var(--ok)', warn: 'var(--warn)', crit: 'var(--crit)' };

export function StateGlyph({ kind, size = 16, className, ...rest }: { kind: StateKind; size?: 16 | 20 | 24 } & Omit<SVGProps<SVGSVGElement>, 'children'>) {
  const mark = MARK[kind];
  const fill = mark ? FILL[mark] : 'none';
  const stroke = mark ? 'var(--bg-1)' : 'currentColor';
  const common = { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true as const, focusable: false, className: cn('state-glyph', className), 'data-kind': kind, ...rest };
  switch (kind) {
    case 'ok':
    case 'done':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="7" fill={fill} />
          <path d="M4.5 8.2l2.3 2.3 4.7-4.9" fill="none" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'info':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 7v4.2M8 4.6v.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'heads_up':
      return (
        <svg {...common}>
          <path d="M8 1.5l7 12.5H1z" fill={fill} strokeLinejoin="round" />
          <path d="M8 6v4M8 11.8v.4" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'decision':
      return (
        <svg {...common}>
          <path d="M8 1l7 7-7 7-7-7z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M5.5 8h3.5m0 0l-1.5-1.5M9 8l-1.5 1.5M9 8l2 -2.5M9 8l2 2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'blocker':
      return (
        <svg {...common}>
          <path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z" fill={fill} strokeLinejoin="round" />
          <path d="M5 8h6" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'failure':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="7" fill={fill} />
          <path d="M5.3 5.3l5.4 5.4m0-5.4l-5.4 5.4" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'invalid':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="7" fill={fill} />
          <path d="M5.3 5.3l5.4 5.4m0-5.4l-5.4 5.4" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
          <path d="M1 15L15 1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      );
    case 'running':
      return (
        <svg {...common} className={cn(common.className, 'state-glyph-running')}>
          <path d="M8 1.5a6.5 6.5 0 1 1-6.1 4.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'queued':
    case 'waiting':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2.2" />
        </svg>
      );
    case 'paused':
      return (
        <svg {...common}>
          <path d="M5 3v10M11 3v10" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
    case 'stopped':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="10" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    case 'skipped':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M3.5 12.5l9-9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'not_available':
      return (
        <svg {...common}>
          <path d="M3 8h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
  }
}

/** The mark colour class for text next to a glyph (8.4 text variants). */
export function stateTextClass(kind: StateKind): string {
  const mark = MARK[kind];
  if (mark === 'ok') return 'text-ok-text';
  if (mark === 'warn') return 'text-warn-text';
  if (mark === 'crit') return 'text-crit-text';
  return kind === 'decision' || kind === 'running' ? 'text-ink' : 'text-ink-2';
}

export function isFilledMark(kind: StateKind): boolean {
  return MARK[kind] !== null;
}
