// The Figure (UX_SPEC 8.12, L3, L6): the unit of every number. Eight states, each with distinct text (a blank is a bug,
// HT01); a required provenance basis (lint figure-requires-provenance); hovering shows the provenance popover and leaving
// closes it, a click or Enter pins it (focus alone opens nothing: Tab must not trap), with the five parts of 6.4.
// Direction and unit belong to the column header; the cell stays terse (9.1).
import * as Popover from '@radix-ui/react-popover';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Figure as FigureDoc, FigureState, ProvenanceParts } from '../../entities/figure';
import { APPROX, NBSP, formatAffinity, formatCount, formatDecimal, formatDistance, formatDuration, formatEnergy, formatKi, formatKiBounds, formatProbability, kiToNanomolar } from '../lib';
import { copy } from '../messages';
import { EvidenceChip } from './chips';
import { cn } from './cn';

/** How long the popover waits after the pointer leaves the figure and its popover before it closes: long enough to cross the gap between them. */
const HOVER_CLOSE_MS = 160;

/** `ki`: an inhibition constant derived from a docking score, shown with two significant digits and a unit per number (8.11). */
export type FigureKind = 'energy' | 'probability' | 'affinity' | 'distance' | 'count' | 'duration' | 'decimal' | 'ki' | 'generic';

export interface FigureProps {
  /** The document the API sent; `state` is never inferred from the value. */
  figure: Pick<FigureDoc, 'state'> & {
    value?: number | null;
    unit?: string | null;
    reason?: string | null;
    raw?: string | null;
    code?: string | null;
    basis?: string;
    direction?: FigureDoc['direction'] | null;
    evidence?: FigureDoc['evidence'] | null;
    uncertainty?: FigureDoc['uncertainty'] | null;
  };
  /** Provenance basis (L3): a DLG line, a plan hash, a measurement. Required unless `figure.basis` exists. */
  basis?: string;
  kind?: FigureKind;
  /** Table precision or popover precision (8.11). */
  where?: 'table' | 'popover';
  decimals?: number;
  /** The five parts, when already known; otherwise `explain` loads them when the popover opens. */
  provenance?: Partial<ProvenanceParts>;
  explain?: () => Promise<Partial<ProvenanceParts>>;
  /** Show every evidence chip (Show provenance everywhere). */
  showAllEvidence?: boolean;
  /** The struck-through `Not valid` rendering (8.4 invalid result). */
  invalid?: string | null;
  className?: string;
  /** What the pending state waits for (`waiting for GNINA`). */
  pendingWhat?: string;
}

export const FIGURE_STATE_ORDER: readonly FigureState[] = ['value', 'zero', 'estimated', 'missing', 'not_applicable', 'nonfinite', 'pending', 'failed'];

function number(value: number, kind: FigureKind, where: 'table' | 'popover', decimals?: number, unit?: string | null): { text: string; unit: string } {
  switch (kind) {
    case 'ki': {
      const nM = kiToNanomolar(value, unit);
      if (nM === null) return { text: formatDecimal(value, decimals ?? (where === 'table' ? 2 : 3)), unit: '' };
      const q = formatKi(nM);
      return { text: q.number, unit: q.unit };
    }
    case 'energy': {
      const q = formatEnergy(value, where);
      return { text: q.number, unit: q.unit };
    }
    case 'probability':
      return { text: formatProbability(value, where), unit: '' };
    case 'affinity':
      return { text: formatAffinity(value, where), unit: '' };
    case 'distance': {
      const q = formatDistance(value, where);
      return { text: q.number, unit: q.unit };
    }
    case 'count':
      return { text: formatCount(value), unit: '' };
    case 'duration':
      return { text: formatDuration(value), unit: '' };
    case 'decimal':
      return { text: formatDecimal(value, decimals ?? (where === 'table' ? 1 : 2)), unit: '' };
    default:
      return { text: formatDecimal(value, decimals ?? (Number.isInteger(value) ? 0 : where === 'table' ? 2 : 3)), unit: '' };
  }
}

