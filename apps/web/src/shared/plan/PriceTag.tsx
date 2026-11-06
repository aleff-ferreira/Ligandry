// Price tag (UX_SPEC 2.8): time, disk, GPU memory and risk for a choice, computed for this molecule set on this machine, each
// with an evidence chip. Where nothing was measured the tag says so: `No estimate yet. The first batch will tell us.`
// Every number opens its provenance (L3); a range is shown as the server sent it, never collapsed to one invented value.
import type { ReactNode } from 'react';
import type { Evidence } from '../../entities/figure';
import type { Range } from '../../entities/units';
import { formatBytes, formatDuration, formatDurationRange } from '../lib';
import { copy } from '../messages';
import { useUiStore } from '../shell';
import { EvidenceChip, ProvenancePopover, cn } from '../ui';

export interface QuantityFigureProps {
  /** The text of the number, already formatted by `shared/lib/format`. */
  text: string;
  /** What the number is, for the first line of the popover (`Estimated time`). */
  what: string;
  /** Where it comes from (L3): a plan hash and field, a measurement, an engine's documentation. */
  basis: string;
  evidence?: Evidence | null;
  how?: string;
  className?: string;
}

/** A number that is not a single `Figure` value (a range of seconds, a byte count) with the same provenance popover. */
export function QuantityFigure({ text, what, basis, evidence, how, className }: QuantityFigureProps) {
  const showAll = useUiStore((s) => s.showProvenance);
  return (
    <span className={cn('inline-flex items-baseline gap-1', className)}>
      <ProvenancePopover
        label={copy('ui.figure.open')}
        basis={basis}
        parts={{ what, how }}
        trigger={
          <button type="button" className="figure num rounded-1 border border-transparent px-0.5 text-left hover:border-line-2 focus-visible:border-line-2" aria-label={`${text}. ${copy('ui.figure.open')}`}>
            {text}
          </button>
        }
      />
      {evidence ? <EvidenceChip evidence={evidence} showAll={showAll} /> : null}
    </span>
  );
}

/** `28 to 41 min` for a range of seconds, `41 min` when both ends agree. */
export function durationText(range: Range): string {
  return Math.round(range.low) === Math.round(range.high) ? formatDuration(range.high) : formatDurationRange(range);
}

export interface PriceTagProps {
  seconds?: Range | null;
  diskBytes?: number | null;
  vramBytes?: number | null;
  /** A sentence of the server's about what could go wrong (`scores may move 1 kcal/mol between seeds`). */
  risk?: ReactNode;
  evidence?: Evidence | null;
  /** Provenance basis of the numbers, for example `plan:a3f9c2:estimates`. */
  basis: string;
  className?: string;
}

export function PriceTag({ seconds, diskBytes, vramBytes, risk, evidence, basis, className }: PriceTagProps) {
  const nothing = !seconds && diskBytes == null && vramBytes == null && !risk;
  if (nothing) {
    return (
      <p className={cn('text-sm text-ink-2', className)} data-price-tag="none">
        {copy('plan.price.none')}
      </p>
    );
  }
  return (
    <dl className={cn('flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm', className)} data-price-tag="">
      {seconds ? (
        <div className="flex items-baseline gap-1">
          <dt className="text-ink-3">{copy('plan.price.time')}</dt>
          <dd>
            {copy('plan.price.about')} <QuantityFigure text={durationText(seconds)} what={copy('plan.price.what_time')} basis={`${basis}:seconds`} evidence={evidence} />
          </dd>
        </div>
      ) : null}
      {diskBytes != null ? (
        <div className="flex items-baseline gap-1">
          <dt className="text-ink-3">{copy('plan.price.disk')}</dt>
          <dd>
            <QuantityFigure text={formatBytes(diskBytes)} what={copy('plan.price.what_disk')} basis={`${basis}:disk`} evidence={evidence} />
          </dd>
        </div>
      ) : null}
      {vramBytes != null ? (
        <div className="flex items-baseline gap-1">
          <dt className="text-ink-3">{copy('plan.price.vram')}</dt>
          <dd>
            <QuantityFigure text={formatBytes(vramBytes)} what={copy('plan.price.what_vram')} basis={`${basis}:vram`} evidence={evidence} />
          </dd>
        </div>
      ) : null}
      {risk ? (
        <div className="flex items-baseline gap-1">
          <dt className="text-ink-3">{copy('plan.price.risk')}</dt>
          <dd className="text-ink-2">{risk}</dd>
        </div>
      ) : null}
    </dl>
  );
}
