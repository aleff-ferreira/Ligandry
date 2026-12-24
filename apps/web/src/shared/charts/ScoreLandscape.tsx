// ScoreLandscape (UX_SPEC 6.3, 8.10, AC-RESULTS-06): the score distribution of every engine as small multiples, one lane
// per engine because every engine has its own scale (one axis, never dual). The first lane is the one that filters the
// table: drag across it, nudge its handles with the arrow keys, or type a range in the fields below (the accessible
// twin); the count under the chart follows every one of them live. Responsive at its real width, units on every lane,
// the control as a labelled line, bars that morph (transform only) and stop moving under reduced motion.
import { type CSSProperties, type KeyboardEvent, type PointerEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { formatCount, formatDecimal, useMotionReduced } from '../lib';
import { copy } from '../messages';
import { useUiStore } from '../shell';
import { Button, NumberField, cn } from '../ui';
import { ChartFrame } from './ChartFrame';
import { binIndexAt, domainOf, nearestEdgeIndex, nudgeEdge, rangeBetweenEdges, totalCount, type Bins } from './histogram';
import {
  type LandscapeSeries,
  type Range,
  binText,
  edgeDecimals,
  hasRange,
  laneGeometry,
  liveCount,
  rangeText,
  sameRange,
  seriesBins,
  xTicks,
} from './landscapeModel';
import { placeLabels, monoWidth, tooltipPosition } from './layout';
import { EngineMarker, PATTERN_ANGLE, engineStyle } from './markers';
import { clamp, countTicks, linearScale, niceCeil, stepDecimals } from './scales';
import { useElementSize } from './useElementSize';

export type { LandscapeSeries } from './landscapeModel';

const NONE: Range = { min: null, max: null };

interface Lane {
  s: LandscapeSeries;
  bins: Bins;
}

export interface ScoreLandscapeProps {
  /** One series per engine; the first is the filter lane. */
  series: LandscapeSeries[];
  /** The range the page has applied (from the URL or from a click on Clear filters). */
  range?: Range;
  onApplyRange?: (min: number | null, max: number | null) => void;
  /** The exact number of rows whose filter score is in range, and the rows it counts among, when the page holds them all. */
  countInRange?: (min: number | null, max: number | null) => { count: number; total: number } | null;
}

// ---- Lane header -----------------------------------------------------------------------------------------------------------
function LaneHeader({ lane, primary }: { lane: Lane; primary: boolean }) {
  const style = engineStyle(lane.s.engine);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1.5" data-landscape-head={style.key ?? lane.s.engine}>
      <EngineMarker engine={lane.s.engine} size={12} />
      <span className="text-sm font-[500] text-ink">{style.name}</span>
      {lane.s.scoreName ? <span className="text-sm text-ink-2">{lane.s.scoreName}</span> : null}
      <span className="legend">
        {lane.s.unit ? `${lane.s.unit} · ` : ''}
        {lane.s.direction === 'lower_better' ? copy('results.chart.direction_lower') : copy('results.chart.direction_higher')}
      </span>
      <span className="ml-auto flex items-center gap-3">
        {primary ? <span className="legend text-ink-2">{copy('results.chart.lane_filters')}</span> : null}
        <span className="readout text-xs text-ink-3">{copy('results.chart.tip_molecules', { count: totalCount(lane.bins) })}</span>
      </span>
    </div>
  );
}

// ---- One lane --------------------------------------------------------------------------------------------------------------
interface LaneChartProps {
  lane: Lane;
  width: number;
  primary: boolean;
  grown: boolean;
  patterns: boolean;
  uid: string;
  draft?: Range;
  onDraft?: (range: Range) => void;
  onCommit?: (range: Range) => void;
  onCommitSoon?: (range: Range) => void;
}

type Drag = { kind: 'new' | 'min' | 'max'; anchor: number; moved: boolean; startPx: number; before: Range };

