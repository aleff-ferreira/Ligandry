// The estimate of a job (ligandry/estimate.py, API_CONTRACT 8.18), drawn the same way wherever a job is about to start or to be approved: the CABS review, the
// Review step of a screen, the confirmation after a submission, the person's own submissions and the operator's console. The time is a range with its typical
// value and the evidence behind it; the stages are a thin bar with their numbers beside it; the hardware is four tiles (the GPU and how much of its memory,
// the cores, memory, disk); the cost is energy and hours, and money only where the person set a price. Nothing here is a promise: the words say how it was found.
// @copy-sections: results.estimate
import { useId, type ReactNode } from 'react';
import type { EstimateEvidence, JobEstimateDoc } from '../api';
import { formatCount, formatDecimal, formatDuration, formatMegabytes, formatPercent } from '../lib';
import { copy } from '../messages';
import { Banner, Legend, Popover, cn } from '../ui';
import { EVIDENCE_ORDER, barEnd, moneyText, percentAlong, sliceOpacity, stageSlices } from './model';

export interface EstimateCardProps {
  estimate: JobEstimateDoc;
  /** `compact` is for a narrow column (the review beside a form): the stages are a bar and a sentence, the tiles are two by two. */
  variant?: 'full' | 'compact';
  /** `resources` puts the hardware first and larger: what the job would occupy is what the person is deciding on (the operator's review). */
  emphasis?: 'time' | 'resources';
  /** What stands in the title's place (`Screen of 1,198 molecules`). The estimate's own title when absent. */
  heading?: ReactNode;
  /** How long the jobs ahead of this one hold the computer, and how many they are: the card then says when this one could start and end. */
  queue?: { ahead_seconds: number; position?: number } | null;
  /** False where the page already shows the warnings above the card (the operator's queue), so they are not read twice. */
  showWarnings?: boolean;
  className?: string;
}

const EVIDENCE_WORD: Record<EstimateEvidence, () => string> = {
  measured: () => copy('results.estimate.evidence.measured'),
  calibrated: () => copy('results.estimate.evidence.calibrated'),
  estimated: () => copy('results.estimate.evidence.estimated'),
};
const EVIDENCE_NOTE: Record<EstimateEvidence, () => string> = {
  measured: () => copy('results.estimate.evidence.measured_note'),
  calibrated: () => copy('results.estimate.evidence.calibrated_note'),
  estimated: () => copy('results.estimate.evidence.estimated_note'),
};

/** How sure the numbers are, in a word, with what each word means one click away. The word is always printed; the popover only explains it. */
function EvidenceChip({ evidence }: { evidence: EstimateEvidence }) {
  const known = evidence in EVIDENCE_WORD ? evidence : 'estimated';
  return (
    <Popover
      label={copy('results.estimate.evidence_title')}
      align="end"
      trigger={
        <button
          type="button"
          className="inline-flex h-6 items-center gap-1.5 rounded-1 border border-line-2 bg-surface-2 px-2 text-xs font-[500] text-ink-2 hover:bg-hover hover:text-ink"
          data-evidence={known}
          aria-label={copy('results.estimate.evidence_label', { word: EVIDENCE_WORD[known]() })}
        >
          <span className="chart-fill block size-1.5 rounded-full bg-ink-2" aria-hidden="true" />
          {EVIDENCE_WORD[known]()}
        </button>
      }
    >
      <p className="text-sm font-[600] text-ink">{copy('results.estimate.evidence_title')}</p>
      <ul className="mt-2 space-y-2 text-sm">
        {EVIDENCE_ORDER.map((kind) => (
          <li key={kind} className={cn('rounded-2 px-2 py-1.5', kind === known ? 'bg-surface-2 text-ink' : 'text-ink-2')} aria-current={kind === known ? 'true' : undefined}>
            <span className="font-[600]">{EVIDENCE_WORD[kind]()}</span>
            <span className="block text-xs text-ink-2">{EVIDENCE_NOTE[kind]()}</span>
          </li>
        ))}
      </ul>
    </Popover>
  );
}

/** The range as a bar: the span from the quick end to the slow end, and a mark at the typical value. The numbers are printed under it; the bar is a picture of them. */
function RangeBar({ seconds }: { seconds: JobEstimateDoc['seconds'] }) {
  const end = barEnd(seconds);
  const left = percentAlong(seconds.low, end);
  const right = percentAlong(seconds.high, end);
  const mark = percentAlong(seconds.typical, end);
  return (
    <div
      className="relative h-6"
      role="img"
      aria-label={copy('results.estimate.range_label', { low: formatDuration(seconds.low), high: formatDuration(seconds.high), typical: formatDuration(seconds.typical) })}
      data-estimate-range=""
    >
      <div className="absolute inset-x-0 top-1/2 h-px bg-line-2" />
      <div className="chart-fill absolute top-1/2 h-2 -translate-y-1/2 rounded-pill bg-ink-3 opacity-40" style={{ left: `${left}%`, width: `${Math.max(right - left, 1)}%` }} />
      <div className="chart-fill absolute top-1/2 h-5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-pill bg-ink" style={{ left: `${mark}%` }} />
    </div>
  );
}

