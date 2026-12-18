// The estimate of a job in one glance: a row of the numbers somebody who has to say yes or no reads first. How long (the range, and how it was found), what it holds on the
// GPU, how many cores for how long, memory, disk, the energy, and the money, or that nothing is priced. Every cell has its legend, so the row reads the same aloud as
// by eye; the full card (EstimateCard) is the way to the stages and the warnings.
// @copy-sections: results.estimate
import type { ReactNode } from 'react';
import type { JobEstimateDoc } from '../api';
import { formatDecimal, formatDuration, formatDurationRange, formatMegabytes } from '../lib';
import { copy } from '../messages';
import { cn } from '../ui';
import { moneyText } from './model';

function Cell({ name, legend, children, tone = 'ink' }: { name: string; legend: string; children: ReactNode; tone?: 'ink' | 'quiet' }) {
  return (
    <div className="min-w-0 space-y-0.5" data-estimate-cell={name}>
      <dt className="legend">{legend}</dt>
      <dd className={cn('readout break-words text-sm', tone === 'ink' ? 'text-ink' : 'text-ink-2')}>{children}</dd>
    </div>
  );
}

const EVIDENCE: Record<string, () => string> = {
  measured: () => copy('results.estimate.evidence.measured'),
  calibrated: () => copy('results.estimate.evidence.calibrated'),
  estimated: () => copy('results.estimate.evidence.estimated'),
};

/** `narrow` is for a column that is not the width of the page (a dialog): three cells to a row at most, instead of seven. */
export function EstimateStrip({ estimate, className, columns = 'wide' }: { estimate: JobEstimateDoc; className?: string; columns?: 'wide' | 'narrow' }) {
  const { hardware, cost, seconds } = estimate;
  const gpu = hardware?.gpu;
  const cpu = hardware?.cpu;
  const money = cost?.money;
  return (
    <dl className={cn('grid grid-cols-2 gap-x-5 gap-y-3 rounded-2 border border-line bg-surface-2 px-3 py-2.5', columns === 'wide' ? 'sm:grid-cols-4 lg:grid-cols-7' : 'sm:grid-cols-3', className)} data-estimate-strip={estimate.evidence}>
      <Cell name="time" legend={copy('results.estimate.time')}>
        <span className="font-[600]">{formatDuration(seconds.typical)}</span>
        <span className="block text-xs text-ink-3">
          {copy('results.estimate.range_short', { range: formatDurationRange({ low: seconds.low, high: seconds.high }) })} · {(EVIDENCE[estimate.evidence] ?? EVIDENCE.estimated!)()}
        </span>
      </Cell>
      <Cell name="gpu" legend={copy('results.estimate.gpu')} tone={gpu?.needed ? 'ink' : 'quiet'}>
        {gpu?.needed ? (
          <>
            <span>{gpu.vram_mib ? formatMegabytes(gpu.vram_mib) : copy('results.estimate.not_estimated')}</span>
            <span className="block text-xs text-ink-3">{gpu.device ?? copy('results.estimate.gpu_unnamed')}</span>
          </>
        ) : (
          copy('results.estimate.gpu_none')
        )}
      </Cell>
      <Cell name="cpu" legend={copy('results.estimate.cpu')}>
        {cpu ? (
          <>
            <span>{copy('results.estimate.cpu_threads', { count: cpu.threads, n: String(cpu.threads) })}</span>
            <span className="block text-xs text-ink-3">{copy('results.estimate.cpu_note', { hours: formatDecimal(cost?.cpu_core_hours ?? cpu.core_seconds / 3600, 2) })}</span>
          </>
        ) : (
          copy('results.estimate.not_estimated')
        )}
      </Cell>
      <Cell name="memory" legend={copy('results.estimate.memory')}>
        {hardware?.memory_mib ? formatMegabytes(hardware.memory_mib) : copy('results.estimate.not_estimated')}
      </Cell>
      <Cell name="disk" legend={copy('results.estimate.disk')}>
        {hardware?.disk_mib ? formatMegabytes(hardware.disk_mib) : copy('results.estimate.not_estimated')}
      </Cell>
      <Cell name="energy" legend={copy('results.estimate.cost_energy')}>
        {copy('results.estimate.kwh', { value: formatDecimal(cost?.energy_kwh ?? 0, (cost?.energy_kwh ?? 0) < 0.1 ? 4 : 2) })}
      </Cell>
      <Cell name="money" legend={copy('results.estimate.cost_money')} tone={money ? 'ink' : 'quiet'}>
        {money ? (
          <>
            <span>{moneyText(money)}</span>
            {money.basis ? <span className="block text-xs text-ink-3">{money.basis}</span> : null}
          </>
        ) : (
          copy('results.estimate.not_priced')
        )}
      </Cell>
    </dl>
  );
}
