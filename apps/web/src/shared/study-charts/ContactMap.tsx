// ContactMap: which residues touch which, across an ensemble of models, set against the structure the simulation started from. The lower triangle is the
// ensemble (a cell is as strong as the share of models that hold the contact); the upper triangle marks the contacts of the input structure. A contact the input had
// and the ensemble lost is an outlined cell, one the input did not have and the ensemble found is a cell with a dot: shape, not hue, tells them apart. The words
// say the same: a sentence over the chart, a readout under it, and a table of the pairs, the lost ones first.
import { type KeyboardEvent, type PointerEvent, type ReactNode, useId, useMemo, useState } from 'react';
import { formatCount, formatPercent } from '../lib';
import { copy } from '../messages';
import { SegmentedControl } from '../ui';
import { ChartFrame, niceStep, useElementSize } from '../charts';
import { type ContactCell, type ContactClass, type ContactPair, classify, contactGrid, HELD_FRACTION } from './profileModel';

export interface ContactMapProps {
  title: string;
  summary: string;
  /** The label of each position (`A24`), in the order the pairs index them. */
  labels: string[];
  pairs: ContactPair[];
  /** How many models the frequencies are shares of. */
  models: number;
  meta?: ReactNode;
  exportName?: string;
  /** The most rows the table twin prints. */
  tableRows?: number;
}

type Filter = 'all' | 'native' | 'lost' | 'gained';

const PAD = { l: 48, t: 12, r: 12, b: 34 };
const SIDE_MAX = 120;
const SIZE_MAX = 520;

const KIND_WORD: Record<ContactClass, () => string> = {
  kept: () => copy('results.chart.contact_kept'),
  lost: () => copy('results.chart.contact_lost'),
  gained: () => copy('results.chart.contact_gained'),
};

/** The ink of a cell: the share of models, as the strength of one blue (the tokens' sequential ramp), so it reads the same on both stages. */
const strength = (frequency: number): number => 0.16 + 0.84 * Math.min(1, Math.max(0, frequency));

function visible(kind: ContactClass, native: boolean, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (filter === 'native') return native;
  return kind === filter;
}