function Tile({ name, legend, value, note, large }: { name: string; legend: string; value: ReactNode; note?: ReactNode; large: boolean }) {
  return (
    <div className="panel-well flex min-w-0 flex-col gap-1 p-3" data-estimate-tile={name}>
      <Legend>{legend}</Legend>
      <div className={cn('readout break-words text-ink', large ? 'text-lg font-[500]' : 'text-md')}>{value}</div>
      {note ? <div className="text-xs text-ink-3">{note}</div> : null}
    </div>
  );
}

function HardwareTiles({ estimate, large }: { estimate: JobEstimateDoc; large: boolean }) {
  const { hardware, cost } = estimate;
  const gpu = hardware?.gpu;
  const cpu = hardware?.cpu;
  const missing = copy('results.estimate.not_estimated');
  return (
    <div className="grid grid-cols-2 gap-2.5 @lg:grid-cols-4" data-estimate-hardware="">
      <Tile
        name="gpu"
        legend={copy('results.estimate.gpu')}
        large={large}
        value={gpu?.needed ? (gpu.device ?? copy('results.estimate.gpu_unnamed')) : copy('results.estimate.gpu_none')}
        note={
          gpu?.needed
            ? copy('results.estimate.gpu_note', { memory: gpu.vram_mib ? formatMegabytes(gpu.vram_mib) : missing, duration: formatDuration(gpu.gpu_seconds) })
            : copy('results.estimate.gpu_none_note')
        }
      />
      <Tile
        name="cpu"
        legend={copy('results.estimate.cpu')}
        large={large}
        value={cpu ? copy('results.estimate.cpu_threads', { count: cpu.threads, n: formatCount(cpu.threads) }) : missing}
        note={cpu ? copy('results.estimate.cpu_note', { hours: formatDecimal(cost?.cpu_core_hours ?? cpu.core_seconds / 3600, 2) }) : undefined}
      />
      <Tile name="memory" legend={copy('results.estimate.memory')} large={large} value={hardware?.memory_mib ? formatMegabytes(hardware.memory_mib) : missing} note={hardware?.memory_mib ? copy('results.estimate.memory_note') : undefined} />
      <Tile name="disk" legend={copy('results.estimate.disk')} large={large} value={hardware?.disk_mib ? formatMegabytes(hardware.disk_mib) : missing} note={hardware?.disk_mib ? copy('results.estimate.disk_note') : undefined} />
    </div>
  );
}