/** The text of a figure in one state (exported so tables and tests can assert the eight renderings). */
export function figureText(props: Pick<FigureProps, 'figure' | 'kind' | 'where' | 'decimals' | 'pendingWhat'>): { text: string; unit: string; approx: boolean } {
  const { figure, kind = 'generic', where = 'table', decimals, pendingWhat } = props;
  const unit = figure.unit ?? '';
  // A state that promises a number with none in the document (null, absent, NaN) is a number that is not there: said so, never printed as an invented 0.0.
  const absent = { text: copy('ui.figure.not_available', { reason: figure.reason ?? copy('ui.figure.reason.engine_did_not_report') }), unit: '', approx: false };
  const has = typeof figure.value === 'number' && Number.isFinite(figure.value);
  switch (figure.state) {
    case 'value': {
      if (!has) return absent;
      const n = number(figure.value as number, kind, where, decimals, unit);
      return { text: n.text, unit: n.unit || unit, approx: false };
    }
    case 'zero': {
      const n = number(0, kind, where, decimals ?? 2);
      return { text: n.text, unit: n.unit || unit, approx: false };
    }
    case 'estimated': {
      if (!has) return absent;
      const n = number(figure.value as number, kind, where, decimals, unit);
      return { text: n.text, unit: n.unit || unit, approx: true };
    }
    case 'missing':
      return absent;
    case 'not_applicable':
      return { text: copy('ui.figure.not_applicable', { reason: figure.reason ?? '' }), unit: '', approx: false };
    case 'nonfinite':
      return { text: copy('ui.figure.not_finite', { raw: figure.raw ?? '' }), unit: '', approx: false };
    case 'pending':
      return { text: copy('ui.figure.pending', { what: pendingWhat ?? figure.reason ?? '' }), unit: '', approx: false };
    case 'failed':
      return { text: copy('ui.figure.failed', { reason: figure.reason ?? figure.code ?? '' }), unit: '', approx: false };
  }
}

export function Figure(props: FigureProps) {
  const { figure, basis, kind = 'generic', where = 'table', provenance, explain, showAllEvidence = false, invalid, className } = props;
  const [open, setOpen] = useState(false);
  const [parts, setParts] = useState<Partial<ProvenanceParts> | null>(provenance ?? null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const labelId = useId();
  const { text, unit, approx } = figureText({ figure, kind, where, decimals: props.decimals, pendingWhat: props.pendingWhat });
  const resolvedBasis = basis ?? figure.basis ?? '';
  const isNumber = figure.state === 'zero' || ((figure.state === 'value' || figure.state === 'estimated') && typeof figure.value === 'number' && Number.isFinite(figure.value));

  // The popover follows the pointer: hovering shows it, leaving the figure and its popover closes it after a short grace (so the pointer can cross the gap
  // between them), and a click or Enter pins it until it is dismissed (a second click, Esc, a click outside). Without the close on leave, hovering across a
  // table left one popover per cell open, and a click on a figure that hover had opened closed it again. Focus alone opens nothing: Tab must not trap (2.1.2).
  const pinned = useRef(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  const cancelLeave = () => window.clearTimeout(leaveTimer.current);
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  const show = (next: boolean) => {
    setOpen(next);
    if (next && !parts && explain && !loading) {
      setLoading(true);
      explain()
        .then((p) => setParts(p))
        .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)))
        .finally(() => setLoading(false));
    }
  };
  /** Radix asks to open or close: a click or Enter on the figure, Esc, a click outside. Opening this way pins the popover; closing lets go of it. */
  const onOpenChange = (next: boolean) => {
    cancelLeave();
    pinned.current = next;
    show(next);
  };
  const pointerIn = () => {
    cancelLeave();
    if (!open) show(true);
  };
  const pointerOut = () => {
    cancelLeave();
    if (pinned.current) return;
    leaveTimer.current = window.setTimeout(() => show(false), HOVER_CLOSE_MS);
  };

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cn(
            'figure inline-flex max-w-full items-baseline gap-1 rounded-1 border border-transparent px-0.5 text-left align-baseline hover:border-line-2 focus-visible:border-line-2',
            isNumber ? 'num' : 'text-sm text-ink-2',
            invalid && 'line-through decoration-crit decoration-2',
            className,
          )}
          data-figure-state={figure.state}
          data-invalid={invalid ?? undefined}
          aria-label={invalid ? `${text}${unit ? NBSP + unit : ''} (${copy('ui.figure.not_valid')})` : undefined}
          aria-describedby={labelId}
          onMouseEnter={pointerIn}
          onMouseLeave={pointerOut}
          onClick={(event) => {
            // A popover that hover opened is kept by the click, not toggled shut under the pointer.
            if (open && !pinned.current) {
              event.preventDefault();
              pinned.current = true;
            }
          }}
        >
          {approx ? <span aria-hidden="true">{APPROX} </span> : null}
          <span>{text}</span>
          {unit ? <span className="unit">{unit}</span> : null}
          {figure.state === 'estimated' || showAllEvidence ? <EvidenceChip evidence={figure.evidence ?? 'estimate'} showAll={showAllEvidence} className="ml-1" /> : null}
          {invalid ? <span className="ml-1 text-xs font-[500] no-underline text-crit-text">{copy('ui.figure.not_valid')}</span> : null}
          <span id={labelId} className="sr-only">
            {copy('ui.figure.open')}
          </span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onMouseEnter={cancelLeave}
          onMouseLeave={pointerOut}
          className="glass z-[var(--z-tooltip)] w-[22rem] max-w-[calc(100vw-2*var(--gutter))] rounded-3 border border-line-2 p-4 text-sm text-ink shadow-pop"
          aria-label={copy('ui.figure.open')}
        >
          <ProvenanceBody figure={figure} basis={resolvedBasis} parts={parts} loading={loading} error={loadError} kind={kind} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The range a figure's uncertainty spans: a Ki is worded in its own units, anything else as two plain numbers. */