export function ContactMap({ title, summary, labels, pairs, models, meta, exportName, tableRows = 200 }: ContactMapProps) {
  const uid = useId();
  const [stageRef, box] = useElementSize<HTMLDivElement>({ width: 520, height: 520 });
  const [filter, setFilter] = useState<Filter>('all');
  const [cursor, setCursor] = useState<{ col: number; row: number } | null>(null);
  const [focused, setFocused] = useState(false);
  const count = labels.length;
  const grid = useMemo(() => contactGrid(pairs, count, SIDE_MAX), [pairs, count]);
  const nativeKeys = useMemo(() => new Set(pairs.filter((p) => p[3]).map((p) => `${Math.floor(p[0] / grid.per)}:${Math.floor(p[1] / grid.per)}`)), [pairs, grid.per]);
  const side = Math.max(240, Math.min(SIZE_MAX, box.width));
  const inner = side - PAD.l - PAD.r;
  const cell = inner / grid.size;
  const total = PAD.t + inner + PAD.b;
  const ticks = useMemo(() => {
    const step = Math.max(1, Math.round(niceStep(Math.max(1, grid.size - 1), Math.max(2, Math.floor(inner / 56)))));
    const out: number[] = [];
    for (let i = 0; i < grid.size; i += step) out.push(i);
    return out;
  }, [grid.size, inner]);
  const labelOf = (index: number): string => labels[Math.min(count - 1, index * grid.per)] ?? '';
  const cells = grid.cells.filter((c) => visible(c.kind, nativeKeys.has(`${c.col}:${c.row}`), filter));
  const lookup = useMemo(() => new Map(grid.cells.map((c) => [c.row * grid.size + c.col, c])), [grid]);

  const at = (e: PointerEvent<SVGSVGElement>): { col: number; row: number } | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scale = side / (rect.width || side);
    const col = Math.floor(((e.clientX - rect.left) * scale - PAD.l) / cell);
    const row = Math.floor(((e.clientY - rect.top) * scale - PAD.t) / cell);
    return col >= 0 && row >= 0 && col < grid.size && row < grid.size ? { col: Math.min(col, row), row: Math.max(col, row) } : null;
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    const now = cursor ?? { col: 0, row: Math.min(1, grid.size - 1) };
    let { col, row } = now;
    if (e.key === 'ArrowRight') col += 1;
    else if (e.key === 'ArrowLeft') col -= 1;
    else if (e.key === 'ArrowDown') row += 1;
    else if (e.key === 'ArrowUp') row -= 1;
    else if (e.key === 'Escape') return setCursor(null);
    else return;
    e.preventDefault();
    col = Math.max(0, Math.min(grid.size - 1, col));
    row = Math.max(0, Math.min(grid.size - 1, row));
    setCursor({ col: Math.min(col, row), row: Math.max(col, row) });
  };

  const here = cursor ? lookup.get(cursor.row * grid.size + cursor.col) : undefined;
  const pairWords = (c: ContactCell): string => `${labelOf(c.col)} ${grid.per > 1 ? '…' : ''} ${labelOf(c.row)}`.replace(/\s+/g, ' ').trim();
  const readout = !cursor
    ? copy('results.chart.contact_hint')
    : here
      ? copy('results.chart.contact_at', {
          a: labelOf(cursor.col),
          b: labelOf(cursor.row),
          share: formatPercent(here.frequency),
          kind: KIND_WORD[here.kind](),
          native: nativeKeys.has(`${here.col}:${here.row}`) ? copy('results.chart.contact_in_input') : copy('results.chart.contact_not_in_input'),
        })
      : copy('results.chart.contact_none', { a: labelOf(cursor.col), b: labelOf(cursor.row) });

  const ranked = useMemo(() => {
    const order: Record<ContactClass, number> = { lost: 0, gained: 1, kept: 2 };
    return [...pairs].sort((a, b) => order[classify(a)] - order[classify(b)] || b[2] - a[2]);
  }, [pairs]);
  const clipped = Math.min(ranked.length, tableRows);
  const table = (
    <div className="space-y-2">
      <div className="max-h-80 overflow-auto" tabIndex={0} role="region" aria-label={`${title}: ${copy('results.chart.view_table')}`}>
        <table className="w-full border-collapse text-xs">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr className="legend border-b border-line-2 text-left">
              <th scope="col" className="py-1.5 pr-3">
                {copy('results.chart.contact_col_a')}
              </th>
              <th scope="col" className="py-1.5 pr-3">
                {copy('results.chart.contact_col_b')}
              </th>
              <th scope="col" className="py-1.5 pr-3 text-right">
                {copy('results.chart.contact_col_share')}
              </th>
              <th scope="col" className="py-1.5 pr-3">
                {copy('results.chart.contact_col_input')}
              </th>
              <th scope="col" className="py-1.5">
                {copy('results.chart.contact_col_kind')}
              </th>
            </tr>
          </thead>
          <tbody>
            {ranked.slice(0, clipped).map((p) => (
              <tr key={`${p[0]}-${p[1]}`} className="border-b border-line last:border-0">
                <th scope="row" className="num py-1 pr-3 text-left font-[500] text-ink">
                  {labels[p[0]]}
                </th>
                <td className="num py-1 pr-3 text-ink">{labels[p[1]]}</td>
                <td className="num py-1 pr-3 text-right text-ink-2">{formatPercent(p[2])}</td>
                <td className="py-1 pr-3 text-ink-2">{p[3] ? copy('results.chart.contact_yes') : copy('results.chart.contact_no')}</td>
                <td className="py-1 text-ink-2">{KIND_WORD[classify(p)]()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ranked.length > clipped ? <p className="text-xs text-ink-3">{copy('results.chart.contact_more', { shown: formatCount(clipped), total: formatCount(ranked.length) })}</p> : null}
    </div>
  );

  const legend = (
    <>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" aria-hidden="true">
          <rect className="chart-fill" width="14" height="14" fill="var(--seq-4)" opacity={strength(1)} />
        </svg>
        {copy('results.chart.contact_legend_kept', { held: formatPercent(HELD_FRACTION) })}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" aria-hidden="true">
          <rect x="1" y="1" width="12" height="12" fill="none" stroke="var(--ink-1)" strokeWidth="1.6" />
        </svg>
        {copy('results.chart.contact_legend_lost')}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" aria-hidden="true">
          <rect className="chart-fill" width="14" height="14" fill="var(--seq-4)" opacity={strength(0.7)} />
          <circle cx="7" cy="7" r="2.2" fill="var(--ink-1)" />
        </svg>
        {copy('results.chart.contact_legend_gained')}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" aria-hidden="true">
          <rect x="4" y="4" width="6" height="6" fill="var(--ink-2)" />
        </svg>
        {copy('results.chart.contact_legend_input')}
      </span>
    </>
  );

  const controls = (
    <SegmentedControl
      label={copy('results.chart.contact_show')}
      value={filter}
      onChange={(v) => setFilter(v as Filter)}
      options={[
        { value: 'all', label: copy('results.chart.contact_show_all') },
        { value: 'native', label: copy('results.chart.contact_show_native') },
        { value: 'lost', label: copy('results.chart.contact_show_lost') },
        { value: 'gained', label: copy('results.chart.contact_show_gained') },
      ]}
    />
  );

  return (
    <ChartFrame title={title} summary={summary} table={table} meta={meta} exportName={exportName} legend={legend} controls={controls} status={<span aria-live="polite" data-contact-readout="">{readout}</span>}>
      <div ref={stageRef} className="mx-auto w-full max-w-[34rem]">
        <p id={`${uid}-label`} className="sr-only">
          {copy('results.chart.contact_label', { count: formatCount(count), models: formatCount(models) })}
        </p>
        <svg
          width={side}
          height={total}
          viewBox={`0 0 ${side} ${total}`}
          className="block max-w-full select-none outline-none"
          role="group"
          aria-labelledby={`${uid}-label`}
          tabIndex={0}
          onPointerMove={(e) => setCursor(at(e))}
          onPointerLeave={() => setCursor(null)}
          onKeyDown={key}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setCursor(null);
          }}
          data-contact-map=""
        >
          <rect x={PAD.l} y={PAD.t} width={inner} height={inner} fill="none" stroke="var(--line-2)" strokeWidth="1" />
          <line x1={PAD.l} y1={PAD.t} x2={PAD.l + inner} y2={PAD.t + inner} stroke="var(--line-2)" strokeWidth="1" />
          {cells.map((c) => {
            const native = nativeKeys.has(`${c.col}:${c.row}`);
            const x = PAD.l + c.col * cell;
            const y = PAD.t + c.row * cell;
            const w = Math.max(1, cell - (cell > 5 ? 0.6 : 0));
            return (
              <g key={`${c.col}-${c.row}`} data-contact={c.kind}>
                <rect className="chart-fill" x={x} y={y} width={w} height={w} fill="var(--seq-4)" opacity={c.kind === 'lost' ? 0.12 : strength(c.frequency)} />
                {c.kind === 'lost' ? <rect x={x + 0.5} y={y + 0.5} width={Math.max(1, w - 1)} height={Math.max(1, w - 1)} fill="none" stroke="var(--ink-1)" strokeWidth="1.4" /> : null}
                {c.kind === 'gained' && cell > 4 ? <circle cx={x + w / 2} cy={y + w / 2} r={Math.max(1, Math.min(2.4, w / 3.2))} fill="var(--ink-1)" /> : null}
                {native ? <rect className="chart-fill" x={PAD.l + c.row * cell + w * 0.25} y={PAD.t + c.col * cell + w * 0.25} width={w * 0.5} height={w * 0.5} fill="var(--ink-2)" /> : null}
              </g>
            );
          })}
          {ticks.map((i) => (
            <g key={i}>
              <text x={PAD.l + (i + 0.5) * cell} y={PAD.t + inner + 16} textAnchor="middle" className="fill-ink-3 font-mono text-xs">
                {labelOf(i)}
              </text>
              <text x={PAD.l - 6} y={PAD.t + (i + 0.5) * cell} dy="0.32em" textAnchor="end" className="fill-ink-3 font-mono text-xs">
                {labelOf(i)}
              </text>
            </g>
          ))}
          {cursor ? <rect x={PAD.l + cursor.col * cell - 1} y={PAD.t + cursor.row * cell - 1} width={cell + 2} height={cell + 2} fill="none" stroke="var(--ink-1)" strokeWidth="1.5" pointerEvents="none" data-contact-cursor={`${cursor.col}-${cursor.row}`} /> : null}
          {focused ? <rect x={PAD.l - 2} y={PAD.t - 2} width={inner + 4} height={inner + 4} fill="none" stroke="var(--focus)" strokeWidth="2" rx="2" pointerEvents="none" data-contact-focus="" /> : null}
          {here && cursor ? <title>{pairWords(here)}</title> : null}
        </svg>
      </div>
    </ChartFrame>
  );
}