/** The stages as a thin stacked bar (darker is earlier; a hatched segment holds the GPU) and, beside it, what each one takes, so the picture is never alone. */
function StageBreakdown({ estimate, compact }: { estimate: JobEstimateDoc; compact: boolean }) {
  const slices = stageSlices(estimate.stages ?? []);
  if (slices.length < 2) return null;
  const labelled = slices.map(({ stage, share }) => copy('results.estimate.stage_row', { label: stage.label, duration: formatDuration(stage.seconds), share: formatPercent(share) })).join('; ');
  return (
    <div className="space-y-2" data-estimate-stages="">
      <Legend as="p">{copy('results.estimate.stages')}</Legend>
      <div className="flex h-2 w-full gap-px overflow-hidden rounded-pill bg-surface-3" role="img" aria-label={labelled}>
        {slices.map(({ stage, share, order }) => (
          <span
            key={stage.id}
            className="chart-fill block h-full bg-ink"
            data-resource={stage.resource}
            style={{
              flex: `${Math.max(share, 0.004)} 1 0`,
              opacity: sliceOpacity(order, slices.length),
              backgroundImage: stage.resource === 'gpu' ? 'repeating-linear-gradient(135deg, var(--bg-1) 0 2px, transparent 2px 5px)' : undefined,
            }}
          />
        ))}
      </div>
      <ul className={cn('grid gap-x-5 gap-y-1 text-xs text-ink-2', !compact && '@md:grid-cols-2')}>
        {slices.map(({ stage, share, order }) => (
          <li key={stage.id} className="flex min-w-0 items-center gap-2">
            <span
              className="chart-fill block size-2.5 shrink-0 rounded-[2px] bg-ink"
              aria-hidden="true"
              style={{ opacity: sliceOpacity(order, slices.length), backgroundImage: stage.resource === 'gpu' ? 'repeating-linear-gradient(135deg, var(--bg-1) 0 2px, transparent 2px 4px)' : undefined }}
            />
            <span className="min-w-0 flex-1 truncate" title={stage.label}>
              {stage.label}
            </span>
            <span className="num shrink-0 text-ink">{formatDuration(stage.seconds)}</span>
            <span className="num w-9 shrink-0 text-right text-ink-3">{formatPercent(share)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CostLine({ estimate }: { estimate: JobEstimateDoc }) {
  const cost = estimate.cost;
  if (!cost) return null;
  const rows: [string, string][] = [];
  if (cost.gpu_hours > 0) rows.push([copy('results.estimate.cost_gpu'), formatDecimal(cost.gpu_hours, 2)]);
  rows.push([copy('results.estimate.cost_cpu'), formatDecimal(cost.cpu_core_hours, 2)]);
  rows.push([copy('results.estimate.cost_energy'), copy('results.estimate.kwh', { value: formatDecimal(cost.energy_kwh, cost.energy_kwh < 0.1 ? 4 : 2) })]);
  // Money is only what the owner priced: until prices are set the card says so, in words, and never prints a zero or a guess in its place.
  const money = cost.money;
  rows.push([copy('results.estimate.cost_money'), money ? moneyText(money) : copy('results.estimate.not_priced')]);
  return (
    <div className="space-y-1" data-estimate-cost="" data-priced={money ? 'yes' : 'no'}>
      <dl className="flex flex-wrap gap-x-6 gap-y-1.5 text-sm">
        {rows.map(([name, value]) => (
          <div key={name} className="flex items-baseline gap-1.5">
            <dt className="legend">{name}</dt>
            <dd className={cn('num', money || name !== copy('results.estimate.cost_money') ? 'text-ink' : 'text-ink-2')}>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-ink-3" data-estimate-basis="">
        {money ? (money.basis ? copy('results.estimate.priced_as', { basis: money.basis }) : null) : copy('results.estimate.not_priced_note')}
      </p>
    </div>
  );
}

export function EstimateCard({ estimate, variant = 'full', emphasis = 'time', heading, queue, showWarnings = true, className }: EstimateCardProps) {
  const titleId = useId();
  const compact = variant === 'compact';
  const resourcesFirst = emphasis === 'resources';
  const seconds = estimate.seconds;
  const hardware = <HardwareTiles estimate={estimate} large={resourcesFirst} />;
  return (
    <section aria-labelledby={titleId} className={cn('panel @container space-y-4 p-4 sm:p-5', className)} data-estimate={estimate.kind} data-evidence={estimate.evidence} data-variant={variant}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 space-y-1">
          <Legend as="p">{copy('results.estimate.label')}</Legend>
          <h3 id={titleId} className="font-display text-lg font-medium tracking-[-0.01em] text-ink">
            {heading ?? estimate.title}
          </h3>
          {estimate.summary ? <p className="text-sm text-ink-2">{estimate.summary}</p> : null}
        </div>
        <EvidenceChip evidence={estimate.evidence} />
      </header>

      {showWarnings && estimate.warnings && estimate.warnings.length > 0 ? (
        <Banner kind="heads_up" live="status" title={copy('results.estimate.warnings')} className="border-line-2" data-estimate-warnings="">
          <ul className="list-inside list-disc space-y-0.5">
            {estimate.warnings.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Banner>
      ) : null}

      {resourcesFirst ? hardware : null}

      <div className="grid gap-x-6 gap-y-3 @md:grid-cols-[auto_minmax(0,1fr)] @md:items-end" data-estimate-time="">
        <div className="cell-instrument">
          <Legend>{copy('results.estimate.typical')}</Legend>
          <div className="kpi" data-estimate-typical={seconds.typical}>
            {formatDuration(seconds.typical)}
          </div>
        </div>
        <div className="space-y-1">
          <RangeBar seconds={seconds} />
          <div className="flex justify-between gap-3 text-xs text-ink-3">
            <span>
              {copy('results.estimate.low')} <span className="num text-ink-2">{formatDuration(seconds.low)}</span>
            </span>
            <span>
              {copy('results.estimate.high')} <span className="num text-ink-2">{formatDuration(seconds.high)}</span>
            </span>
          </div>
        </div>
      </div>

      {queue ? (
        <p className="rounded-2 border border-line bg-surface-2 px-3 py-2 text-sm text-ink-2" data-estimate-queue="">
          {copy('results.estimate.queue', {
            ahead: formatDuration(queue.ahead_seconds),
            start: formatDuration(queue.ahead_seconds),
            end: formatDuration(queue.ahead_seconds + seconds.typical),
            count: queue.position ?? 0,
            n: formatCount(queue.position ?? 0),
          })}
        </p>
      ) : null}

      <StageBreakdown estimate={estimate} compact={compact} />

      {resourcesFirst ? null : hardware}
      <CostLine estimate={estimate} />

      {estimate.parts && estimate.parts.length > 1 ? (
        <div className="space-y-1.5" data-estimate-parts="">
          <Legend as="p">{copy('results.estimate.parts')}</Legend>
          <ul className="space-y-1 text-sm">
            {estimate.parts.map((part, i) => (
              <li key={`${part.kind ?? 'part'}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-line pb-1 last:border-0 last:pb-0">
                <span className="text-ink">{part.title ?? part.kind}</span>
                <span className="num text-ink-2">
                  {part.seconds ? formatDuration(part.seconds.typical) : copy('results.estimate.not_estimated')}
                  {part.hardware?.gpu?.needed && part.hardware.gpu.vram_mib ? ` · ${formatMegabytes(part.hardware.gpu.vram_mib)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {estimate.notes && estimate.notes.length > 0 ? (
        <ul className="space-y-1 text-xs text-ink-3" aria-label={copy('results.estimate.notes')} data-estimate-notes="">
          {estimate.notes.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
