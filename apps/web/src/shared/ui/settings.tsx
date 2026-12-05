// The settings pattern of the Spectral bench look (docs/design/controls/CONTROLS_NOTES.md; UX_SPEC 4.4 "one control anatomy for
// every parameter", 4.7 "every default is visible, carries its provenance and resets with one click"): the pieces every
// settings surface of Ligandry is made of.
//
//   SettingMeta     the line under a control: the default (with its unit and why), a Changed marker when the value differs
//                   from it, a per-setting Reset (Alt+Backspace) and a Compare of the two values.
//   SettingRow      a row that carries SettingMeta around any control and gives it the Reset key.
//   AdvancedPanel   the always-findable fold of advanced settings: its title carries the count of changed settings, a changed
//                   one is never hidden when the fold is shut, a search box appears when it holds many rows, and the open
//                   state is remembered per step.
//   FieldErrors     the registry that lets a step list every invalid field in one summary, link to each, and block Continue.
//   PreviewStrip    the live cost line (time, GPU memory, disk) that follows an edit.
//
// Nothing here knows a scientific rule: defaults, units, limits and estimates arrive as props from the server's documents (L2).
import { ArrowLeftRight, RotateCcw, SlidersHorizontal, Undo2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { copy } from '../messages';
import { useChangeFlash } from '../lib';
import { Button } from './Button';
import { cn } from './cn';
import { EvidenceChip } from './chips';
import { Popover } from './overlays';
import type { Evidence } from '../../entities/figure';

// ---- Changed ------------------------------------------------------------------------------------------------------------------------------

/** The marker of a value that differs from its default: a dot and the word. The wash plays once when it appears or the value moves (8.8). */
export function ChangedChip({ value, className }: { value?: unknown; className?: string }) {
  const flash = useChangeFlash(value);
  return (
    <span key={flash.key} className={cn('changed-chip inline-flex items-center gap-1.5 rounded-pill border border-line-2 bg-surface-3 px-2 py-0.5 text-xs font-[500] text-ink', flash.className, className)} data-changed-chip="">
      <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-pill bg-ink" />
      {copy('ui.setting.changed')}
    </span>
  );
}

// ---- Reset --------------------------------------------------------------------------------------------------------------------------------

export interface ResetButtonProps {
  onReset: () => void;
  /** The accessible name; the visible word is always `Reset`. */
  label: string;
  /** What it resets to, in words (`Reset to 20 runs`), shown as the tooltip. */
  to?: string;
  /** Why Reset cannot work right now, printed beside the button (2.8): the defaults have not loaded, or the server states none. */
  disabledReason?: string;
  className?: string;
}

export function ResetButton({ onReset, label, to, disabledReason, className }: ResetButtonProps) {
  return (
    <Button size="sm" variant="ghost" onClick={onReset} disabledReason={disabledReason} aria-label={label} title={to ? `${to} (Alt+Backspace)` : 'Alt+Backspace'} aria-keyshortcuts="Alt+Backspace" icon={<RotateCcw size={14} />} className={cn('h-7 min-h-7 px-2 text-xs', className)} data-reset="">
      {copy('ui.action.reset')}
    </Button>
  );
}

/**
 * The key of a row: Alt+Backspace anywhere in it resets the setting, while it differs from its default. A native listener on the row
 * (the row is a group of controls, not a control itself, so it carries no key handler of its own in the markup).
 */
export function useResetKey<T extends HTMLElement>(changed: boolean, onReset: (() => void) | undefined): RefObject<T> {
  const ref = useRef<T>(null);
  const latest = useRef({ changed, onReset });
  latest.current = { changed, onReset };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const { changed: isChanged, onReset: reset } = latest.current;
      if (!isChanged || !reset) return;
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'Backspace') {
        event.preventDefault();
        reset();
      }
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, []);
  return ref;
}

// ---- The line under a control ---------------------------------------------------------------------------------------------------------------

