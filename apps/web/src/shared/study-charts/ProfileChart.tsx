// ProfileChart: one value for each position along a chain (a fluctuation, a score per residue). A line over the positions with a labelled axis, a strip of the
// secondary structure under it, bands that point at stretches, a dashed reference line and a cursor that follows the pointer or the arrow keys. Like every chart it has a
// sentence, a table of the same numbers, and a SVG that can be saved. The values are drawn at the scale of their own range, from zero, so a flat line is not made to look wavy.
import { type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useId, useMemo, useState } from 'react';
import { formatDecimal } from '../lib';
import { copy } from '../messages';
import { ChartFrame, linearScale, niceCeil, niceTicks, stepDecimals, useElementSize } from '../charts';
import { type ProfileBand, type ProfilePoint, indexAt, indexTicks, ssRuns } from './profileModel';

export interface ProfileChartProps {
  title: string;
  summary: string;
  /** What the value is (`Fluctuation`) and its unit (`Å`): the axis title and the table's head. */
  valueName: string;
  unit: string;
  points: ProfilePoint[];
  bands?: ProfileBand[];
  /** A dashed horizontal line (`median 0.9 Å`). */
  reference?: { value: number; label: string } | null;
  /** The position the page is pointing at; clicking or pressing Enter on one reports it. */
  selectedIndex?: number | null;
  onSelect?: (index: number | null) => void;
  height?: number;
  meta?: ReactNode;
  exportName?: string;
  /** The most rows the table twin prints before it says how many more there are. The chart itself always draws every position. */
  tableRows?: number;
}

const PAD = { l: 52, r: 14, t: 24, b: 30 };
const STRIP = 10;
const STRIP_GAP = 6;

function linePath(points: readonly ProfilePoint[], x: (i: number) => number, y: (v: number) => number): string {
  let out = '';
  let open = false;
  points.forEach((p, i) => {
    if (p.value === null || !Number.isFinite(p.value)) {
      open = false;
      return;
    }
    out += `${open ? 'L' : 'M'}${Math.round(x(i) * 10) / 10} ${Math.round(y(p.value) * 10) / 10}`;
    open = true;
  });
  return out;
}

