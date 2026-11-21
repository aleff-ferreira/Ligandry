// Sparkline (UX_SPEC 8.8): a small line of the last samples of one live number. It glides one step left when a sample
// arrives (a transform, through the Web Animations API) and holds still under reduced motion; the number it draws is
// always printed beside it, so the line is a gesture, not the only carrier. The caller keeps the updates to at most
// four a second.
import { useLayoutEffect, useRef } from 'react';
import { motionReduced } from '../lib';
import { cn } from '../ui';

export interface SparklineProps {
  /** Oldest first. Fewer than two samples draw nothing: a line needs a history, and one is not invented. */
  values: number[];
  /** What it is, for the screen reader (`AutoDock-GPU speed`). */
  label: string;
  unit?: string;
  /** The most samples shown; older ones fall off the left. */
  capacity?: number;
  width?: number;
  height?: number;
  className?: string;
  /** The line of a live number carries a dot on its newest sample. */
  live?: boolean;
}

export function sparkPath(values: readonly number[], capacity: number, width: number, height: number, top: number): { line: string; area: string; last: { x: number; y: number } } | null {
  if (values.length < 2) return null;
  const shown = values.slice(-capacity);
  const max = Math.max(...shown, 1e-9);
  const step = width / Math.max(1, capacity - 1);
  const pts = shown.map((v, i) => ({ x: i * step, y: top + (1 - v / (max * 1.1)) * (height - top - 2) }));
  const r = (n: number): number => Math.round(n * 10) / 10;
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${r(p.x)} ${r(p.y)}`).join('');
  const last = pts[pts.length - 1] as { x: number; y: number };
  const first = pts[0] as { x: number; y: number };
  return { line, area: `${line}L${r(last.x)} ${height}L${r(first.x)} ${height}Z`, last };
}

export function Sparkline({ values, label, unit, capacity = 60, width = 140, height = 32, className, live = false }: SparklineProps) {
  const group = useRef<SVGGElement>(null);
  const count = values.length;
  useLayoutEffect(() => {
    // One step to the left per new sample once the strip is full; before that the line simply grows.
    if (motionReduced() || count < capacity || !group.current || typeof group.current.animate !== 'function') return;
    const step = width / Math.max(1, capacity - 1);
    group.current.animate([{ transform: `translateX(${step}px)` }, { transform: 'translateX(0)' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }, [count, capacity, width, values]);
  const path = sparkPath(values, capacity, width, height, 3);
  if (!path) return null;
  const newest = values[values.length - 1] as number;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cn('block max-w-full overflow-hidden', className)} role="img" aria-label={`${label}${unit ? `: ${newest} ${unit}` : ''}`} data-sparkline="">
      <g ref={group}>
        <path d={path.area} fill="var(--ink-3)" opacity="0.14" />
        <path d={path.line} fill="none" stroke="var(--ink-2)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        {live ? <circle cx={path.last.x} cy={path.last.y} r="2.5" fill="var(--ink-1)" /> : null}
      </g>
    </svg>
  );
}
