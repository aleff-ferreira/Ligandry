// RankComparisonChart: the rank-concordance plot of COMPARE (rank in A against rank in B, with the line y = x), and its table twin. It is the
// same plot as the one that compares two engines (`Scatter`): rank axes with whole-number ticks, a tooltip with every number, a pick that stays,
// and the arrow keys to walk from dot to dot. The dots are the molecules of two runs, not an engine, so they are drawn in neutral ink.
// @copy-domains: results
import { useMemo, useState } from 'react';
import { formatCount } from '../lib';
import { copy } from '../messages';
import { ChartFrame } from './ChartFrame';
import { Scatter, type ScatterPoint } from './Scatter';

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
  const [picked, setPicked] = useState<string | null>(null);
  const dots = useMemo<ScatterPoint[]>(() => points.map((p) => ({ id: p.ligand, label: p.ligand, x: p.rankA, y: p.rankB })), [points]);
  if (points.length === 0) return null;

  const maxRank = Math.max(1, ...points.flatMap((p) => [p.rankA, p.rankB]));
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
              <tr key={pt.ligand} className="border-b border-line last:border-0" data-selected={pt.ligand === picked ? 'true' : undefined}>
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
      <div data-rank-comparison-chart="" data-max-rank={maxRank}>
        <Scatter
          points={dots}
          x={{ label: nameA, unit: copy('results.chart.pair_rank_unit'), integer: true }}
          y={{ label: nameB, unit: copy('results.chart.pair_rank_unit'), integer: true }}
          neutral
          identity
          selectedId={picked}
          onSelect={setPicked}
          ariaLabel={summary}
        />
      </div>
    </ChartFrame>
  );
}
