// BarList: a short ranked list as horizontal bars (the hot spots of a binding site, the size of each cluster). Each row is a name, a bar that starts at zero and
// the number printed at its end; the bar is a picture of the number, never the only carrier of it. Like every chart it has a sentence and a table of the same rows.
import { type ReactNode, useId } from 'react';
import { formatDecimal } from '../lib';
import { copy } from '../messages';
import { ChartFrame, useElementSize } from '../charts';

export interface BarRow {
  id: string;
  label: string;
  value: number;
  /** What is printed at the end of the bar (`62%`, `55 snapshots`); the value as a plain number when absent. */
  display?: string;
  /** A second line of text for the table only. */
  note?: string;
}

export interface BarListProps {
  title: string;
  summary: string;
  rows: BarRow[];
  /** The value at which a bar is full; the largest row when absent. */
  full?: number;
  labelName: string;
  valueName: string;
  meta?: ReactNode;
  exportName?: string;
  /** The row the page is pointing at. */
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  empty?: string;
}

const ROW = 26;
const LABEL_W = 78;
const VALUE_W = 74;

export function BarList({ title, summary, rows, full, labelName, valueName, meta, exportName, selectedId = null, onSelect, empty }: BarListProps) {
  const uid = useId();
  const [stageRef, size] = useElementSize<HTMLDivElement>({ width: 520, height: 120 });
  const width = Math.max(300, size.width);
  const top = full ?? Math.max(...rows.map((r) => r.value), 0);
  const barW = Math.max(40, width - LABEL_W - VALUE_W - 8);
  const height = Math.max(ROW, rows.length * ROW) + 4;
  const table = (
    <table className="w-full border-collapse text-xs">
      <caption className="sr-only">{title}</caption>
      <thead>
        <tr className="legend border-b border-line-2 text-left">
          <th scope="col" className="py-1.5 pr-3">
            {labelName}
          </th>
          <th scope="col" className="py-1.5 text-right">
            {valueName}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-b border-line last:border-0">
            <th scope="row" className="num py-1.5 pr-3 text-left font-[500] text-ink">
              {r.label}
              {r.note ? <span className="ml-2 font-[400] text-ink-3">{r.note}</span> : null}
            </th>
            <td className="num py-1.5 text-right text-ink-2">{r.display ?? formatDecimal(r.value, 2)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <ChartFrame title={title} summary={summary} table={table} meta={meta} exportName={exportName}>
      <div ref={stageRef} className="w-full" data-bar-list="">
        {rows.length === 0 ? (
          <p className="text-sm text-ink-2">{empty ?? copy('results.chart.bars_empty')}</p>
        ) : (
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block max-w-full" role="list" aria-label={title}>
            {rows.map((r, i) => {
              const y = 2 + i * ROW;
              const fill = top > 0 ? Math.min(1, Math.max(0, r.value / top)) : 0;
              const picked = r.id === selectedId;
              return (
                <g
                  key={r.id}
                  role="listitem"
                  aria-label={`${r.label}: ${r.display ?? formatDecimal(r.value, 2)}`}
                  data-bar={r.id}
                  className={onSelect ? 'cursor-pointer' : undefined}
                  onClick={onSelect ? () => onSelect(r.id) : undefined}
                >
                  <text x={LABEL_W - 8} y={y + ROW / 2} dy="0.32em" textAnchor="end" className={picked ? 'fill-ink font-mono text-xs' : 'fill-ink-2 font-mono text-xs'}>
                    {r.label}
                  </text>
                  <rect x={LABEL_W} y={y + 5} width={barW} height={ROW - 12} rx="3" fill="var(--bg-3)" className="chart-fill" />
                  <rect x={LABEL_W} y={y + 5} width={Math.max(fill > 0 ? 2 : 0, fill * barW)} height={ROW - 12} rx="3" fill={picked ? 'var(--ink-1)' : 'var(--ink-2)'} className="chart-fill" />
                  <text x={LABEL_W + barW + 8} y={y + ROW / 2} dy="0.32em" className="fill-ink font-mono text-xs">
                    {r.display ?? formatDecimal(r.value, 2)}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
        <span id={uid} className="sr-only">
          {summary}
        </span>
      </div>
    </ChartFrame>
  );
}
