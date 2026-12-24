// Feedback primitives (UX_SPEC 8.13, 2.9, 9.4): Banner, Toast, Progress, Skeleton, EmptyState, StatusPill, ErrorPanel.
import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppError } from '../api';
import { announce, formatElapsed, formatPercent } from '../lib';
import { copy } from '../messages';
import { Button, IconButton, useCopy } from './Button';
import { cn } from './cn';
import { ContourField } from './ContourField';
import { StateGlyph, isFilledMark, stateTextClass, type StateKind } from './StateGlyph';

// ---- StatusPill ---------------------------------------------------------------------------------------------------------
const STATUS_WORD: Record<StateKind, () => string> = {
  ok: () => copy('ui.status.ok'),
  done: () => copy('ui.status.done'),
  info: () => copy('ui.status.info'),
  heads_up: () => copy('ui.status.heads_up'),
  decision: () => copy('ui.status.decision'),
  blocker: () => copy('ui.status.blocker'),
  failure: () => copy('ui.status.failure'),
  invalid: () => copy('ui.status.invalid'),
  running: () => copy('ui.status.running'),
  queued: () => copy('ui.status.queued'),
  paused: () => copy('ui.status.paused'),
  skipped: () => copy('ui.status.skipped'),
  not_available: () => copy('ui.status.not_available'),
  waiting: () => copy('ui.status.waiting'),
  stopped: () => copy('ui.status.stopped'),
};

export function statusWord(kind: StateKind): string {
  return STATUS_WORD[kind]();
}

export interface StatusPillProps {
  kind: StateKind;
  /** Overrides the default word (`Ready` for ok on an engine, `Done` on a step). The shape stays. */
  word?: string;
  /** Extra text after the word (`2 min ago`, the decoded cause). */
  detail?: ReactNode;
  className?: string;
  size?: 16 | 20;
}

/** Shape plus word, always (8.4, L12). Filled marks in light mode carry the ink outline through base.css. */
export function StatusPill({ kind, word, detail, className, size = 16 }: StatusPillProps) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 align-middle text-sm font-[500]', stateTextClass(kind), className)} data-status={kind}>
      <span className="state-mark" data-filled={isFilledMark(kind) ? 'true' : 'false'}>
        <StateGlyph kind={kind} size={size} />
      </span>
      <span>{word ?? statusWord(kind)}</span>
      {detail ? <span className="font-[400] text-ink-2">{detail}</span> : null}
    </span>
  );
}

// ---- Banner --------------------------------------------------------------------------------------------------------------
export interface BannerProps {
  kind?: Extract<StateKind, 'info' | 'heads_up' | 'blocker' | 'failure' | 'ok' | 'decision'>;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** Blocking banners have no dismiss control (7.3). */
  onDismiss?: () => void;
  dismissLabel?: string;
  /** `role="alert"` once for blocking errors (9.1 4.1.3); otherwise `status`. */
  live?: 'alert' | 'status' | 'none';
  className?: string;
}

