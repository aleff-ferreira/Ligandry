// RankComparisonChart: SVG rank-concordance scatter plot (Rank A vs Rank B with y = x diagonal)
// and accessible ChartFrame table twin for COMPARE.
// @copy-domains: results
import { useState } from 'react';
import { formatCount } from '../lib';
import { copy } from '../messages';
import { ChartFrame } from './ChartFrame';

export interface RankComparisonPoint {
  ligand: string;
  rankA: number;
  rankB: number;
}

export interface RankComparisonChartProps {
  nameA: string;
  nameB: string;
  points: RankComparisonPoint[];
}

export function RankComparisonChart({ nameA, nameB, points }: RankComparisonChartProps) {
  const [hovered, setHovered] = useState<RankComparisonPoint | null>(null);
  if (points.length === 0) return null;

  const maxRank = Math.max(1, ...points.flatMap((p) => [p.rankA, p.rankB]));
  const span = Math.max(1, maxRank - 1);

  const width = 420;
  const height = 148;
  const padX = 28;
  const padTop = 12;
  const padBottom = 24;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const toX = (r: number) => padX + ((r - 1) / span) * plotW;
  const toY = (r: number) => padTop + (1 - (r - 1) / span) * plotH;

  const summary = copy('results.compare.chart_summary', {
    n: formatCount(points.length),
    a: nameA,
    b: nameB,
  });

  const table = (
    <div className="panel-scroll">
      <table className="w-full border-collapse text-xs">
        <caption className="sr-only">{copy('results.compare.chart_title')}</caption>
        <thead>
          <tr className="border-b border-line-2 text-left font-[500] uppercase tracking-[0.02em] text-ink-3">
            <th scope="col" className="py-1.5 pr-3">{copy('ui.compare_page.col.ligand')}</th>
            <th scope="col" className="py-1.5 pr-3 text-right">{nameA}</th>
            <th scope="col" className="py-1.5 pr-3 text-right">{nameB}</th>
            <th scope="col" className="py-1.5 text-right">{copy('results.compare.col_delta_rank')}</th>
          </tr>
        </thead>
        <tbody>
          {points.slice(0, 50).map((pt) => {
            const delta = pt.rankB - pt.rankA;
            return (
              <tr key={pt.ligand} className="border-b border-line last:border-0">
                <th scope="row" className="py-1.5 pr-3 text-left font-[500] text-ink">
                  {pt.ligand}
                </th>
                <td className="num py-1.5 pr-3 text-right text-ink-2">{formatCount(pt.rankA)}</td>
                <td className="num py-1.5 pr-3 text-right text-ink-2">{formatCount(pt.rankB)}</td>
                <td className="num py-1.5 text-right text-ink-2">
                  {delta > 0 ? `+${formatCount(delta)}` : formatCount(delta)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <ChartFrame title={copy('results.compare.chart_title')} summary={summary} table={table}>
      <div className="space-y-2" data-rank-comparison-chart="">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-36 w-full select-none overflow-visible"
          role="img"
          aria-label={summary}
          onMouseLeave={() => setHovered(null)}
        >
          <line x1={padX} y1={padTop + plotH} x2={padX + plotW} y2={padTop + plotH} stroke="var(--line-2)" strokeWidth={1} />
          <line x1={padX} y1={padTop} x2={padX} y2={padTop + plotH} stroke="var(--line-2)" strokeWidth={1} />
          <line
            x1={padX}
            y1={padTop + plotH}
            x2={padX + plotW}
            y2={padTop}
            stroke="var(--ink-3)"
            strokeWidth={1}
            strokeDasharray="3 3"
          />
          {points.map((pt) => {
            const isHover = hovered?.ligand === pt.ligand;
            return (
              <circle
                key={pt.ligand}
                cx={toX(pt.rankA)}
                cy={toY(pt.rankB)}
                r={isHover ? 4.5 : 3}
                fill="var(--eng-ad)"
                stroke="var(--surface-1)"
                strokeWidth={1}
                className="cursor-pointer"
                onMouseEnter={() => setHovered(pt)}
              />
            );
          })}
          <text x={padX} y={height - 6} fill="var(--ink-3)" fontSize={10}>
            #1
          </text>
          <text x={padX + plotW} y={height - 6} textAnchor="end" fill="var(--ink-3)" fontSize={10}>
            #{formatCount(maxRank)}
          </text>
        </svg>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
          <span>
            {nameA} (#1 → #{formatCount(maxRank)})
          </span>
          <span>
            {nameB} (y = x)
          </span>
        </div>
        {hovered ? (
          <p className="num text-xs text-ink-2">
            <span className="font-[600] text-ink">{hovered.ligand}</span> · {nameA}: #{formatCount(hovered.rankA)} · {nameB}: #{formatCount(hovered.rankB)}
          </p>
        ) : null}
      </div>
    </ChartFrame>
  );
}
