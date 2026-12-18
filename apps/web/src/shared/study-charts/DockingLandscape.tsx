// DockingLandscape: every snapshot of every replica of a docking, as a dot at how far its peptide is from the top model (across) and what the simulation scored it
// (up; lower is a tighter fit). The snapshots with the lowest energies are drawn darker, so a funnel (the lowest ones gathered near the top model) is seen as a
// funnel. The models of the study are numbered markers on the same axes; the shaded band is within 3 angstroms of the top model. The energy is CABS-flex's own
// unit, not kcal/mol, and the chart says so. Like every chart it has a sentence, its numbers as a table, and a SVG that can be saved.
// @copy-sections: results.cabs
import { type KeyboardEvent, type PointerEvent, type ReactNode, useId, useMemo, useState } from 'react';
import type { DockingLandscape as Landscape } from '../api';
import { formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { ChartFrame, linearScale, niceCeil, niceTicks, stepDecimals, useElementSize } from '../charts';
import { landscapeFunnel, lowestEnergy, nearestPoint, rmsdExtent, spreadMarkers } from './dockingModel';

export interface DockingLandscapeProps {
  landscape: Landscape;
  /** The model the page is pointing at. */
  selectedModel?: number | null;
  onSelect?: (n: number) => void;
  /** Under the plot: what the page does with the selected model (a button). */
  controls?: ReactNode;
  exportName?: string;
}

const PAD = { l: 62, r: 16, t: 20, b: 52 };
const MARKER = 9;

const decimalsOf = (ticks: number[]): number => (ticks.length > 1 && ticks.some((v) => !Number.isInteger(v)) ? stepDecimals(Math.round(((ticks[1] as number) - (ticks[0] as number)) * 1000) / 1000) : 0);

export function DockingLandscape({ landscape, selectedModel = null, onSelect, controls, exportName }: DockingLandscapeProps) {
  const uid = useId().replace(/:/g, '');
  const [stageRef, size] = useElementSize<HTMLDivElement>({ width: 680, height: 360 });
  const [hover, setHover] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const width = Math.max(320, size.width);
  const height = width < 480 ? 300 : Math.round(Math.min(420, Math.max(300, width * 0.5)));
  const plotW = width - PAD.l - PAD.r;
  const plotH = height - PAD.t - PAD.b;
  const [e0, e1] = landscape.energy_range;
  const xMax = niceCeil(rmsdExtent(landscape) * 1.04) || 1;
  const eLo = Math.min(e0, e1, ...landscape.models.map((m) => m.energy));
  const eHi = Math.max(e0, e1, ...landscape.models.map((m) => m.energy));
  const pad = (eHi - eLo || 1) * 0.06;
  const sx = useMemo(() => linearScale([0, xMax], [PAD.l, PAD.l + plotW]), [xMax, plotW]);
  const sy = useMemo(() => linearScale([eLo - pad, eHi + pad], [PAD.t + plotH, PAD.t]), [eLo, eHi, pad, plotH]);
  const xTicks = niceTicks(0, xMax, Math.max(3, Math.floor(plotW / 90)));
  const yTicks = niceTicks(eLo, eHi, 5);
  const darkest = useMemo(() => new Set(lowestEnergy(landscape.points, landscape.funnel.lowest)), [landscape.points, landscape.funnel.lowest]);
  const screen = useMemo(() => landscape.points.map((p) => [sx(p[0]), sy(p[1])] as const), [landscape.points, sx, sy]);
  const markers = useMemo(() => spreadMarkers(landscape.models.map((m) => ({ n: m.n, x: sx(m.peptide_rmsd_A), y: sy(m.energy) })), MARKER * 2 + 2), [landscape.models, sx, sy]);
  const counts = landscapeFunnel(landscape.funnel);
  const bandWidth = Math.max(0, sx(Math.min(3, xMax)) - sx(0));
  const order = landscape.models.map((m) => m.n);
  const here = hover !== null ? landscape.points[hover] : undefined;
  const marked = cursor !== null ? landscape.models.find((m) => m.n === cursor) : undefined;

  // The energy is CABS-flex's own unit, and the summary says so every time the chart is drawn: it is not kcal/mol and must not be read as if it were.
  const summary = `${copy('results.cabs.landscape.summary', {
    within3: formatCount(counts.within3),
    lowest: formatCount(counts.lowest),
    within5: formatCount(counts.within5),
    best: formatDecimal(landscape.best.energy, 1),
    rmsd: formatDecimal(landscape.best.peptide_rmsd_A, 1),
  })} ${copy('results.cabs.landscape.unit_note', { unit: landscape.unit })}`;
  const readout = here
    ? copy('results.cabs.landscape.at', { replica: here[2], rmsd: formatDecimal(here[0], 2), energy: formatDecimal(here[1], 2) })
    : marked
      ? copy('results.cabs.landscape.at_model', { n: marked.n, rmsd: formatDecimal(marked.peptide_rmsd_A, 2), energy: formatDecimal(marked.energy, 2) })
      : copy('results.cabs.landscape.hint');

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scale = width / (rect.width || width);
    setHover(nearestPoint(screen, (e.clientX - rect.left) * scale, (e.clientY - rect.top) * scale, 10));
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    if (order.length === 0) return;
    const at = cursor === null ? -1 : order.indexOf(cursor);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') setCursor(order[Math.min(order.length - 1, at + 1)] ?? null);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') setCursor(order[Math.max(0, at - 1)] ?? null);
    else if (e.key === 'Home') setCursor(order[0] ?? null);
    else if (e.key === 'End') setCursor(order[order.length - 1] ?? null);
    else if ((e.key === 'Enter' || e.key === ' ') && cursor !== null) onSelect?.(cursor);
    else if (e.key === 'Escape') setCursor(null);
    else return;
    e.preventDefault();
  };

  const lowestRows = lowestEnergy(landscape.points, landscape.funnel.lowest).map((i) => landscape.points[i] as readonly number[]);
  const table = (
    <div className="space-y-5" data-landscape-table="">
      <table className="w-full border-collapse text-xs">
        <caption className="legend py-1.5 text-left">{copy('results.cabs.landscape.table_funnel')}</caption>
        <thead>
          <tr className="legend border-b border-line-2 text-left">
            <th scope="col" className="py-1.5 pr-3">
              {copy('results.cabs.landscape.col_measure')}
            </th>
            <th scope="col" className="py-1.5 text-right">
              {copy('results.cabs.landscape.col_value')}
            </th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              [copy('results.cabs.landscape.within3'), copy('results.cabs.landscape.of', { count: formatCount(counts.within3), lowest: formatCount(counts.lowest) })],
              [copy('results.cabs.landscape.within5'), copy('results.cabs.landscape.of', { count: formatCount(counts.within5), lowest: formatCount(counts.lowest) })],
              [copy('results.cabs.landscape.median'), `${formatDecimal(landscape.funnel.median_rmsd_A, 2)} Å`],
              [copy('results.cabs.landscape.best'), `${formatDecimal(landscape.best.energy, 2)} · ${formatDecimal(landscape.best.peptide_rmsd_A, 2)} Å`],
            ] as [string, string][]
          ).map(([name, value]) => (
            <tr key={name} className="border-b border-line last:border-0">
              <th scope="row" className="py-1.5 pr-3 text-left font-[500] text-ink">
                {name}
              </th>
              <td className="num py-1.5 text-right text-ink-2">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="w-full border-collapse text-xs">
        <caption className="legend py-1.5 text-left">{copy('results.cabs.landscape.table_models')}</caption>
        <thead>
          <tr className="legend border-b border-line-2 text-left">
            <th scope="col" className="py-1.5 pr-3">
              {copy('results.cabs.ensemble.col_model')}
            </th>
            <th scope="col" className="py-1.5 pr-3 text-right">
              {copy('results.cabs.landscape.col_rmsd')} (Å)
            </th>
            <th scope="col" className="py-1.5 text-right">
              {copy('results.cabs.landscape.col_energy')}
            </th>
          </tr>
        </thead>
        <tbody>
          {landscape.models.map((m) => (
            <tr key={m.n} className="border-b border-line last:border-0">
              <th scope="row" className="py-1.5 pr-3 text-left font-[500] text-ink">
                {copy('results.cabs.model.long', { n: m.n })}
              </th>
              <td className="num py-1.5 pr-3 text-right text-ink-2">{formatDecimal(m.peptide_rmsd_A, 2)}</td>
              <td className="num py-1.5 text-right text-ink-2">{formatDecimal(m.energy, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="max-h-72 overflow-auto" tabIndex={0} role="region" aria-label={copy('results.cabs.landscape.table_lowest', { count: formatCount(lowestRows.length) })}>
        <table className="w-full border-collapse text-xs">
          <caption className="legend py-1.5 text-left">{copy('results.cabs.landscape.table_lowest', { count: formatCount(lowestRows.length) })}</caption>
          <thead>
            <tr className="legend border-b border-line-2 text-left">
              <th scope="col" className="py-1.5 pr-3">
                {copy('results.cabs.landscape.col_replica')}
              </th>
              <th scope="col" className="py-1.5 pr-3 text-right">
                {copy('results.cabs.landscape.col_rmsd')} (Å)
              </th>
              <th scope="col" className="py-1.5 text-right">
                {copy('results.cabs.landscape.col_energy')}
              </th>
            </tr>
          </thead>
          <tbody>
            {lowestRows.map((p, i) => (
              <tr key={i} className="border-b border-line last:border-0">
                <th scope="row" className="num py-1 pr-3 text-left font-[500] text-ink">
                  {p[2]}
                </th>
                <td className="num py-1 pr-3 text-right text-ink-2">{formatDecimal(p[0] as number, 2)}</td>
                <td className="num py-1 text-right text-ink-2">{formatDecimal(p[1] as number, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  const legend = (
    <>
      <span className="inline-flex items-center gap-1.5">
        <svg width="12" height="12" aria-hidden="true">
          <circle cx="6" cy="6" r="3.2" fill="var(--seq-4)" />
        </svg>
        {copy('results.cabs.landscape.legend_lowest', { lowest: formatCount(landscape.funnel.lowest) })}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="12" height="12" aria-hidden="true">
          <circle cx="6" cy="6" r="2.2" fill="var(--ink-3)" opacity="0.5" />
        </svg>
        {copy('results.cabs.landscape.legend_others')}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" fill="var(--bg-1)" stroke="var(--ink-1)" strokeWidth="1.5" />
        </svg>
        {copy('results.cabs.landscape.legend_model')}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" aria-hidden="true">
          <rect x="1" y="1" width="12" height="12" fill="var(--ink-3)" opacity="0.18" />
        </svg>
        {copy('results.cabs.landscape.legend_band')}
      </span>
    </>
  );

  const labelId = `${uid}-label`;
  return (
    <ChartFrame
      title={copy('results.cabs.landscape.title')}
      summary={summary}
      table={table}
      legend={legend}
      controls={controls}
      meta={copy('results.cabs.landscape.meta', { snapshots: formatCount(landscape.snapshots), replicas: formatCount(landscape.replicas) })}
      exportName={exportName ?? 'cabs-landscape'}
      status={<span aria-live="polite" data-landscape-readout="">{readout}</span>}
    >
      <div ref={stageRef} className="w-full">
        <p id={labelId} className="sr-only">
          {copy('results.cabs.landscape.label', { snapshots: formatCount(landscape.snapshots), models: formatCount(landscape.models.length) })}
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
          onPointerLeave={() => setHover(null)}
          onKeyDown={key}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setCursor(null);
          }}
          data-landscape=""
        >
          <defs>
            <clipPath id={`${uid}-clip`}>
              <rect x={PAD.l} y={PAD.t} width={plotW} height={plotH} />
            </clipPath>
          </defs>
          {yTicks.map((t) => (
            <g key={`y${t}`}>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={sy(t)} y2={sy(t)} stroke="var(--line-1)" />
              <text x={PAD.l - 8} y={sy(t)} dy="0.32em" textAnchor="end" className="fill-ink-3 font-mono text-xs">
                {formatDecimal(t, decimalsOf(yTicks))}
              </text>
            </g>
          ))}
          <rect className="chart-fill" x={PAD.l} y={PAD.t} width={bandWidth} height={plotH} fill="var(--ink-3)" opacity="0.14" data-landscape-band="" />
          {[3, 5].filter((v) => v <= xMax).map((v) => (
            <g key={`ref${v}`}>
              <line x1={sx(v)} x2={sx(v)} y1={PAD.t} y2={PAD.t + plotH} stroke="var(--ink-3)" strokeDasharray="4 4" />
              <text x={sx(v) + 4} y={PAD.t + 11 + (v === 5 && sx(5) - sx(3) < 44 ? 13 : 0)} className="fill-ink-2 font-mono text-xs">
                {v} Å
              </text>
            </g>
          ))}
          {xTicks.map((t) => (
            <g key={`x${t}`}>
              <line x1={sx(t)} x2={sx(t)} y1={PAD.t + plotH} y2={PAD.t + plotH + 4} stroke="var(--ink-3)" />
              <text x={sx(t)} y={PAD.t + plotH + 17} textAnchor="middle" className="fill-ink-3 font-mono text-xs">
                {formatDecimal(t, decimalsOf(xTicks))}
              </text>
            </g>
          ))}
          <text x={PAD.l + plotW / 2} y={height - 10} textAnchor="middle" className="fill-ink-2 font-mono text-xs">
            {copy('results.cabs.landscape.x_axis')}
          </text>
          <text transform={`translate(14 ${PAD.t + plotH / 2}) rotate(-90)`} textAnchor="middle" className="fill-ink-2 font-mono text-xs">
            {copy('results.cabs.landscape.y_axis')}
          </text>
          <g clipPath={`url(#${uid}-clip)`}>
            {screen.map(([x, y], i) => (darkest.has(i) ? null : <circle key={i} cx={x} cy={y} r="2" fill="var(--ink-3)" opacity="0.45" className="chart-fill" />))}
            {screen.map(([x, y], i) => (darkest.has(i) ? <circle key={i} cx={x} cy={y} r="2.8" fill="var(--seq-4)" opacity="0.95" className="chart-fill" data-lowest="" /> : null))}
          </g>
          <path
            className="chart-fill"
            d={`M${sx(landscape.best.peptide_rmsd_A)} ${sy(landscape.best.energy) - 7}l6 7l-6 7l-6 -7z`}
            fill="var(--ink-1)"
            data-landscape-best=""
          />
          {hover !== null && here ? (
            <g pointerEvents="none">
              <circle cx={screen[hover]![0]} cy={screen[hover]![1]} r="5" fill="none" stroke="var(--ink-1)" strokeWidth="1.5" />
            </g>
          ) : null}
          {markers.map((m) => {
            const picked = selectedModel === m.n;
            const walk = cursor === m.n;
            return (
              <g
                key={m.n}
                data-landscape-model={m.n}
                aria-label={copy('results.cabs.model.long', { n: m.n })}
                className={onSelect ? 'cursor-pointer' : undefined}
                onClick={onSelect ? () => onSelect(m.n) : undefined}
              >
                <circle cx={m.x} cy={m.y} r={MARKER + (walk ? 2 : 0)} fill={picked ? 'var(--ink-1)' : 'var(--bg-1)'} stroke="var(--ink-1)" strokeWidth={walk ? 2.4 : 1.5} />
                <text x={m.x} y={m.y} dy="0.34em" textAnchor="middle" className={picked ? 'font-mono text-xs [fill:var(--bg-1)]' : 'fill-ink font-mono text-xs'} style={{ fontWeight: 600 }}>
                  {m.n}
                </text>
              </g>
            );
          })}
          {focused ? <rect x={PAD.l - 2} y={PAD.t - 2} width={plotW + 4} height={plotH + 4} fill="none" stroke="var(--focus)" strokeWidth="2" rx="2" pointerEvents="none" data-landscape-focus="" /> : null}
        </svg>
      </div>
    </ChartFrame>
  );
}