export function ProfileChart({ title, summary, valueName, unit, points, bands = [], reference = null, selectedIndex = null, onSelect, height = 260, meta, exportName, tableRows = 400 }: ProfileChartProps) {
  const uid = useId();
  const [stageRef, size] = useElementSize<HTMLDivElement>({ width: 720, height: height });
  const [cursor, setCursor] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const width = Math.max(320, size.width);
  const count = points.length;
  const hasStrip = points.some((p) => p.ss);
  const bottom = PAD.b + (hasStrip ? STRIP + STRIP_GAP : 0);
  const plotW = width - PAD.l - PAD.r;
  const plotH = height - PAD.t - bottom;
  const finite = points.map((p) => p.value).filter((v): v is number => v !== null && Number.isFinite(v));
  const top = niceCeil(Math.max(...finite, reference?.value ?? 0, 0) * 1.06);
  const y = useMemo(() => linearScale([0, top], [PAD.t + plotH, PAD.t]), [top, plotH]);
  const x = useCallback((i: number) => PAD.l + (count <= 1 ? plotW / 2 : (i / (count - 1)) * plotW), [count, plotW]);
  const yTicks = niceTicks(0, top, 4);
  const yDecimals = stepDecimals(yTicks.length > 1 ? (yTicks[1] as number) - (yTicks[0] as number) : 1);
  const xTicks = indexTicks(count, plotW);
  const path = linePath(points, x, y);
  const baseline = PAD.t + plotH;
  const area = path && finite.length > 1 ? `${path}L${x(count - 1)} ${baseline}L${x(0)} ${baseline}Z` : '';
  const runs = hasStrip ? ssRuns(points.map((p) => p.ss)) : [];
  const shown = cursor ?? (focused ? 0 : null);
  const at = shown !== null ? points[shown] : undefined;

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / (rect.width || width)) * width;
    setCursor(indexAt(px, PAD.l, plotW, count));
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    const step = e.shiftKey ? 10 : 1;
    const current = cursor ?? 0;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = Math.min(count - 1, current + step);
    else if (e.key === 'ArrowLeft') next = Math.max(0, current - step);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = count - 1;
    else if ((e.key === 'Enter' || e.key === ' ') && cursor !== null) {
      e.preventDefault();
      onSelect?.(cursor === selectedIndex ? null : cursor);
      return;
    } else if (e.key === 'Escape') {
      setCursor(null);
      return;
    }
    if (next !== null) {
      e.preventDefault();
      setCursor(next);
    }
  };

  const readout = at ? copy('results.chart.profile_at', { label: at.label, name: at.name, value: at.value === null ? copy('results.chart.profile_none') : `${formatDecimal(at.value, 2)} ${unit}` }) : copy('results.chart.profile_hint');
  const clipped = Math.min(count, tableRows);
  const table = (
    <div className="space-y-2">
      <div className="max-h-80 overflow-auto" tabIndex={0} role="region" aria-label={`${title}: ${copy('results.chart.view_table')}`}>
        <table className="w-full border-collapse text-xs">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr className="legend border-b border-line-2 text-left">
              <th scope="col" className="py-1.5 pr-3">
                {copy('results.chart.profile_col_residue')}
              </th>
              <th scope="col" className="py-1.5 pr-3">
                {copy('results.chart.profile_col_name')}
              </th>
              {hasStrip ? (
                <th scope="col" className="py-1.5 pr-3">
                  {copy('results.chart.profile_col_ss')}
                </th>
              ) : null}
              <th scope="col" className="py-1.5 text-right">
                {valueName} ({unit})
              </th>
            </tr>
          </thead>
          <tbody>
            {points.slice(0, clipped).map((p) => (
              <tr key={p.label} className="border-b border-line last:border-0">
                <th scope="row" className="num py-1 pr-3 text-left font-[500] text-ink">
                  {p.label}
                </th>
                <td className="mono py-1 pr-3 text-ink-2">{p.name}</td>
                {hasStrip ? <td className="py-1 pr-3 text-ink-2">{p.ss === 'H' ? copy('results.chart.profile_helix') : p.ss === 'E' ? copy('results.chart.profile_strand') : copy('results.chart.profile_coil')}</td> : null}
                <td className="num py-1 text-right text-ink-2">{p.value === null ? '—' : formatDecimal(p.value, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {count > clipped ? <p className="text-xs text-ink-3">{copy('results.chart.profile_more', { shown: clipped, total: count })}</p> : null}
    </div>
  );

  const labelId = `${uid}-label`;
  return (
    <ChartFrame title={title} summary={summary} table={table} meta={meta} exportName={exportName} status={<span aria-live="polite" data-profile-readout="">{readout}</span>}>
      <div ref={stageRef} className="w-full">
        <p id={labelId} className="sr-only">
          {copy('results.chart.profile_label', { name: valueName, count })}
        </p>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="block max-w-full select-none outline-none"
          role="group"
          aria-labelledby={labelId}
          tabIndex={0}
          onPointerMove={move}
          onPointerLeave={() => setCursor(null)}
          onClick={() => cursor !== null && onSelect?.(cursor === selectedIndex ? null : cursor)}
          onKeyDown={key}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setCursor(null);
          }}
          data-profile=""
        >
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={y(t)} y2={y(t)} stroke="var(--line-1)" strokeWidth="1" />
              <text x={PAD.l - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-ink-3 font-mono text-xs">
                {formatDecimal(t, yDecimals)}
              </text>
            </g>
          ))}
          <text x={PAD.l - 8} y={PAD.t - 12} textAnchor="end" className="fill-ink-3 font-mono text-xs">
            {unit}
          </text>
          {bands.map((b) => (
            <g key={`${b.from}-${b.to}`} data-profile-band={`${b.from}-${b.to}`}>
              <rect className="chart-fill" x={x(b.from) - (count > 1 ? plotW / (count - 1) / 2 : 0)} y={PAD.t} width={Math.max(3, x(b.to) - x(b.from) + (count > 1 ? plotW / (count - 1) : 0))} height={plotH} fill="var(--ink-3)" opacity="0.16" />
              <title>{b.label}</title>
            </g>
          ))}
          {reference ? (
            <g>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={y(reference.value)} y2={y(reference.value)} stroke="var(--ink-3)" strokeWidth="1" strokeDasharray="4 4" />
              <text x={PAD.l + plotW} y={y(reference.value) - 5} textAnchor="end" className="fill-ink-2 font-mono text-xs" stroke="var(--bg-1)" strokeWidth="3" strokeLinejoin="round" paintOrder="stroke">
                {reference.label}
              </text>
            </g>
          ) : null}
          {area ? <path d={area} fill="var(--ink-3)" opacity="0.14" className="chart-fill" /> : null}
          <path d={path} fill="none" stroke="var(--ink-1)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          {xTicks.map((i) => (
            <g key={i}>
              <line x1={x(i)} x2={x(i)} y1={baseline} y2={baseline + 4} stroke="var(--ink-3)" strokeWidth="1" />
              <text x={x(i)} y={baseline + 17} textAnchor="middle" className="fill-ink-3 font-mono text-xs">
                {points[i]?.label}
              </text>
            </g>
          ))}
          {hasStrip
            ? runs.map((r) => {
                const x0 = x(r.from) - (count > 1 ? plotW / (count - 1) / 2 : 0);
                const x1 = x(r.to) + (count > 1 ? plotW / (count - 1) / 2 : 0);
                const yy = baseline + 22;
                if (r.kind === 'C') return <line key={`${r.from}-C`} x1={x0} x2={x1} y1={yy + STRIP / 2} y2={yy + STRIP / 2} stroke="var(--ink-3)" strokeWidth="1.5" />;
                if (r.kind === 'H') return <rect key={`${r.from}-H`} className="chart-fill" x={x0} y={yy} width={Math.max(2, x1 - x0)} height={STRIP} rx="3" fill="var(--ink-2)" data-ss="H" />;
                const tip = Math.min(6, (x1 - x0) / 2);
                return <path key={`${r.from}-E`} className="chart-fill" d={`M${x0} ${yy + 2}H${x1 - tip}V${yy}L${x1} ${yy + STRIP / 2}L${x1 - tip} ${yy + STRIP}V${yy + STRIP - 2}H${x0}Z`} fill="var(--ink-1)" data-ss="E" />;
              })
            : null}
          {selectedIndex !== null && points[selectedIndex] ? <line x1={x(selectedIndex)} x2={x(selectedIndex)} y1={PAD.t} y2={baseline} stroke="var(--ink-1)" strokeWidth="1" strokeDasharray="2 3" data-profile-selected="" /> : null}
          {shown !== null && at ? (
            <g pointerEvents="none" data-profile-cursor={shown}>
              <line x1={x(shown)} x2={x(shown)} y1={PAD.t} y2={baseline} stroke="var(--ink-2)" strokeWidth="1" />
              {at.value !== null ? <circle cx={x(shown)} cy={y(at.value)} r="4" fill="var(--bg-1)" stroke="var(--ink-1)" strokeWidth="1.6" /> : null}
            </g>
          ) : null}
          {focused ? <rect x={PAD.l - 2} y={PAD.t - 2} width={plotW + 4} height={plotH + 4} fill="none" stroke="var(--focus)" strokeWidth="2" rx="2" pointerEvents="none" data-profile-focus="" /> : null}
        </svg>
      </div>
    </ChartFrame>
  );
}
