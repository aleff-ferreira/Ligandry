// Funnel (UX_SPEC 6.1): where the molecules of a screen are, as one proportional bar and five counted tiles. The bar
// is layers scaled from the left (so only a transform moves); every segment is also a word and a number in the legend
// and the tiles, so colour is never the only carrier. The sentence the server writes stays, for screen readers.
import { formatCount } from '../lib';
import { copy } from '../messages';
import { AnimatedNumber, Kpi, cn } from '../ui';

export interface FunnelCounts {
  input: number;
  prepared: number;
  docked: number;
  failed: number;
  skipped: number;
}

const motion = { transitionProperty: 'transform', transitionDuration: 'var(--dur-4)', transitionTimingFunction: 'var(--ease-expo)' } as const;

/** Cumulative widths of the stacked layers, as fractions of the input: skipped, then failed, then docked on top. */
export function funnelLayers(c: FunnelCounts): { skipped: number; failed: number; docked: number } {
  const total = Math.max(1, c.input);
  const docked = Math.min(1, c.docked / total);
  const failed = Math.min(1, (c.docked + c.failed) / total);
  const skipped = Math.min(1, (c.docked + c.failed + c.skipped) / total);
  return { skipped, failed, docked };
}

export function Funnel({ counts, className }: { counts: FunnelCounts; className?: string }) {
  const layers = funnelLayers(counts);
  const waiting = Math.max(0, counts.input - counts.docked - counts.failed - counts.skipped);
  const fmt = (n: number) => formatCount(Math.round(n));
  const tiles: { id: string; legend: string; value: number }[] = [
    { id: 'input', legend: copy('results.live.funnel_input'), value: counts.input },
    { id: 'prepared', legend: copy('results.live.funnel_prepared'), value: counts.prepared },
    { id: 'docked', legend: copy('results.live.funnel_docked'), value: counts.docked },
    { id: 'failed', legend: copy('results.live.funnel_failed'), value: counts.failed },
    { id: 'skipped', legend: copy('results.live.funnel_skipped'), value: counts.skipped },
  ];
  return (
    <div className={cn('space-y-4', className)} data-funnel="">
      <p className="sr-only">
        {copy('ui.run.live.funnel_line', { input: formatCount(counts.input), prepared: formatCount(counts.prepared), docked: formatCount(counts.docked), failed: formatCount(counts.failed), skipped: formatCount(counts.skipped) })}
      </p>
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-5" aria-hidden="true">
        {tiles.map((t) => (
          <Kpi key={t.id} legend={t.legend} value={<AnimatedNumber value={t.value} format={fmt} />} className={cn(t.id === 'failed' && t.value > 0 && '[&_.kpi]:text-crit-text')} />
        ))}
      </div>
      <div aria-hidden="true">
        <div className="relative h-2.5 overflow-hidden rounded-pill bg-surface-3">
          <div className="absolute inset-0 origin-left bg-ink-3" style={{ ...motion, transform: `scaleX(${layers.skipped})` }} data-funnel-layer="skipped" />
          <div className="absolute inset-0 origin-left bg-crit" style={{ ...motion, transform: `scaleX(${layers.failed})` }} data-funnel-layer="failed" />
          <div className="absolute inset-0 origin-left bg-ink" style={{ ...motion, transform: `scaleX(${layers.docked})` }} data-funnel-layer="docked" />
        </div>
        <p className="readout mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block size-2 rounded-1 bg-ink" />
            {copy('results.live.funnel_docked')} {formatCount(counts.docked)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block size-2 rounded-1 bg-crit" />
            {copy('results.live.funnel_failed')} {formatCount(counts.failed)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block size-2 rounded-1 bg-ink-3" />
            {copy('results.live.funnel_skipped')} {formatCount(counts.skipped)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block size-2 rounded-1 bg-surface-3 ring-1 ring-line-2" />
            {copy('results.live.funnel_waiting')} {formatCount(waiting)}
          </span>
        </p>
      </div>
    </div>
  );
}
