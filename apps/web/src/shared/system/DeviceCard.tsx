// A graphics card or the processor, as an engine can use it (UX_SPEC 7.1 detail page, API_CONTRACT 4.21): name, memory,
// driver, compute capability, what the card is doing now, and which device number each engine counts it as. A value the
// platform does not expose says why (L6), never a blank.
import { formatMegabytes, formatPercent } from '../lib';
import { copy } from '../messages';
import { Switch, cn } from '../ui';
import { Measure } from './Measure';
import type { GpuInfo } from './types';

export interface DeviceCardProps {
  device: GpuInfo & { allowed?: boolean; index_for?: Record<string, number | null> };
  /** `Use for docking`; absent when the choice is not offered here. */
  onAllowedChange?: (allowed: boolean) => void;
  /** Display names for engine ids. */
  engineNames?: Record<string, string>;
  className?: string;
}

export function DeviceCard({ device, onAllowedChange, engineNames = {}, className }: DeviceCardProps) {
  const free = device.memory_free_mb;
  const basis = `device:${device.id}:${device.source}`;
  const indexes = Object.entries(device.index_for ?? {}).filter(([, index]) => index !== null);
  return (
    <section aria-label={device.name} className={cn('space-y-2 rounded-3 border border-line-2 bg-surface-1 p-4', className)} data-device={device.id}>
      <h3 className="text-base font-[600] text-ink">{device.name}</h3>
      <ul className="grid gap-x-6 gap-y-1 text-sm text-ink-2 sm:grid-cols-2">
        <li>
          {free === null ? (
            copy('engines.manage.device.memory_total', { total: formatMegabytes(device.memory_mb) })
          ) : (
            <>
              {copy('engines.manage.device.memory_label')} <Measure kind="size" text={formatMegabytes(free)} basis={basis} what={copy('engines.manage.device.memory_free_what')} /> {copy('engines.manage.device.of')}{' '}
              <Measure kind="size" text={formatMegabytes(device.memory_mb)} basis={basis} what={copy('engines.manage.device.memory_total_what')} />
            </>
          )}
        </li>
        <li>{copy('engines.manage.device.driver', { driver: device.driver })}</li>
        <li>{device.compute_cap ? copy('engines.manage.device.compute', { cc: device.compute_cap }) : copy('engines.manage.device.compute_unknown')}</li>
        <li>
          {device.utilisation_pct === null
            ? (device.unavailable_reason ?? copy('engines.manage.device.busy_unknown'))
            : copy('engines.manage.device.busy', { percent: formatPercent(device.utilisation_pct / 100) })}
        </li>
      </ul>
      {indexes.length > 0 ? (
        <ul className="space-y-0.5 text-sm text-ink-2">
          {indexes.map(([engine, index]) => (
            <li key={engine}>{copy('engines.manage.device.index_for', { engine: engineNames[engine] ?? engine, index: index ?? 0 })}</li>
          ))}
        </ul>
      ) : null}
      {onAllowedChange ? <Switch label={copy('engines.manage.device.use')} checked={device.allowed !== false} onChange={onAllowedChange} /> : null}
    </section>
  );
}
