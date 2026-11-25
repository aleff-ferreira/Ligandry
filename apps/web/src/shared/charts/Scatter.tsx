// Scatter (UX_SPEC 6.3, 8.10): one engine's dots against two named axes, with units in the axis titles, an optional
// identity line or reference slope, a crosshair and a tooltip with every number and its unit, a 24 px hover target,
// click or Enter to pick a point (the page follows the pick), arrow keys to walk between points, and a density grid in
// place of the dots above the point limit. Colour is the engine's, never decoration; the shape of the dot repeats it.
import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { additionalUnit, formatDecimal } from '../lib';
import { copy } from '../messages';
import { cn } from '../ui';
import { monoWidth, tooltipPosition } from './layout';
import { engineStyle, markerPath } from './markers';
import { DOT_LIMIT, KEYBOARD_LIMIT, SMALL_DOT_ABOVE, type Heading, type ScatterPoint, densityGrid, extent, lineThroughCentroid, nearestPoint, neighbour, valueDecimals } from './scatterModel';
import { clamp, integerTicks, linearScale, niceTicks, stepDecimals } from './scales';
import { useElementSize } from './useElementSize';

export type { ScatterPoint } from './scatterModel';

export interface AxisSpec {
  label: string;
  unit?: string;
  /** `lower is better`: printed inside the plot, by the axis. */
  hint?: string;
  /** Ranks and counts: ticks are whole numbers. */
  integer?: boolean;
}

export interface ScatterProps {
  points: ScatterPoint[];
  x: AxisSpec;
  y: AxisSpec;
  engine?: string;
  /** Neutral ink dots instead of the engine's colour (an agreement plot compares two engines, so it belongs to neither). */
  neutral?: boolean;
  identity?: boolean;
  /** A line of the given slope through the centroid of the points (a reference, not a fit). */
  reference?: { slope: number; label: string } | null;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  ariaLabel: string;
  /** More tooltip lines under the two coordinates. */
  describe?: (p: ScatterPoint) => ReactNode;
  className?: string;
}

interface Placed extends ScatterPoint {
  sx: number;
  sy: number;
}

const decimalsOf = (ticks: number[]): number => (ticks.length > 1 && ticks.some((v) => !Number.isInteger(v)) ? stepDecimals(Math.round(((ticks[1] as number) - (ticks[0] as number)) * 1000) / 1000) : 0);