export interface SettingMetaProps {
  /** The default as text, unit included (`20 runs`): from the schema, the preset or the Plan. Omit it and the line carries only what it can state. */
  defaultText?: ReactNode;
  /** Why this is the default, when the server says (`recommended for this pocket because it holds both chains`). */
  defaultWhy?: ReactNode;
  changed: boolean;
  /** Changes with the value, so the Changed marker washes when the value moves. */
  valueKey?: unknown;
  onReset?: () => void;
  /** The accessible name of the Reset button. */
  resetLabel?: string;
  /** What Reset restores, in words. */
  resetTo?: string;
  /** The Compare body (a table of the two values and what each costs). The button appears only for a changed setting. */
  compare?: ReactNode;
  compareLabel?: string;
  /** The server's own sentence about where the default comes from (`basis`), offered on request next to the default. */
  defaultBasis?: ReactNode;
  /** No default is shown (it has not loaded, or the server states none): the row says why Reset is not there, in words, and never guesses one. */
  unavailableReason?: string;
  /** Show the Changed marker (default). A row that already carries its own marker for the same fact turns it off. */
  showChanged?: boolean;
  /** Puts the previous value back (`Restore 7.4`) for a setting that is not an edit of the draft, so the draft's Undo does not reach it. */
  restore?: { label: string; onClick: () => void };
  className?: string;
}

export function SettingMeta({ defaultText, defaultWhy, changed, valueKey, onReset, resetLabel, resetTo, compare, compareLabel, defaultBasis, unavailableReason, restore, showChanged = true, className }: SettingMetaProps) {
  const hasDefault = defaultText !== undefined && defaultText !== null && defaultText !== '';
  if (!hasDefault && !changed && !restore) {
    if (!unavailableReason) return null;
    return (
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)} data-setting-meta="" data-changed="false" data-defaults-unavailable="">
        <ResetButton onReset={() => undefined} label={resetLabel ?? copy('ui.action.reset')} disabledReason={unavailableReason} />
      </div>
    );
  }
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)} data-setting-meta="" data-changed={changed ? 'true' : 'false'}>
      {changed && showChanged ? <ChangedChip value={valueKey} /> : null}
      {hasDefault ? (
        <span className="legend" data-setting-default="">
          {copy('ui.setting.default')} <span className="quantity normal-case tracking-normal text-ink-2">{defaultText}</span>
        </span>
      ) : null}
      {defaultWhy ? <span className="text-xs text-ink-3">{defaultWhy}</span> : null}
      {defaultBasis ? (
        <Popover label={copy('ui.setting.default_basis')} side="bottom" align="start" trigger={<Button size="sm" variant="ghost" className="h-7 min-h-7 px-2 text-xs" aria-label={copy('ui.setting.default_basis')}>{copy('ui.provenance.source')}</Button>}>
          <p className="text-sm text-ink-2">{defaultBasis}</p>
        </Popover>
      ) : null}
      {changed && onReset ? <ResetButton onReset={onReset} label={resetLabel ?? copy('ui.action.reset')} to={resetTo} /> : null}
      {restore ? (
        <Button size="sm" variant="ghost" icon={<Undo2 size={14} />} className="h-7 min-h-7 px-2 text-xs" onClick={restore.onClick} data-restore="">
          {restore.label}
        </Button>
      ) : null}
      {changed && compare ? (
        <Popover
          label={compareLabel ?? copy('ui.setting.compare_title')}
          side="bottom"
          align="start"
          className="w-[min(30rem,calc(100vw-2*var(--gutter)))]"
          trigger={
            <Button size="sm" variant="ghost" icon={<ArrowLeftRight size={14} />} className="h-7 min-h-7 px-2 text-xs" data-compare="">
              {copy('ui.setting.compare')}
            </Button>
          }
        >
          {compare}
        </Popover>
      ) : null}
    </div>
  );
}

export interface SettingRowProps extends Omit<SettingMetaProps, 'className'> {
  /** Names the row for the plan-field links of the Sentence and the error summary (`data-setting`). */
  id: string;
  children: ReactNode;
  className?: string;
}

/** Any control with the meta line under it and the Reset key. The control keeps its own label, help and unit. */
export function SettingRow({ id, children, className, ...meta }: SettingRowProps) {
  const ref = useResetKey<HTMLDivElement>(meta.changed, meta.onReset);
  return (
    <div ref={ref} className={cn('space-y-1.5', className)} data-setting={id} data-changed={meta.changed ? 'true' : 'false'}>
      {children}
      <SettingMeta {...meta} />
    </div>
  );
}

// ---- Validation that points at the field ------------------------------------------------------------------------------------------------------

export interface FieldFix {
  label: string;
  onClick: () => void;
}

/** The fixes of an invalid field as buttons, below the message the control itself prints. */
export function FieldFixes({ fixes, className }: { fixes: readonly FieldFix[]; className?: string }) {
  if (fixes.length === 0) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)} data-field-fixes="">
      {fixes.map((fix) => (
        <Button key={fix.label} size="sm" variant="primary" onClick={fix.onClick}>
          {fix.label}
        </Button>
      ))}
    </div>
  );
}