function LaneChart({ lane, width, primary, grown, patterns, uid, draft = NONE, onDraft, onCommit, onCommitSoon }: LaneChartProps) {
  const { s, bins } = lane;
  const style = engineStyle(s.engine);
  const g = laneGeometry(width, primary);
  const [d0, d1] = domainOf(bins);
  const n = bins.counts.length;
  const decimals = edgeDecimals(bins);
  const x = useMemo(() => linearScale([d0, d1], [g.padL, g.padL + g.plotW]), [d0, d1, g.padL, g.plotW]);
  const base = g.topBand + g.plotH;
  // Headroom: even when every bin holds one molecule the bars do not touch the top of the plot.
  const yMax = Math.max(3, niceCeil(Math.max(1, ...bins.counts)));
  const gap = n > 48 ? 1 : 2;
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const overlayRef = useRef<SVGRectElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [dragging, setDragging] = useState(false);
  const [hover, setHover] = useState<{ bin: number; px: number; py: number } | null>(null);
  const [focusBin, setFocusBin] = useState<number | null>(null);

  const selected = hasRange(draft);
  const inRange = (i: number): boolean => {
    const mid = ((bins.edges[i] as number) + (bins.edges[i + 1] as number)) / 2;
    return mid >= (draft.min ?? d0) - 1e-9 && mid <= (draft.max ?? d1) + 1e-9;
  };

  const localX = (e: { clientX: number }): number => (svgRef.current ? e.clientX - svgRef.current.getBoundingClientRect().left : 0);
  const localY = (e: { clientY: number }): number => (svgRef.current ? e.clientY - svgRef.current.getBoundingClientRect().top : 0);
  const valueAt = (px: number): number => clamp(x.invert(px), d0, d1);
  const edgeAt = (px: number): number => nearestEdgeIndex(bins, valueAt(px));
  const binAt = (px: number): number => clamp(binIndexAt(bins, valueAt(px)), 0, n - 1);

  // ---- pointer: a drag makes a brush, a click picks a bin, the handles move one end
  const startDrag = (drag: Drag, e: PointerEvent<SVGElement>) => {
    dragRef.current = drag;
    overlayRef.current?.setPointerCapture?.(e.pointerId);
    setDragging(true);
    setHover(null);
  };
  const onPointerDown = (e: PointerEvent<SVGRectElement>) => {
    if (!primary || !onDraft || e.button !== 0) return;
    const px = localX(e);
    startDrag({ kind: 'new', anchor: edgeAt(px), moved: false, startPx: px, before: draftRef.current }, e);
  };
  const onHandleDown = (which: 'min' | 'max') => (e: PointerEvent<SVGGElement>) => {
    if (!onDraft || e.button !== 0) return;
    e.stopPropagation();
    startDrag({ kind: which, anchor: 0, moved: true, startPx: localX(e), before: draftRef.current }, e);
  };
  const onPointerMove = (e: PointerEvent<SVGRectElement>) => {
    const px = localX(e);
    const d = dragRef.current;
    if (!d) {
      setHover({ bin: binAt(px), px, py: localY(e) });
      return;
    }
    if (Math.abs(px - d.startPx) > 3) d.moved = true;
    if (!d.moved) return;
    const idx = edgeAt(px);
    const cur = draftRef.current;
    if (d.kind === 'new') {
      if (idx === d.anchor && !hasRange(cur)) return;
      const [a, b] = rangeBetweenEdges(bins, d.anchor, idx);
      onDraft?.({ min: a, max: b });
      return;
    }
    const lo = nearestEdgeIndex(bins, cur.min ?? d0);
    const hi = nearestEdgeIndex(bins, cur.max ?? d1);
    if (d.kind === 'min') onDraft?.({ min: bins.edges[Math.min(idx, hi - 1)] as number, max: bins.edges[hi] as number });
    else onDraft?.({ min: bins.edges[lo] as number, max: bins.edges[Math.max(idx, lo + 1)] as number });
  };
  const pickBin = (bin: number) => {
    const next: Range = { min: bins.edges[bin] as number, max: bins.edges[bin + 1] as number };
    const out = sameRange(next, draftRef.current) ? NONE : next;
    onDraft?.(out);
    onCommit?.(out);
  };
  const onPointerUp = (e: PointerEvent<SVGRectElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    overlayRef.current?.releasePointerCapture?.(e.pointerId);
    if (!d) return;
    if (d.kind === 'new' && !d.moved) pickBin(binAt(localX(e)));
    else onCommit?.(draftRef.current);
  };

  const onPointerCancel = (e: PointerEvent<SVGRectElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    overlayRef.current?.releasePointerCapture?.(e.pointerId);
    if (d) onDraft?.(d.before);
  };

  // ---- keyboard: the handles are sliders; one bin per arrow key, five with Shift or Page keys
  const onHandleKey = (which: 'min' | 'max') => (e: KeyboardEvent<SVGGElement>) => {
    const step = e.shiftKey || e.key === 'PageUp' || e.key === 'PageDown' ? 5 : 1;
    let delta = 0;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown') delta = -step;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageUp') delta = step;
    else if (e.key === 'Home') delta = -n;
    else if (e.key === 'End') delta = n;
    else if (e.key === 'Escape' && hasRange(draftRef.current)) {
      e.preventDefault();
      onDraft?.(NONE);
      onCommit?.(NONE);
      return;
    } else return;
    e.preventDefault();
    const next = nudgeEdge(bins, draftRef.current, which, delta);
    onDraft?.(next);
    onCommitSoon?.(next);
    setFocusBin(clamp(binIndexAt(bins, which === 'min' ? next.min : next.max - 1e-9), 0, n - 1));
  };

  // ---- drawing
  const ticks = xTicks([d0, d1], g.plotW);
  const tickDecimals = ticks.length > 1 ? stepDecimals(Math.round(((ticks[1] as number) - (ticks[0] as number)) * 1000) / 1000) : decimals;
  const yTicks = countTicks(yMax, g.plotH > 100 ? 4 : 2);
    const barX = (i: number) => x(bins.edges[i] as number) + gap / 2;
  const barW = (i: number) => Math.max(1, x(bins.edges[i + 1] as number) - x(bins.edges[i] as number) - gap);
  const patId = `${uid}-p-${style.key ?? 'x'}`;
  const angle = style.key ? PATTERN_ANGLE[style.key] : 45;

  const control = typeof s.control === 'number' && Number.isFinite(s.control) ? s.control : null;
  const controlOff = control !== null && (control < d0 || control > d1);
  const controlX = control === null ? null : x(clamp(control, d0, d1));
  const controlLabel =
    control === null ? '' : controlOff ? copy('results.chart.control_offscale', { score: formatDecimal(control, Math.max(1, decimals)) }) : copy('results.chart.control_marker', { score: formatDecimal(control, Math.max(1, decimals)) });
  const labelW = monoWidth(controlLabel, 12) + 14;
  const labelLeft = controlX === null ? 0 : (placeLabels([{ id: 'control', x: controlX, width: labelW }], g.padL, g.padL + g.plotW).get('control') ?? 0);

  const activeBin = hover?.bin ?? focusBin;
  const tipBounds = { w: width, h: g.height };
  const tipLines = activeBin === null ? 0 : 2;
  const tipSize = { w: 196, h: 18 * tipLines + 18 };
  const tipPos =
    activeBin === null
      ? null
      : hover
        ? tooltipPosition({ x: hover.px, y: hover.py }, tipSize, tipBounds)
        : tooltipPosition({ x: (barX(activeBin) + barW(activeBin) / 2), y: base - (g.plotH * (bins.counts[activeBin] as number)) / yMax }, tipSize, tipBounds, 8);

  const lo = draft.min ?? d0;
  const hi = draft.max ?? d1;
  const selX0 = x(clamp(lo, d0, d1));
  const selX1 = x(clamp(hi, d0, d1));
  const showHandles = primary && Boolean(onDraft);
  const binWidth = formatDecimal((bins.edges[1] as number) - (bins.edges[0] as number), decimals);
  const label = primary ? copy('results.chart.plot_label', { engine: style.name, width: binWidth, unit: s.unit }) : copy('results.chart.plot_label_plain', { engine: style.name, width: binWidth, unit: s.unit });
  const barMotion = (i: number): CSSProperties => ({
    transformOrigin: '50% 100%',
    transformBox: 'fill-box',
    transitionProperty: grown ? 'transform' : 'none',
    transitionDuration: 'var(--dur-4)',
    transitionTimingFunction: 'var(--ease-expo)',
    transitionDelay: grown ? `${Math.min(i, 30) * 12}ms` : '0ms',
  });

  return (
    <div ref={wrapRef} className="relative" data-landscape-lane={style.key ?? s.engine} data-lane-primary={primary || undefined}>
      <svg ref={svgRef} width={width} height={g.height} viewBox={`0 0 ${width} ${g.height}`} className="block max-w-full touch-pan-y select-none" role={primary ? 'group' : 'img'} aria-label={label} data-score-histogram={primary ? 'chart' : 'lane'}>
        <defs>
          <pattern id={patId} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform={`rotate(${angle})`}>
            <line x1="0" y1="0" x2="0" y2="7" stroke="currentColor" strokeWidth="2.6" />
          </pattern>
        </defs>

        {/* gridlines and the y labels */}
        {yTicks.map((t) => {
          const y = base - (t / yMax) * g.plotH;
          return (
            <g key={t}>
              <line x1={g.padL} x2={g.padL + g.plotW} y1={y} y2={y} stroke="var(--line-1)" strokeWidth="1" opacity={t === 0 ? 0 : 1} />
              <text x={g.padL - 8} y={y} dy="0.32em" textAnchor="end" className="fill-ink-3 font-mono text-xs">
                {formatCount(t)}
              </text>
            </g>
          );
        })}

        {/* the hovered or cursor bin */}
        {activeBin !== null ? (
          <rect x={barX(activeBin) - gap / 2} y={g.topBand} width={barW(activeBin) + gap} height={g.plotH} fill="var(--hover)" style={{ transition: 'opacity var(--dur-1)' }} />
        ) : null}

        {/* the bars: a full-height rect scaled from its baseline, so only a transform ever animates */}
        {bins.counts.map((c, i) => {
          const k = c > 0 ? Math.max(2 / g.plotH, c / yMax) : 0;
          const dim = selected && !inRange(i);
          return (
            <g key={i} data-landscape-bar={i} data-count={c} style={{ opacity: dim ? 0.32 : 1, transition: 'opacity var(--dur-2)' }}>
              {/* A bar is the engine's colour, solid: data is not shaded. Its top edge catches the light, a hair of it, as the edge of any plate does. */}
              <rect
                x={barX(i)}
                y={g.topBand}
                width={barW(i)}
                height={g.plotH}
                fill={style.color}
                className="forced-colors:hidden print:hidden"
                style={{ ...barMotion(i), transform: `scaleY(${grown ? k : 0})` }}
              />
              {c > 0 ? (
                <line
                  x1={barX(i)}
                  x2={barX(i) + barW(i)}
                  y1={g.topBand}
                  y2={g.topBand}
                  stroke="white"
                  strokeOpacity={0.42}
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                  className="forced-colors:hidden print:hidden"
                  style={{ ...barMotion(i), transform: `scaleY(${grown ? k : 0})` }}
                  data-bar-edge=""
                />
              ) : null}
              <rect
                x={barX(i)}
                y={g.topBand}
                width={barW(i)}
                height={g.plotH}
                fill={`url(#${patId})`}
                stroke="currentColor"
                strokeWidth="1"
                className={cn(patterns ? 'text-surface-1 opacity-60' : 'hidden', 'forced-colors:block forced-colors:text-[CanvasText] forced-colors:opacity-100 print:block')}
                style={{ ...barMotion(i), transform: `scaleY(${grown ? k : 0})` }}
              />
            </g>
          );
        })}

        {/* baseline, ticks, units */}
        <line x1={g.padL} x2={g.padL + g.plotW} y1={base} y2={base} stroke="var(--line-2)" strokeWidth="1.5" />
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={base} y2={base + 4} stroke="var(--line-2)" strokeWidth="1" />
            <text x={x(t)} y={base + 18} textAnchor="middle" className="fill-ink-3 font-mono text-xs">
              {formatDecimal(t, tickDecimals)}
            </text>
          </g>
        ))}
        <text x={s.direction === 'lower_better' ? g.padL : g.padL + g.plotW} y={base + 35} textAnchor={s.direction === 'lower_better' ? 'start' : 'end'} className="fill-ink-2 font-mono text-xs">
          {s.direction === 'lower_better' ? copy('results.chart.better_left') : copy('results.chart.better_right')}
        </text>
        <text x={s.direction === 'lower_better' ? g.padL + g.plotW : g.padL} y={base + 35} textAnchor={s.direction === 'lower_better' ? 'end' : 'start'} className="fill-ink-3 font-mono text-xs">
          {s.unit}
        </text>

        {/* the control */}
        {controlX !== null ? (
          <g data-control-line="">
            {s.controlBand ? (
              <rect x={x(clamp(s.controlBand.low, d0, d1))} y={g.topBand} width={Math.max(2, x(clamp(s.controlBand.high, d0, d1)) - x(clamp(s.controlBand.low, d0, d1)))} height={g.plotH} fill="var(--ink-1)" opacity="0.1" data-control-band="" />
            ) : null}
            <line x1={controlX} x2={controlX} y1={g.topBand - 2} y2={base} stroke="var(--ink-1)" strokeWidth="1.5" strokeDasharray="4 3" />
            <path d={`M${controlX} ${g.topBand - 1}l5 -6h-10z`} fill="var(--ink-1)" />
            <g transform={`translate(${labelLeft} 0)`}>
              <rect x="0" y="0" width={labelW} height="16" rx="3" fill="var(--bg-1)" stroke="var(--line-2)" />
              <text x={labelW / 2} y="8" dy="0.34em" textAnchor="middle" className="fill-ink font-mono text-xs">
                {controlLabel}
              </text>
            </g>
          </g>
        ) : null}

        {/* the brush */}
        {primary && selected ? (
          <g pointerEvents="none">
            <rect x="0" y={g.topBand} width="1" height={g.plotH} fill="var(--ink-1)" opacity="0.09" style={{ transform: `translateX(${selX0}px) scaleX(${Math.max(0, selX1 - selX0)})`, transformOrigin: '0 0', transition: dragging ? 'none' : 'transform var(--dur-3) var(--ease-expo)' }} />
            <rect x="-1" y={g.topBand} width="2" height={g.plotH} fill="var(--ink-1)" style={{ transform: `translateX(${selX0}px)`, transition: dragging ? 'none' : 'transform var(--dur-3) var(--ease-expo)' }} />
            <rect x="-1" y={g.topBand} width="2" height={g.plotH} fill="var(--ink-1)" style={{ transform: `translateX(${selX1}px)`, transition: dragging ? 'none' : 'transform var(--dur-3) var(--ease-expo)' }} />
          </g>
        ) : null}

        {/* the crosshair of the hovered bin */}
        {activeBin !== null ? <line x1={barX(activeBin) + barW(activeBin) / 2} x2={barX(activeBin) + barW(activeBin) / 2} y1={g.topBand} y2={base} stroke="var(--ink-3)" strokeWidth="1" strokeDasharray="2 3" pointerEvents="none" /> : null}

        {/* the plot: pointer target for hover and brush */}
        <rect
          ref={overlayRef}
          x={g.padL - 6}
          y={g.topBand}
          width={g.plotW + 12}
          height={g.plotH + 6}
          fill="transparent"
          style={{ cursor: primary && onDraft ? 'crosshair' : 'default' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onPointerLeave={() => {
            if (!dragRef.current) setHover(null);
          }}
        />

        {/* the handles: 24 px wide targets, focusable sliders, one bin per arrow key */}
        {showHandles
          ? (['min', 'max'] as const).map((which) => {
              const v = which === 'min' ? lo : hi;
              const hx = which === 'min' ? selX0 : selX1;
              return (
                <g
                  key={which}
                  role="slider"
                  tabIndex={0}
                  aria-label={which === 'min' ? copy('results.chart.brush_min') : copy('results.chart.brush_max')}
                  aria-orientation="horizontal"
                  aria-valuemin={d0}
                  aria-valuemax={d1}
                  aria-valuenow={v}
                  aria-valuetext={`${formatDecimal(v, decimals)} ${s.unit}`.trim()}
                  data-brush-handle={which}
                  onPointerDown={onHandleDown(which)}
                  onKeyDown={onHandleKey(which)}
                  onFocus={() => setFocusBin(clamp(binIndexAt(bins, which === 'min' ? lo : hi - 1e-9), 0, n - 1))}
                  onBlur={() => setFocusBin(null)}
                  className="outline-none [&:focus-visible>rect.grip]:stroke-[var(--focus)] [&:focus-visible>rect.grip]:stroke-2"
                  style={{ transform: `translateX(${hx}px)`, transition: dragging ? 'none' : 'transform var(--dur-3) var(--ease-expo)', cursor: 'ew-resize' }}
                >
                  <rect x="-12" y={g.topBand} width="24" height={g.plotH} fill="transparent" />
                  <rect className="grip" x="-4" y={g.topBand + g.plotH / 2 - 14} width="8" height="28" rx="3" fill="var(--bg-1)" stroke="var(--ink-1)" strokeWidth="1.5" />
                  <line x1="-1" x2="-1" y1={g.topBand + g.plotH / 2 - 7} y2={g.topBand + g.plotH / 2 + 7} stroke="var(--ink-3)" strokeWidth="1" />
                  <line x1="1.5" x2="1.5" y1={g.topBand + g.plotH / 2 - 7} y2={g.topBand + g.plotH / 2 + 7} stroke="var(--ink-3)" strokeWidth="1" />
                </g>
              );
            })
          : null}
      </svg>

      {/* the tooltip: every number with its unit */}
      {activeBin !== null && tipPos ? (
        <div role="presentation" className="pointer-events-none absolute z-[var(--z-sticky)] rounded-2 border border-line-2 bg-surface-2 px-2.5 py-1.5 text-xs shadow-pop" style={{ left: tipPos.left, top: tipPos.top, width: tipSize.w }} data-landscape-tip="">
          <div className="readout text-ink">{binText(bins, activeBin, s.unit, decimals)}</div>
          <div className="mt-0.5 flex items-center gap-2 text-ink-2">
            <EngineMarker engine={s.engine} size={10} />
            <span className="num">{copy('results.chart.tip_molecules', { count: bins.counts[activeBin] as number })}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---- The component ---------------------------------------------------------------------------------------------------------
export function ScoreLandscape({ series, range, onApplyRange, countInRange }: ScoreLandscapeProps) {
  const uid = useId().replace(/:/g, '');
  const patterns = useUiStore((s) => s.appearance.patterns);
  const reduced = useMotionReduced();
  const [stageRef, size] = useElementSize<HTMLDivElement>({ width: 720, height: 300 });
  const lanes = useMemo<Lane[]>(
    () =>
      series
        .map((s) => ({ s, bins: seriesBins(s) }))
        .filter((l): l is Lane => l.bins !== null && totalCount(l.bins) > 0),
    [series],
  );
  const primary = lanes[0];
  const applied = range ?? NONE;
  const [draft, setDraft] = useState<Range>(applied);
  const [grown, setGrown] = useState(false);
  const [spoken, setSpoken] = useState('');
  const timer = useRef(0);

  useEffect(() => {
    setDraft({ min: applied.min, max: applied.max });
  }, [applied.min, applied.max]);
  useEffect(() => {
    const id = window.setTimeout(() => setGrown(true), reduced ? 0 : 30);
    return () => window.clearTimeout(id);
  }, [reduced]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // A brush end at the edge of the data is no filter at all: it is stored open, so the page and the URL stay clean.
  const [d0, d1] = primary ? domainOf(primary.bins) : [0, 0];
  const normalize = useCallback(
    (r: Range): Range => ({ min: r.min !== null && r.min <= d0 + 1e-9 ? null : r.min, max: r.max !== null && r.max >= d1 - 1e-9 ? null : r.max }),
    [d0, d1],
  );
  const commit = useCallback(
    (r: Range) => {
      window.clearTimeout(timer.current);
      const n = normalize(r);
      onApplyRange?.(n.min, n.max);
    },
    [onApplyRange, normalize],
  );
  const commitSoon = useCallback(
    (r: Range) => {
      window.clearTimeout(timer.current);
      const n = normalize(r);
      timer.current = window.setTimeout(() => {
        onApplyRange?.(n.min, n.max);
      }, 280);
    },
    [onApplyRange, normalize],
  );

  const live = primary ? liveCount(primary.bins, draft, primary.s.unit, hasRange(draft) && countInRange ? countInRange(draft.min, draft.max) : null) : null;
  // The words for a screen reader follow the visible count after a short pause, so a drag does not read out every step.
  const liveText = live?.text ?? '';
  useEffect(() => {
    const id = window.setTimeout(() => setSpoken(liveText), 450);
    return () => window.clearTimeout(id);
  }, [liveText]);

  if (!primary) {
    return (
      <section className="panel p-4 text-xs text-ink-3" data-score-histogram="empty">
        <h2 className="font-display text-lg font-medium text-ink">{copy('results.chart.histogram_title')}</h2>
        <p className="mt-1 text-sm">{copy('results.chart.histogram_empty')}</p>
      </section>
    );
  }

  const decimals = edgeDecimals(primary.bins);
  const unit = primary.s.unit;
  const invalid = draft.min !== null && draft.max !== null && draft.min > draft.max;
  const summary =
    lanes.length === 1
      ? copy('results.chart.histogram_summary', { total: formatCount(totalCount(primary.bins)), bins: formatCount(primary.bins.counts.length), min: formatDecimal(d0, decimals), max: formatDecimal(d1, decimals), unit })
      : copy('results.chart.landscape_summary', { engines: formatCount(lanes.length), total: formatCount(totalCount(primary.bins)), bins: formatCount(primary.bins.counts.length), min: formatDecimal(d0, decimals), max: formatDecimal(d1, decimals), unit });
  const brushDraft = (r: Range) => setDraft(normalize(r));
  const swap = () => {
    setDraft((d) => ({ min: d.max, max: d.min }));
  };
  const reset = () => {
    setDraft(NONE);
    commit(NONE);
  };

  const table = (
    <div className="panel-scroll space-y-5">
      {lanes.map((lane) => {
        const st = engineStyle(lane.s.engine);
        const dec = edgeDecimals(lane.bins);
        return (
          <table key={lane.s.engine} className="w-full border-collapse text-xs">
            <caption className="sr-only">{lanes.length === 1 ? copy('results.chart.histogram_title') : `${copy('results.chart.histogram_title')}: ${st.name}`}</caption>
            <thead>
              <tr className="legend border-b border-line-2 text-left">
                <th scope="col" className="py-1.5 pr-3">
                  {lanes.length === 1 ? copy('results.chart.col_bin') : `${st.name} · ${copy('results.chart.col_bin')}`}
                </th>
                <th scope="col" className="py-1.5 text-right">
                  {copy('results.chart.col_count')}
                </th>
              </tr>
            </thead>
            <tbody>
              {lane.bins.counts.map((c, i) => (
                <tr key={lane.bins.edges[i]} className="border-b border-line last:border-0">
                  <th scope="row" className="num py-1.5 pr-3 text-left font-[500] text-ink">
                    {binText(lane.bins, i, lane.s.unit, dec)}
                  </th>
                  <td className="num py-1.5 text-right text-ink-2">{formatCount(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );

  const controls = onApplyRange ? (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) commit(draft);
      }}
    >
      <p className="text-sm text-ink-3">{copy('results.chart.range_help', { unit })}</p>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <NumberField label={copy('results.chart.range_min')} value={draft.min} onChange={(v) => setDraft((d) => ({ ...d, min: v }))} unit={unit} step={Math.abs((primary.bins.edges[1] as number) - (primary.bins.edges[0] as number))} origin={d0} decimals={decimals} boundsFromServer={false} className="w-56" />
        <NumberField label={copy('results.chart.range_max')} value={draft.max} onChange={(v) => setDraft((d) => ({ ...d, max: v }))} unit={unit} step={Math.abs((primary.bins.edges[1] as number) - (primary.bins.edges[0] as number))} origin={d1} decimals={decimals} boundsFromServer={false} className="w-56" error={invalid ? copy('results.chart.range_swapped') : undefined} />
        <div className="mt-6 flex flex-wrap items-center gap-2">
          <Button type="submit" size="md" disabledReason={invalid ? copy('results.chart.range_fix_first') : undefined} disabledFix={invalid ? { label: copy('results.chart.range_swap'), onClick: swap } : undefined}>
            {copy('results.chart.apply_range')}
          </Button>
          {hasRange(draft) || hasRange(applied) ? (
            <Button variant="ghost" onClick={reset}>
              {copy('results.chart.range_reset')}
            </Button>
          ) : null}
        </div>
      </div>
    </form>
  ) : undefined;

  const status = live ? (
    <>
      <p className={cn('readout text-sm', live.tone === 'empty' ? 'text-warn-text' : live.tone === 'selected' ? 'text-ink' : 'text-ink-3')} data-live-count={live.tone} aria-hidden="true">
        {live.text}
      </p>
      <span className="sr-only" role="status" aria-live="polite">
        {spoken}
      </span>
    </>
  ) : null;

  return (
    <ChartFrame title={copy('results.chart.histogram_title')} summary={summary} table={table} controls={controls} status={status} meta={primary ? `${rangeText({ min: d0, max: d1 }, unit, decimals)}` : undefined}>
      <div ref={stageRef} className="space-y-5">
        {lanes.map((lane, i) => (
          <div key={lane.s.engine}>
            <LaneHeader lane={lane} primary={i === 0} />
            <LaneChart
              lane={lane}
              width={size.width > 40 ? size.width : 640}
              primary={i === 0}
              grown={grown}
              patterns={patterns}
              uid={uid}
              draft={i === 0 ? draft : undefined}
              onDraft={i === 0 && onApplyRange ? brushDraft : undefined}
              onCommit={i === 0 ? commit : undefined}
              onCommitSoon={i === 0 ? commitSoon : undefined}
            />
          </div>
        ))}
      </div>
    </ChartFrame>
  );
}