export function Scatter({ points, x, y, engine = 'ad', neutral = false, identity = false, reference = null, selectedId = null, onSelect, ariaLabel, describe, className }: ScatterProps) {
  const uid = useId().replace(/:/g, '');
  const [ref, size] = useElementSize<HTMLDivElement>({ width: 640, height: 320 });
  const svgRef = useRef<SVGSVGElement>(null);
  const style = neutral ? { ...engineStyle('neutral'), color: 'var(--ink-1)', shape: 'circle' as const } : engineStyle(engine);
  const width = size.width > 40 ? size.width : 640;
  const height = width < 480 ? 300 : Math.round(clamp(width * 0.46, 280, 400));
  const pad = { l: width < 480 ? 46 : 60, r: 16, t: 14, b: 54 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const [x0, x1] = useMemo(() => extent(points.map((p) => p.x)), [points]);
  const [y0, y1] = useMemo(() => extent(points.map((p) => p.y)), [points]);
  const sx = useMemo(() => linearScale([x0, x1], [pad.l, pad.l + plotW]), [x0, x1, pad.l, plotW]);
  const sy = useMemo(() => linearScale([y0, y1], [pad.t + plotH, pad.t]), [y0, y1, pad.t, plotH]);
  const placed = useMemo<Placed[]>(() => points.map((p) => ({ ...p, sx: sx(p.x), sy: sy(p.y) })), [points, sx, sy]);
  const dense = points.length > DOT_LIMIT;
  const keyboard = !dense && points.length <= KEYBOARD_LIMIT && points.length > 0;
  const [hover, setHover] = useState<{ id: string; px: number; py: number } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setGrown(true), 30);
    return () => window.clearTimeout(id);
  }, []);

  const xCount = Math.max(3, Math.min(8, Math.floor(plotW / 80)));
  const yCount = Math.max(3, Math.min(7, Math.floor(plotH / 56)));
  const xTicks = x.integer ? integerTicks(x0, x1, xCount) : niceTicks(x0, x1, xCount);
  const yTicks = y.integer ? integerTicks(y0, y1, yCount) : niceTicks(y0, y1, yCount);
  // Ticks print at the precision of the axis; a dot's own numbers print at the precision of the data.
  const xd = decimalsOf(xTicks);
  const yd = decimalsOf(yTicks);
  const xv = useMemo(() => valueDecimals(points.map((p) => p.x)), [points]);
  const yv = useMemo(() => valueDecimals(points.map((p) => p.y)), [points]);
  const radius = points.length > SMALL_DOT_ABOVE ? 3.5 : 6;

  const byId = useMemo(() => new Map(placed.map((p) => [p.id, p])), [placed]);
  // Element ids by index: a molecule's name may hold spaces, which an id cannot.
  const ids = useMemo(() => new Map(placed.map((p, i) => [p.id, `${uid}-p${i}`])), [placed, uid]);
  const shown = (hover && byId.get(hover.id)) || (active && byId.get(active)) || (selectedId ? byId.get(selectedId) : undefined) || null;
  const line = reference ? lineThroughCentroid(points, reference.slope) : null;
  const clipId = `${uid}-clip`;

  const local = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current?.getBoundingClientRect();
    return { px: e.clientX - (r?.left ?? 0), py: e.clientY - (r?.top ?? 0) };
  };
  const onMove = (e: PointerEvent<SVGRectElement>) => {
    if (dense) return;
    const { px, py } = local(e);
    const hit = nearestPoint(placed, px, py, 24);
    setHover(hit ? { id: hit.id, px, py } : null);
  };
  const onClick = (e: MouseEvent<SVGRectElement>) => {
    if (!onSelect || dense) return;
    const { px, py } = local(e);
    const hit = nearestPoint(placed, px, py, 24);
    onSelect(hit && hit.id !== selectedId ? hit.id : null);
  };
  const onKey = (e: KeyboardEvent<SVGGElement>) => {
    const cur = (active && byId.get(active)) || (selectedId ? byId.get(selectedId) : undefined) || [...placed].sort((a, b) => a.sx - b.sx)[0];
    if (!cur) return;
    const heading: Heading | null = e.key === 'ArrowRight' ? 'right' : e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : null;
    if (heading) {
      e.preventDefault();
      setActive(neighbour(placed, cur, heading).id);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const sorted = [...placed].sort((a, b) => a.sx - b.sx);
      setActive((e.key === 'Home' ? sorted[0] : sorted[sorted.length - 1])?.id ?? cur.id);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect?.(cur.id === selectedId ? null : cur.id);
    } else if (e.key === 'Escape' && selectedId) {
      e.preventDefault();
      onSelect?.(null);
    }
  };

  const tipSize = { w: 220, h: 64 + (describe ? 18 : 0) };
  const tip = shown ? tooltipPosition({ x: shown.sx, y: shown.sy }, tipSize, { w: width, h: height }, 12) : null;
  const dens = dense ? densityGrid(points, x0, x1, y0, y1, Math.max(8, Math.floor(plotW / 14)), Math.max(8, Math.floor(plotH / 14))) : null;
  const cellW = dens ? plotW / Math.max(8, Math.floor(plotW / 14)) : 0;
  const cellH = dens ? plotH / Math.max(8, Math.floor(plotH / 14)) : 0;
  const xTitle = additionalUnit(x.label, x.unit) ? `${x.label} (${x.unit})` : x.label;
  const yTitle = additionalUnit(y.label, y.unit) ? `${y.label} (${y.unit})` : y.label;

  return (
    <div ref={ref} className={cn('relative', className)} data-scatter="">
      <svg ref={svgRef} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block max-w-full select-none" role={keyboard ? 'group' : 'img'} aria-label={ariaLabel}>
        <defs>
          <clipPath id={clipId}>
            <rect x={pad.l} y={pad.t} width={plotW} height={plotH} />
          </clipPath>
        </defs>
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={pad.l} x2={pad.l + plotW} y1={sy(t)} y2={sy(t)} stroke="var(--line-1)" />
            <text x={pad.l - 8} y={sy(t)} dy="0.32em" textAnchor="end" className="fill-ink-3 font-mono text-xs">
              {formatDecimal(t, yd)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <g key={`x${t}`}>
            <line x1={sx(t)} x2={sx(t)} y1={pad.t} y2={pad.t + plotH} stroke="var(--line-1)" />
            <text x={sx(t)} y={pad.t + plotH + 18} textAnchor="middle" className="fill-ink-3 font-mono text-xs">
              {formatDecimal(t, xd)}
            </text>
          </g>
        ))}
        <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="none" stroke="var(--line-2)" strokeWidth="1.5" />
        <text x={pad.l + plotW / 2} y={height - 18} textAnchor="middle" className="fill-ink-2 font-mono text-xs">
          {xTitle}
        </text>
        {x.hint ? (
          <text x={pad.l + plotW / 2} y={height - 3} textAnchor="middle" className="fill-ink-3 font-mono text-xs">
            {x.hint}
          </text>
        ) : null}
        <text transform={`translate(13 ${pad.t + plotH / 2}) rotate(-90)`} textAnchor="middle" className="fill-ink-2 font-mono text-xs">
          {yTitle}
        </text>
        {y.hint ? (
          <text x={pad.l + 8} y={pad.t + 16} className="fill-ink-3 font-mono text-xs" data-axis-hint="">
            {y.hint}
          </text>
        ) : null}

        <g clipPath={`url(#${clipId})`}>
          {identity ? <line x1={sx(Math.max(x0, y0))} y1={sy(Math.max(x0, y0))} x2={sx(Math.min(x1, y1))} y2={sy(Math.min(x1, y1))} stroke="var(--ink-3)" strokeWidth="1.25" strokeDasharray="5 4" data-identity="" /> : null}
          {line ? <line x1={sx(x0)} y1={sy(line.slope * x0 + line.intercept)} x2={sx(x1)} y2={sy(line.slope * x1 + line.intercept)} stroke="var(--ink-2)" strokeWidth="1.5" strokeDasharray="2 4" data-reference="" /> : null}
          {dens
            ? dens.cells.map((c) => (
                <rect key={`${c.col}-${c.row}`} x={pad.l + c.col * cellW} y={pad.t + plotH - (c.row + 1) * cellH} width={cellW - 1} height={cellH - 1} fill="var(--seq-4)" opacity={0.15 + 0.85 * (c.count / dens.max)} data-density-count={c.count} />
              ))
            : null}
        </g>
        {reference && line ? (
          <text x={pad.l + plotW - 6} y={clamp(sy(line.slope * x1 + line.intercept), pad.t + 12, pad.t + plotH - 6) - 6} textAnchor="end" className="fill-ink-2 font-mono text-xs" data-reference-label="">
            {reference.label}
          </text>
        ) : null}

        {/* the dots: one marker shape per engine, moved with transform so a changed value glides */}
        {!dense ? (
          <g role={keyboard ? 'listbox' : undefined} aria-label={keyboard ? ariaLabel : undefined} tabIndex={keyboard ? 0 : undefined} aria-activedescendant={keyboard && active && ids.get(active) ? ids.get(active) : undefined} onKeyDown={keyboard ? onKey : undefined} onFocus={() => { setFocused(true); setActive((a) => a ?? selectedId ?? [...placed].sort((p, q) => p.sx - q.sx)[0]?.id ?? null); }} onBlur={() => { setFocused(false); setActive(null); }} className="outline-none" data-scatter-dots="">
            {placed.map((p, i) => (
              <path
                key={p.id}
                id={ids.get(p.id)}
                role={keyboard ? 'option' : undefined}
                aria-selected={keyboard ? p.id === selectedId : undefined}
                aria-label={keyboard ? `${p.label ?? p.id}: ${formatDecimal(p.x, xv)} ${x.unit ?? ''}, ${formatDecimal(p.y, yv)} ${y.unit ?? ''}`.replace(/\s+,/g, ',').trim() : undefined}
                d={markerPath(style.shape, 0, 0, radius)}
                fill={style.color}
                fillOpacity={p.id === selectedId || shown?.id === p.id ? 1 : 0.8}
                stroke="var(--bg-inset)"
                strokeWidth="1"
                data-point={p.id}
                style={{
                  transform: `translate(${p.sx}px, ${p.sy}px) scale(${grown ? 1 : 0})`,
                  transformBox: 'fill-box',
                  transformOrigin: 'center',
                  transitionProperty: 'transform',
                  transitionDuration: 'var(--dur-3)',
                  transitionTimingFunction: 'var(--ease-expo)',
                  transitionDelay: grown ? '0ms' : `${Math.min(i, 24) * 14}ms`,
                }}
              />
            ))}
          </g>
        ) : null}

        {focused && keyboard ? <rect x={pad.l - 2} y={pad.t - 2} width={plotW + 4} height={plotH + 4} fill="none" stroke="var(--focus)" strokeWidth="2" rx="2" pointerEvents="none" data-scatter-focus="" /> : null}
        {/* the pick and the hover ring */}
        {shown ? (
          <g pointerEvents="none">
            <line x1={shown.sx} x2={shown.sx} y1={shown.sy} y2={pad.t + plotH} stroke="var(--ink-3)" strokeDasharray="2 3" />
            <line x1={pad.l} x2={shown.sx} y1={shown.sy} y2={shown.sy} stroke="var(--ink-3)" strokeDasharray="2 3" />
            <circle cx={shown.sx} cy={shown.sy} r={radius + 5} fill="none" stroke={shown.id === selectedId ? 'var(--ink-1)' : 'var(--ink-2)'} strokeWidth={shown.id === selectedId ? 2 : 1.25} data-point-ring={shown.id} />
          </g>
        ) : null}
        {selectedId && byId.get(selectedId) ? (
          <text x={clamp((byId.get(selectedId) as Placed).sx, pad.l + monoWidth(byId.get(selectedId)?.label ?? selectedId, 12) / 2, pad.l + plotW - monoWidth(byId.get(selectedId)?.label ?? selectedId, 12) / 2)} y={(byId.get(selectedId) as Placed).sy - radius - 9} textAnchor="middle" className="fill-ink font-mono text-xs" paintOrder="stroke" stroke="var(--bg-inset)" strokeWidth="3" data-selected-label="">
            {byId.get(selectedId)?.label ?? selectedId}
          </text>
        ) : null}

        <rect x={pad.l} y={pad.t} width={plotW} height={plotH} fill="transparent" onPointerMove={onMove} onPointerLeave={() => setHover(null)} onClick={onClick} style={{ cursor: onSelect && !dense ? 'pointer' : 'default' }} />
      </svg>

      {shown && tip ? (
        <div role="presentation" className="pointer-events-none absolute z-[var(--z-sticky)] rounded-2 border border-line-2 bg-surface-2 px-2.5 py-1.5 text-xs shadow-pop" style={{ left: tip.left, top: tip.top, width: tipSize.w }} data-scatter-tip="">
          <div className="font-[500] text-ink">{shown.label ?? shown.id}</div>
          <div className="readout mt-0.5 text-ink-2">
            {x.label}: {formatDecimal(shown.x, xv)} {x.unit ?? ''}
          </div>
          <div className="readout text-ink-2">
            {y.label}: {formatDecimal(shown.y, yv)} {y.unit ?? ''}
          </div>
          {describe ? <div className="text-ink-3">{describe(shown)}</div> : null}
        </div>
      ) : null}
      {dense ? <p className="mt-1 text-xs text-ink-3">{copy('results.chart.dense_note', { count: String(points.length) })}</p> : null}
    </div>
  );
}