export interface FieldError {
  /** Unique per field. */
  id: string;
  label: string;
  message: string;
  /** The DOM id of the control the summary links to. */
  fieldId: string;
  step?: string;
}

const errors = new Map<string, FieldError>();
const listeners = new Set<() => void>();
let snapshot: readonly FieldError[] = [];
const emit = () => {
  // One line per field. A field can hold two problems at once: a number that was typed and is out of range (the page's check), then text that is not a number
  // (the field's own); the later one is the one on the screen, and the first describes a text that is gone.
  const byField = new Map<string, FieldError>();
  for (const error of errors.values()) byField.set(error.fieldId, error);
  snapshot = [...byField.values()];
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Registers the field's error while it holds one (and while the field is on screen). The step reads them all. */
export function useReportFieldError(error: FieldError | null): void {
  const key = error?.id;
  const message = error?.message;
  const label = error?.label;
  const fieldId = error?.fieldId;
  const step = error?.step;
  useEffect(() => {
    if (!key || message === undefined || label === undefined || fieldId === undefined) return;
    errors.set(key, { id: key, label, message, fieldId, step });
    emit();
    return () => {
      errors.delete(key);
      emit();
    };
  }, [key, message, label, fieldId, step]);
}

export function useFieldErrors(): readonly FieldError[] {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/** For tests: forgets every registered error. */
export function clearFieldErrors(): void {
  errors.clear();
  emit();
}

/** The list at the top of a step: how many settings need a fix and a link to each. */
export function ErrorSummary({ errors: list, className }: { errors: readonly FieldError[]; className?: string }) {
  const headingId = useId();
  if (list.length === 0) return null;
  return (
    // `status`, not `alert`: the field itself speaks its own message at once (an alert); the summary adds the count and the way to each field without a second interruption.
    <section role="status" aria-live="polite" aria-labelledby={headingId} className={cn('space-y-2 rounded-3 border-2 border-crit bg-surface-1 p-4', className)} data-error-summary="">
      <h2 id={headingId} className="text-md font-[600] text-crit-text">
        {copy('ui.setting.errors_title', { count: list.length })}
      </h2>
      <ul className="space-y-1 text-sm">
        {list.map((e) => (
          <li key={e.id}>
            <button
              type="button"
              className="text-left text-ink underline underline-offset-2"
              onClick={() => {
                const el = document.getElementById(e.fieldId);
                // The field may sit in a fold that is shut (the Advanced settings, a section of them): open every fold around it first.
                for (let node = el?.parentElement ?? null; node; node = node.parentElement) if (node instanceof HTMLDetailsElement) node.open = true;
                el?.scrollIntoView({ block: 'center', behavior: 'auto' });
                el?.focus({ preventScroll: true });
              }}
            >
              {e.label}: {e.message}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- The fold of advanced settings --------------------------------------------------------------------------------------------------------------

export interface ChangedItem {
  id: string;
  label: string;
  from: string;
  to: string;
  onReset?: () => void;
}

const OPEN_PREFIX = 'ligandry.advanced.';

function readOpen(key: string, fallback: boolean): boolean {
  try {
    const raw = window.sessionStorage.getItem(OPEN_PREFIX + key);
    return raw === null ? fallback : raw === '1';
  } catch {
    return fallback;
  }
}

function writeOpen(key: string, open: boolean): void {
  try {
    window.sessionStorage.setItem(OPEN_PREFIX + key, open ? '1' : '0');
  } catch {
    /* storage blocked: the fold simply does not remember */
  }
}

export interface AdvancedPanelProps {
  /** Remembers the open state per key. */
  persistKey: string;
  title: ReactNode;
  /** Settings that differ from their defaults inside this fold: counted in the title, and listed under it while it is shut. */
  changed?: readonly ChangedItem[];
  /** How many rows the fold holds; with more than `searchAbove`, a search box appears. */
  rowCount?: number;
  searchAbove?: number;
  query?: string;
  onQuery?: (query: string) => void;
  /** Open on a first visit, before anything is remembered: the Workbench layout opens advanced settings, Guided keeps them one fold away. */
  defaultOpen?: boolean;
  /** Incrementing signal that opens the fold programmatically (e.g. when Custom effort is explicitly selected). */
  openRequest?: number;
  children: ReactNode;
  className?: string;
}

export function AdvancedPanel({ persistKey, title, changed = [], rowCount = 0, searchAbove = 6, query = '', onQuery, defaultOpen = false, openRequest = 0, children, className }: AdvancedPanelProps) {
  // `open` is handed to the element once and never changed by React afterwards: a native <details> is the person's to toggle, and a
  // re-render must not shut what they just opened. The state below only follows the toggle, for what is drawn under a shut fold.
  const [initial] = useState(() => (typeof window === 'undefined' ? defaultOpen : readOpen(persistKey, defaultOpen)));
  const [isOpen, setIsOpen] = useState(initial);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const lastOpenReq = useRef(openRequest);
  useEffect(() => {
    if (openRequest > 0 && openRequest !== lastOpenReq.current) {
      lastOpenReq.current = openRequest;
      if (detailsRef.current && !detailsRef.current.open) {
        detailsRef.current.open = true;
      }
      setIsOpen(true);
      writeOpen(persistKey, true);
    }
  }, [openRequest, persistKey]);
  const searchId = useId();
  const searchable = Boolean(onQuery) && rowCount > searchAbove;
  return (
    <div className={cn('panel-well', className)} data-advanced={persistKey} data-changed-count={changed.length}>
      <details
        ref={detailsRef}
        open={initial}
        onToggle={(e) => {
          const next = (e.currentTarget as HTMLDetailsElement).open;
          setIsOpen(next);
          writeOpen(persistKey, next);
        }}
      >
        <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm font-[500] text-ink">
          <SlidersHorizontal size={16} aria-hidden="true" className="text-ink-3" />
          <span>{title}</span>
          {changed.length > 0 ? (
            <span className="changed-chip inline-flex items-center gap-1.5 rounded-pill border border-line-2 bg-surface-3 px-2 py-0.5 text-xs" data-changed-count-chip="">
              <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-pill bg-ink" />
              {copy('ui.setting.advanced_changed', { count: changed.length })}
            </span>
          ) : null}
        </summary>
        <div className="space-y-3 px-3 pb-3 pt-1">
          {searchable ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={searchId} className="text-sm font-[500] text-ink">
                {copy('ui.setting.search')}
              </label>
              <input id={searchId} type="search" className="control w-full" value={query} onChange={(e) => onQuery?.(e.target.value)} data-advanced-search="" />
            </div>
          ) : null}
          {children}
        </div>
      </details>
      {!isOpen && changed.length > 0 ? (
        <ul className="space-y-1 border-t border-line px-3 py-2 text-sm" data-advanced-changed="">
          {changed.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-ink-2">{c.label}:</span>
              <span className="quantity text-ink-3 line-through">{c.from}</span>
              <span aria-hidden="true">→</span>
              <span className="sr-only">{copy('ui.setting.became')}</span>
              <span className="quantity text-ink">{c.to}</span>
              {c.onReset ? <ResetButton onReset={c.onReset} label={copy('ui.setting.reset_named', { label: c.label })} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ---- The live cost line ------------------------------------------------------------------------------------------------------------------------

export interface PreviewItem {
  key: string;
  legend: string;
  value: ReactNode;
  /** Left out on a phone, where the line has room for the figures that matter most. */
  secondary?: boolean;
}

export interface PreviewStripProps {
  label: string;
  items: readonly PreviewItem[];
  /** The server is recomputing: the numbers stay, dimmed, with the word. They are never presented as current. */
  updating?: boolean;
  updatingText?: string;
  /** One line when there is nothing to show yet, or the reason it failed. */
  message?: ReactNode;
  evidence?: Evidence | null;
  /** The polite announcement of the new estimate (debounced by the caller). */
  announcement?: string;
  className?: string;
}

export function PreviewStrip({ label, items, updating = false, updatingText, message, evidence, announcement, className }: PreviewStripProps) {
  return (
    <section aria-label={label} className={cn('flex flex-wrap items-baseline gap-x-5 gap-y-1', className)} data-live-preview="" data-updating={updating ? 'true' : 'false'}>
      {message ? (
        <p className="text-sm text-ink-2" data-preview-message="">
          {message}
        </p>
      ) : (
        <dl className={cn('flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm', updating && '[&_dd]:text-ink-3')}>
          {items.map((item) => (
            <div key={item.key} className={cn('flex items-baseline gap-1.5', item.secondary && 'max-sm:hidden')} data-preview={item.key}>
              <dt className="legend">{item.legend}</dt>
              <dd className="quantity text-ink">{item.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {evidence && !message ? <EvidenceChip evidence={evidence} /> : null}
      {updating && updatingText ? (
        <span className="sr-only" data-preview-updating="">
          {updatingText}
        </span>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite" data-preview-announce="">
        {announcement ?? ''}
      </span>
    </section>
  );
}