export function Banner({ kind = 'info', title, children, actions, onDismiss, dismissLabel, live = 'none', className }: BannerProps) {
  const role = live === 'none' ? undefined : live;
  return (
    <div role={role} className={cn('flex flex-wrap items-start gap-3 rounded-2 border border-line-2 bg-surface-2 px-4 py-3', className)} data-banner={kind}>
      <span className="state-mark mt-1" data-filled={isFilledMark(kind) ? 'true' : 'false'}>
        <StateGlyph kind={kind} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-[500] text-ink">{title}</p>
        {children ? <div className="mt-1 text-sm text-ink-2">{children}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      {onDismiss ? (
        <IconButton label={dismissLabel ?? copy('ui.action.close')} variant="ghost" size="sm" onClick={onDismiss}>
          <X size={16} />
        </IconButton>
      ) : null}
    </div>
  );
}

// ---- Toast ----------------------------------------------------------------------------------------------------------------
// Transient confirmations only (`Copied`, `Draft saved`): never a failure, a scientific fact or a Decision (2.9).
interface ToastItem {
  id: number;
  text: string;
}
const ToastContext = createContext<{ toast: (text: string) => void } | null>(null);

export function ToastProvider({ children, durationMs = 3000 }: { children: ReactNode; durationMs?: number }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const counter = useRef(0);
  const timers = useRef(new Map<number, number>());
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer);
      pending.clear();
    };
  }, []);
  const toast = useCallback(
    (text: string) => {
      counter.current += 1;
      const id = counter.current;
      setItems((list) => [...list.slice(-2), { id, text }]);
      // At most three messages are mounted. Retire the timer of the one just displaced.
      const pending = timers.current;
      const stale = pending.get(id - 3);
      if (stale !== undefined) {
        window.clearTimeout(stale);
        pending.delete(id - 3);
      }
      const timer = window.setTimeout(() => {
        pending.delete(id);
        setItems((list) => list.filter((t) => t.id !== id));
      }, durationMs);
      pending.set(id, timer);
    },
    [durationMs],
  );
  const value = useMemo(() => ({ toast }), [toast]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-[calc(var(--layout-status-strip)+var(--s-5))] right-[var(--gutter)] z-[var(--z-toast)] flex flex-col items-end gap-2">
        {items.map((t) => (
          <output key={t.id} className="glass pointer-events-auto rounded-2 border border-line-2 px-3 py-2 text-sm text-ink shadow-pop">
            {t.text}
          </output>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): (text: string) => void {
  const ctx = useContext(ToastContext);
  return ctx?.toast ?? (() => undefined);
}

// ---- Progress ------------------------------------------------------------------------------------------------------------
export interface ProgressProps {
  /** 0 to 1; undefined means indeterminate (a static bar plus elapsed text under reduced motion, 8.8). */
  fraction?: number | null;
  /** Elapsed seconds, printed as `working, 3 min 20 s so far` when indeterminate. */
  elapsedSeconds?: number;
  label: string;
  /** The text to the right (`about 6 min left (estimate)`). */
  detail?: ReactNode;
  estimate?: boolean;
  /** Stacked segments (bytes done per component) rendered inside the same track. */
  segments?: { fraction: number; label: string }[];
  className?: string;
}

export function Progress({ fraction, elapsedSeconds, label, detail, estimate, segments, className }: ProgressProps) {
  const determinate = typeof fraction === 'number' && Number.isFinite(fraction);
  const pct = determinate ? Math.max(0, Math.min(1, fraction)) : 0;
  const elapsed = elapsedSeconds !== undefined ? copy('ui.state.working', { elapsed: formatElapsed(elapsedSeconds) }) : null;
  return (
    <div className={cn('space-y-1', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="text-ink">{label}</span>
        <span className="num text-ink-2">
          {determinate ? copy('ui.progress.percent', { percent: formatPercent(pct) }) : elapsed}
          {detail ? <> {detail}</> : null}
          {estimate ? <span className="ml-1 text-xs text-ink-3">{copy('ui.progress.estimate')}</span> : null}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={determinate ? Math.round(pct * 100) : undefined}
        aria-valuetext={determinate ? formatPercent(pct) : (elapsed ?? copy('ui.progress.no_percentage'))}
        aria-busy={!determinate || undefined}
        className="relative h-2 w-full overflow-hidden rounded-pill bg-surface-3"
        data-indeterminate={!determinate ? 'true' : undefined}
      >
        {determinate && !segments ? <div className="h-full bg-ink" style={{ width: `${pct * 100}%` }} /> : null}
        {determinate && segments ? (
          <div className="flex h-full">
            {segments.map((s, i) => (
              <div key={i} className={cn('h-full', i % 2 === 0 ? 'bg-ink' : 'bg-ink-2')} style={{ width: `${Math.max(0, Math.min(1, s.fraction)) * 100}%` }} title={s.label} />
            ))}
          </div>
        ) : null}
        {!determinate ? <div className="progress-sweep h-full w-1/4 bg-ink" /> : null}
      </div>
      {!determinate ? <p className="text-xs text-ink-3">{copy('ui.progress.no_percentage')}</p> : null}
    </div>
  );
}

// ---- Skeleton --------------------------------------------------------------------------------------------------------------
/** A placeholder that appears after 120 ms (2.9) so fast responses never flash. Static under reduced motion (base.css). */
export function Skeleton({ className, lines = 1, delayMs = 120, label }: { className?: string; lines?: number; delayMs?: number; label?: string }) {
  const [show, setShow] = useState(delayMs === 0);
  useEffect(() => {
    if (delayMs === 0) return;
    const t = window.setTimeout(() => setShow(true), delayMs);
    return () => window.clearTimeout(t);
  }, [delayMs]);
  if (!show) return <div className={className} aria-hidden="true" />;
  return (
    <div className={cn('space-y-2', className)} aria-busy="true" aria-label={label ?? copy('ui.state.loading')} role="status">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skeleton h-4" style={{ width: i === lines - 1 && lines > 1 ? '60%' : '100%' }} />
      ))}
    </div>
  );
}

// ---- EmptyState ----------------------------------------------------------------------------------------------------------
export type Illustration = 'no-target' | 'no-molecules' | 'no-results';

function Line({ kind }: { kind: Illustration }) {
  const common = { width: 96, height: 64, viewBox: '0 0 96 64', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const };
  if (kind === 'no-target')
    return (
      <svg {...common}>
        <path d="M20 44c-6-10 2-26 16-28s22 6 26 2 14-8 16 2-4 22-14 26-26 10-32 4" />
        <path d="M44 30a6 6 0 1 0 12 0a6 6 0 1 0-12 0" strokeDasharray="2 3" />
      </svg>
    );
  if (kind === 'no-molecules')
    return (
      <svg {...common}>
        <path d="M24 40l12-7 12 7v14l-12 7-12-7z" />
        <path d="M36 33V19m0 0l12-7m-12 7-12-7" />
        <path d="M60 22h14M67 15v14" strokeDasharray="2 3" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d="M14 50h68M22 50V30M36 50V22M50 50V36M64 50V40" strokeDasharray="2 3" />
      <path d="M14 14h20" />
    </svg>
  );
}

export interface EmptyStateProps {
  illustration?: Illustration;
  /** One short sentence (2.9). */
  sentence: string;
  /** Exactly one primary action (2.9). */
  action: ReactNode;
  secondary?: ReactNode;
  className?: string;
}

export function EmptyState({ illustration, sentence, action, secondary, className }: EmptyStateProps) {
  return (
    <div className={cn('relative isolate flex flex-col items-center gap-4 overflow-hidden rounded-3 border border-dashed border-line-2 px-6 py-12 text-center', className)}>
      <ContourField
        align="xMidYMid"
        width={640}
        height={240}
        levels={7}
        seed={illustration === 'no-target' ? 11 : illustration === 'no-molecules' ? 23 : 5}
        className="pointer-events-none absolute inset-0 -z-10 h-full w-full text-ink-3 opacity-60 [mask-image:radial-gradient(closest-side,black,transparent)]"
      />
      {illustration ? (
        <span className="text-ink-2">
          <Line kind={illustration} />
        </span>
      ) : null}
      <p className="text-md text-ink">{sentence}</p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {action}
        {secondary}
      </div>
    </div>
  );
}

// ---- ErrorPanel -----------------------------------------------------------------------------------------------------------
export interface ErrorPanelProps {
  error: Pick<AppError, 'code' | 'title' | 'cause_text' | 'effect' | 'todo' | 'raw' | 'id' | 'fixes'> & { details?: () => string };
  /** Buttons for the fixes (Try again, Open Doctor). */
  actions?: ReactNode;
  /** `role="alert"` once for blocking errors (9.1). */
  alert?: boolean;
  className?: string;
}

/** Four parts, always: what happened, why, what it affects, what to do; plus the code in mono and Copy details (2.9, 9.4). */
export function ErrorPanel({ error, actions, alert = false, className }: ErrorPanelProps) {
  const id = useId();
  const { copied, copyText } = useCopy();
  // When the browser will not copy (no Clipboard API on plain http, a refused permission) the details are shown to be selected and copied by hand.
  const [copyFailed, setCopyFailed] = useState(false);
  const details = () => (error.details ? error.details() : [error.code, error.title, error.cause_text, error.effect, error.todo, error.raw].filter(Boolean).join('\n'));
  useEffect(() => {
    if (alert) announce(error.title, { politeness: 'assertive' });
  }, [alert, error.title]);
  return (
    <section role={alert ? 'alert' : undefined} aria-labelledby={`${id}-title`} className={cn('rounded-2 border border-line-2 bg-surface-1 p-4', className)} data-error-code={error.code}>
      <div className="flex items-start gap-3">
        <span className="state-mark mt-1" data-filled="true">
          <StateGlyph kind="failure" />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <p className="legend">{copy('ui.error.what')}</p>
            <h2 id={`${id}-title`} className="text-md font-[600] text-ink">
              {error.title}
            </h2>
          </div>
          {error.cause_text ? (
            <div>
              <p className="legend">{copy('ui.error.why')}</p>
              <p className="text-ink-2">{error.cause_text}</p>
            </div>
          ) : null}
          {error.effect ? (
            <div>
              <p className="legend">{copy('ui.error.affects')}</p>
              <p className="text-ink-2">{error.effect}</p>
            </div>
          ) : null}
          <div>
            <p className="legend">{copy('ui.error.todo')}</p>
            {error.todo ? <p className="text-ink-2">{error.todo}</p> : null}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {actions}
              <Button
                size="sm"
                onClick={() => {
                  void copyText(details()).then((ok) => setCopyFailed(!ok));
                }}
              >
                {copied ? copy('ui.action.copied') : copy('ui.action.copy_details')}
              </Button>
            </div>
            {copyFailed ? (
              <div className="mt-2 space-y-1" role="status">
                <p className="text-sm text-ink-2">{copy('ui.error.copy_failed')}</p>
                <textarea
                  readOnly
                  rows={4}
                  aria-label={copy('ui.error.details_label')}
                  className="control mono h-auto w-full resize-y py-2 text-xs"
                  value={details()}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </div>
            ) : null}
          </div>
          {error.raw ? (
            <blockquote className="mono rounded-1 border-l-2 border-line-2 bg-inset p-2 text-xs text-ink-2">
              <span className="block text-ink-3">{copy('ui.error.raw')}</span>
              {error.raw}
            </blockquote>
          ) : null}
          <p className="mono text-xs text-ink-3">{copy('ui.error.code_id', { code: error.code, id: error.id })}</p>
        </div>
      </div>
    </section>
  );
}