function uncertaintyText(figure: FigureProps['figure'], kind: FigureKind): string | undefined {
  const range = figure.uncertainty;
  if (!range) return undefined;
  if (kind === 'ki') {
    const low = kiToNanomolar(range.low, figure.unit);
    const high = kiToNanomolar(range.high, figure.unit);
    if (low !== null && high !== null) return copy('ui.figure.ki_uncertainty', { range: formatKiBounds(low, high) });
  }
  return copy('ui.figure.uncertainty', { low: formatDecimal(range.low, 2), high: formatDecimal(range.high, 2) });
}

function ProvenanceBody({ figure, basis, parts, loading, error, kind }: { figure: FigureProps['figure']; basis: string; parts: Partial<ProvenanceParts> | null; loading: boolean; error: string | null; kind: FigureKind }) {
  const popover = figureText({ figure, kind, where: 'popover' });
  const rows: [string, ReactNode][] = [
    [copy('ui.provenance.what'), parts?.what],
    [copy('ui.provenance.how'), parts?.how],
    [copy('ui.provenance.how_sure'), parts?.how_sure ?? (figure.uncertainty ? uncertaintyText(figure, kind) : undefined)],
    [copy('ui.provenance.compare'), parts?.compare],
    [copy('ui.provenance.source'), parts?.source ?? basis],
  ];
  return (
    <div className="space-y-2">
      <p className="num text-md font-[600]">
        {popover.approx ? `${APPROX} ` : ''}
        {popover.text}
        {popover.unit ? <span className="unit"> {popover.unit}</span> : null}
      </p>
      {figure.raw ? (
        <p className="mono text-xs text-ink-2">
          {copy('ui.error.engine_quote')} {figure.raw}
        </p>
      ) : null}
      {loading ? <p className="text-ink-2">{copy('ui.provenance.loading')}</p> : null}
      {error ? <p className="text-ink-2">{copy('ui.provenance.unavailable', { reason: error })}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {rows.map(([k, v]) =>
          v ? (
            <div key={k} className="contents">
              <dt className="text-ink-3">{k}</dt>
              <dd className="break-words">{v}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <p className="mono text-xs text-ink-3">{copy('ui.figure.basis', { basis })}</p>
      {figure.evidence ? <EvidenceChip evidence={figure.evidence} showAll /> : null}
    </div>
  );
}
