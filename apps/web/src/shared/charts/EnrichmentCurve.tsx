// EnrichmentCurve: publication-grade ROC / active-recovery curve with diagonal random baseline,
// hover crosshair readout, and accessible ChartFrame table twin.
// @copy-domains: results
import { useState } from 'react';
import { formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { Figure, type FigureProps } from '../ui';
import { ChartFrame } from './ChartFrame';

type FigureLike = FigureProps['figure'];

export interface EnrichmentCurvePoint {
  x: number;
  y: number;
}

export interface EnrichmentData {
  n_actives: number;
  n_total: number;
  roc_auc?: FigureLike;
  bedroc_20?: FigureLike;
  ef_1pct?: FigureLike;
  ef_5pct?: FigureLike;
  ef_10pct?: FigureLike;
  curve?: EnrichmentCurvePoint[];
}

export interface EnrichmentCurveProps {
  enrichment: EnrichmentData;
}

export function EnrichmentCurve({ enrichment }: EnrichmentCurveProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const curve = enrichment.curve ?? [];
  if (curve.length < 2 || enrichment.n_actives <= 0 || enrichment.n_total <= 0) {
    return null;
  }

  const aucVal = typeof enrichment.roc_auc?.value === 'number' ? formatDecimal(enrichment.roc_auc.value, 3) : '—';
  const bedrocVal = typeof enrichment.bedroc_20?.value === 'number' ? formatDecimal(enrichment.bedroc_20.value, 3) : '—';
  const ef1Val = typeof enrichment.ef_1pct?.value === 'number' ? formatDecimal(enrichment.ef_1pct.value, 2) : '—';

  const summary = copy('results.chart.enrichment_summary', {
    actives: formatCount(enrichment.n_actives),
    total: formatCount(enrichment.n_total),
    auc: aucVal,
    bedroc: bedrocVal,
    ef1: ef1Val,
  });

  const width = 420;
  const height = 148;
  const padX = 28;
  const padTop = 12;
  const padBottom = 24;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const toX = (x: number) => padX + Math.max(0, Math.min(1, x)) * plotW;
  const toY = (y: number) => padTop + (1 - Math.max(0, Math.min(1, y))) * plotH;

  const polylinePoints = curve.map((pt) => `${toX(pt.x)},${toY(pt.y)}`).join(' ');
  const areaPoints = `${toX(0)},${toY(0)} ${polylinePoints} ${toX(1)},${toY(0)}`;
  const activePoint = hoverIdx !== null ? curve[hoverIdx] : null;

  const table = (
    <div className="panel-scroll">
      <table className="w-full border-collapse text-xs">
        <caption className="sr-only">{copy('results.chart.enrichment_title')}</caption>
        <thead>
          <tr className="border-b border-line-2 text-left font-[500] uppercase tracking-[0.02em] text-ink-3">
            <th scope="col" className="py-1.5 pr-3">{copy('results.chart.col_screened_pct')}</th>
            <th scope="col" className="py-1.5 text-right">{copy('results.chart.col_recall_pct')}</th>
          </tr>
        </thead>
        <tbody>
          {curve.map((pt, idx) => (
            <tr key={`${idx}-${pt.x}`} className="border-b border-line last:border-0">
              <th scope="row" className="num py-1.5 pr-3 text-left font-[500] text-ink">
                {formatDecimal(pt.x * 100, 1)}%
              </th>
              <td className="num py-1.5 text-right text-ink-2">{formatDecimal(pt.y * 100, 1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const controls = (
    <div className="grid gap-3 sm:grid-cols-4">
      {enrichment.roc_auc ? (
        <div className="rounded-2 border border-line bg-surface-2 px-3 py-2 text-xs">
          <p className="text-ink-3">ROC-AUC</p>
          <div className="mt-0.5 text-sm font-[600]">
            <Figure figure={enrichment.roc_auc} basis={enrichment.roc_auc.basis ?? 'enrichment:roc_auc'} kind="decimal" decimals={3} />
          </div>
        </div>
      ) : null}
      {enrichment.bedroc_20 ? (
        <div className="rounded-2 border border-line bg-surface-2 px-3 py-2 text-xs">
          <p className="text-ink-3">BEDROC (α=20)</p>
          <div className="mt-0.5 text-sm font-[600]">
            <Figure figure={enrichment.bedroc_20} basis={enrichment.bedroc_20.basis ?? 'enrichment:bedroc_20'} kind="decimal" decimals={3} />
          </div>
        </div>
      ) : null}
      {enrichment.ef_1pct ? (
        <div className="rounded-2 border border-line bg-surface-2 px-3 py-2 text-xs">
          <p className="text-ink-3">EF 1%</p>
          <div className="mt-0.5 text-sm font-[600]">
            <Figure figure={enrichment.ef_1pct} basis={enrichment.ef_1pct.basis ?? 'enrichment:ef_1pct'} kind="decimal" decimals={2} />
          </div>
        </div>
      ) : null}
      {enrichment.ef_5pct ? (
        <div className="rounded-2 border border-line bg-surface-2 px-3 py-2 text-xs">
          <p className="text-ink-3">EF 5%</p>
          <div className="mt-0.5 text-sm font-[600]">
            <Figure figure={enrichment.ef_5pct} basis={enrichment.ef_5pct.basis ?? 'enrichment:ef_5pct'} kind="decimal" decimals={2} />
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <ChartFrame title={copy('results.chart.enrichment_title')} summary={summary} table={table} controls={controls}>
      <div className="space-y-2" data-enrichment-curve="">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-36 w-full select-none overflow-visible"
          role="img"
          aria-label={summary}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <line x1={padX} y1={padTop + plotH} x2={padX + plotW} y2={padTop + plotH} stroke="var(--line-2)" strokeWidth={1} />
          <line x1={padX} y1={padTop} x2={padX} y2={padTop + plotH} stroke="var(--line-2)" strokeWidth={1} />
          <line
            x1={toX(0)}
            y1={toY(0)}
            x2={toX(1)}
            y2={toY(1)}
            stroke="var(--ink-3)"
            strokeWidth={1}
            strokeDasharray="3 3"
          />
          <polygon points={areaPoints} fill="var(--eng-gn)" fillOpacity={0.14} />
          <polyline fill="none" stroke="var(--eng-gn)" strokeWidth={2} points={polylinePoints} />
          {curve.map((pt, idx) => (
            <circle
              key={`${idx}-${pt.x}`}
              cx={toX(pt.x)}
              cy={toY(pt.y)}
              r={hoverIdx === idx ? 4 : 2.5}
              fill="var(--eng-gn)"
              className="cursor-pointer"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          ))}
          <text x={padX} y={height - 6} fill="var(--ink-3)" fontSize={10}>
            0%
          </text>
          <text x={width - padX} y={height - 6} textAnchor="end" fill="var(--ink-3)" fontSize={10}>
            100%
          </text>
        </svg>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
          <span>{copy('results.chart.col_screened_pct')}</span>
          <span>{copy('results.chart.random_baseline')}</span>
        </div>
        {activePoint ? (
          <p className="num text-xs text-ink-2">
            {copy('results.chart.col_screened_pct')}: {formatDecimal(activePoint.x * 100, 1)}% · {copy('results.chart.col_recall_pct')}:{' '}
            {formatDecimal(activePoint.y * 100, 1)}%
          </p>
        ) : null}
      </div>
    </ChartFrame>
  );
}
