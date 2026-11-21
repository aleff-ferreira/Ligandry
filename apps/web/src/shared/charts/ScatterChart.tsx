// ScatterChart: a Scatter inside its ChartFrame with the table twin (UX_SPEC 8.10: title, summary, table view). The twin
// lists every point with its numbers and units; the pick is shown there too.
import type { ReactNode } from 'react';
import { formatDecimal } from '../lib';
import { copy } from '../messages';
import { cn } from '../ui';
import { ChartFrame } from './ChartFrame';
import { Scatter, type ScatterProps } from './Scatter';

export interface ScatterChartProps extends Omit<ScatterProps, 'ariaLabel'> {
  title: string;
  summary: string;
  /** The first column of the table twin (`Molecule`). */
  nameColumn: string;
  meta?: ReactNode;
  status?: ReactNode;
  legend?: ReactNode;
  controls?: ReactNode;
  /** Decimals of the two columns of the table twin. */
  decimals?: { x: number; y: number };
}

export function ScatterChart({ title, summary, nameColumn, meta, status, legend, controls, decimals = { x: 1, y: 1 }, ...scatter }: ScatterChartProps) {
  const { points, x, y, selectedId } = scatter;
  const rows = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const table = (
    <div className="panel-scroll max-h-[420px]">
      <table className="w-full border-collapse text-xs">
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr className="legend border-b border-line-2 text-left">
            <th scope="col" className="py-1.5 pr-3">
              {nameColumn}
            </th>
            <th scope="col" className="py-1.5 pr-3 text-right">
              {x.unit ? `${x.label} (${x.unit})` : x.label}
            </th>
            <th scope="col" className="py-1.5 text-right">
              {y.unit ? `${y.label} (${y.unit})` : y.label}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} className={cn('border-b border-line last:border-0', p.id === selectedId && 'row-selected')} data-selected={p.id === selectedId ? 'true' : undefined}>
              <th scope="row" className="py-1.5 pr-3 text-left font-[500] text-ink">
                {p.label ?? p.id}
              </th>
              <td className="num py-1.5 pr-3 text-right text-ink-2">{formatDecimal(p.x, decimals.x)}</td>
              <td className="num py-1.5 text-right text-ink-2">{formatDecimal(p.y, decimals.y)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <ChartFrame title={title} summary={summary} table={table} meta={meta} status={status} legend={legend} controls={controls}>
      <Scatter {...scatter} ariaLabel={`${title}. ${summary} ${copy('results.chart.size_keys')}`} />
    </ChartFrame>
  );
}
