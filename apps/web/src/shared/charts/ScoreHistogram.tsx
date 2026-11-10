// ScoreHistogram (UX_SPEC 6.3, AC-RESULTS-06): token-styled SVG score distribution with optional control marker,
// pattern fills when requested in Appearance, range filter inputs, and accessible table twin via ChartFrame.
import { useId, useState } from 'react';
import { formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { useUiStore } from '../shell';
import { Button, TextField, parseNumberText } from '../ui';
import { ChartFrame } from './ChartFrame';

export interface ScoreHistogramProps {
  bins: number[];
  counts: number[];
  unit?: string;
  direction?: 'lower_better' | 'higher_better';
  engineTone?: 'ad' | 'gn' | 'vg' | 'b2' | 'db';
  controlScore?: number | null;
  onApplyRange?: (min: number | null, max: number | null) => void;
}

const FILL_VAR: Record<NonNullable<ScoreHistogramProps['engineTone']>, string> = {
  ad: 'var(--eng-ad)',
  gn: 'var(--eng-gn)',
  vg: 'var(--eng-vg)',
  b2: 'var(--eng-b2)',
  db: 'var(--eng-db)',
};

export function ScoreHistogram({
  bins,
  counts,
  unit = 'kcal/mol',
  direction = 'lower_better',
  engineTone = 'ad',
  controlScore = null,
  onApplyRange,
}: ScoreHistogramProps) {
  const patternId = useId();
  const usePatterns = useUiStore((s) => s.appearance.patterns);
  const [minText, setMinText] = useState('');
  const [maxText, setMaxText] = useState('');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const barCount = Math.min(bins.length, counts.length);
  const entries = Array.from({ length: barCount }, (_, idx) => ({
    start: bins[idx] ?? 0,
    count: counts[idx] ?? 0,
  }));
  const totalScored = entries.reduce((acc, item) => acc + item.count, 0);

  if (barCount === 0 || totalScored === 0) {
    return (
      <section className="rounded-3 border border-line-2 bg-surface-1 p-4 text-xs text-ink-3" data-score-histogram="empty">
        <h2 className="text-sm font-[600] text-ink">{copy('results.chart.histogram_title')}</h2>
        <p className="mt-1">{copy('results.chart.histogram_empty')}</p>
      </section>
    );
  }

  const firstBin = entries[0]?.start ?? 0;
  const lastBin = entries[entries.length - 1]?.start ?? firstBin;
  const step = entries.length > 1 ? Math.abs((entries[1]?.start ?? firstBin) - firstBin) || 1 : 1;
  const domainMin = Math.min(firstBin, lastBin);
  const domainMax = Math.max(firstBin, lastBin) + step;
  const peak = Math.max(1, ...entries.map((e) => e.count));

  const summary = copy('results.chart.histogram_summary', {
    total: formatCount(totalScored),
    bins: formatCount(barCount),
    min: formatDecimal(domainMin, 1),
    max: formatDecimal(domainMax, 1),
    unit,
  });

  const width = 420;
  const height = 112;
  const padX = 16;
  const padTop = 10;
  const padBottom = 22;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / barCount;
  const barW = Math.max(4, slotW - 4);
  const fill = FILL_VAR[engineTone];

  const controlX =
    typeof controlScore === 'number' && domainMax > domainMin
      ? padX + Math.max(0, Math.min(1, (controlScore - domainMin) / (domainMax - domainMin))) * plotW
      : null;

  const table = (
    <div className="panel-scroll">
      <table className="w-full border-collapse text-xs">
        <caption className="sr-only">{copy('results.chart.histogram_title')}</caption>
        <thead>
          <tr className="border-b border-line-2 text-left font-[500] uppercase tracking-[0.02em] text-ink-3">
            <th scope="col" className="py-1.5 pr-3">{copy('results.chart.col_bin')}</th>
            <th scope="col" className="py-1.5 text-right">{copy('results.chart.col_count')}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.start} className="border-b border-line last:border-0">
              <th scope="row" className="num py-1.5 pr-3 text-left font-[500] text-ink">
                {formatDecimal(entry.start, 1)} {unit}
              </th>
              <td className="num py-1.5 text-right text-ink-2">{formatCount(entry.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const controls = onApplyRange ? (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const lo = minText.trim() ? parseNumberText(minText) : null;
        const hi = maxText.trim() ? parseNumberText(maxText) : null;
        onApplyRange(Number.isFinite(lo) ? lo : null, Number.isFinite(hi) ? hi : null);
      }}
    >
      <div className="w-28">
        <TextField
          label={copy('results.chart.range_min')}
          value={minText}
          onChange={(e) => setMinText(e.target.value)}
          inputMode="decimal"
        />
      </div>
      <div className="w-28">
        <TextField
          label={copy('results.chart.range_max')}
          value={maxText}
          onChange={(e) => setMaxText(e.target.value)}
          inputMode="decimal"
        />
      </div>
      <Button type="submit" size="sm">
        {copy('results.chart.apply_range')}
      </Button>
    </form>
  ) : undefined;

  const hoveredEntry = hoveredIdx !== null ? entries[hoveredIdx] : undefined;

  return (
    <ChartFrame title={copy('results.chart.histogram_title')} summary={summary} table={table} controls={controls}>
      <div className="space-y-1">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-24 w-full select-none"
          role="img"
          aria-label={summary}
          data-score-histogram="chart"
        >
          {usePatterns ? (
            <defs>
              <pattern id={patternId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" fill={fill} fillOpacity="0.35" />
                <line x1="0" y1="0" x2="0" y2="6" stroke={fill} strokeWidth="3" />
              </pattern>
            </defs>
          ) : null}
          <line x1={padX} y1={padTop + plotH} x2={padX + plotW} y2={padTop + plotH} stroke="var(--line-2)" strokeWidth="1" />
          {entries.map((entry, idx) => {
            const h = Math.max(entry.count > 0 ? 2 : 0, (entry.count / peak) * plotH);
            const x = padX + idx * slotW + 2;
            const y = padTop + plotH - h;
            return (
              <g key={entry.start}>
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx="2"
                  fill={usePatterns ? `url(#${patternId})` : fill}
                  opacity={hoveredIdx === null || hoveredIdx === idx ? 1 : 0.65}
                  className={onApplyRange ? 'cursor-pointer' : undefined}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  onClick={() => {
                    if (!onApplyRange) return;
                    const loStr = formatDecimal(entry.start, 1).replace(/−/g, '-');
                    const hiStr = formatDecimal(entry.start + step, 1).replace(/−/g, '-');
                    setMinText(loStr);
                    setMaxText(hiStr);
                    onApplyRange(Number(loStr), Number(hiStr));
                  }}
                />
                {idx === 0 || idx === barCount - 1 || idx === Math.floor(barCount / 2) ? (
                  <text
                    x={x + barW / 2}
                    y={height - 6}
                    textAnchor="middle"
                    fontSize="10"
                    fill="var(--ink-3)"
                  >
                    {formatDecimal(entry.start, 1)}
                  </text>
                ) : null}
              </g>
            );
          })}
          {controlX !== null && typeof controlScore === 'number' ? (
            <g data-control-line="">
              <line
                x1={controlX}
                y1={padTop}
                x2={controlX}
                y2={padTop + plotH}
                stroke="var(--ok-text)"
                strokeWidth="1.5"
                strokeDasharray="3 2"
              />
              <text x={Math.min(width - padX, Math.max(padX, controlX))} y={padTop + 9} textAnchor="middle" fontSize="9" fill="var(--ok-text)">
                {copy('results.chart.control_marker', { score: formatDecimal(controlScore, 1) })}
              </text>
            </g>
          ) : null}
        </svg>
        <div className="flex items-center justify-between px-1 text-xs text-ink-3">
          <span>{direction === 'higher_better' ? `← ${copy('results.chart.axis_higher')} →` : `← ${copy('results.chart.axis_energy')} →`}</span>
          {hoveredEntry ? (
            <span className="num font-[500] text-ink">
              {formatDecimal(hoveredEntry.start, 1)}..{formatDecimal(hoveredEntry.start + step, 1)} {unit} · {formatCount(hoveredEntry.count)}
            </span>
          ) : unit ? (
            <span className="unit">{unit}</span>
          ) : null}
        </div>
      </div>
    </ChartFrame>
  );
}
