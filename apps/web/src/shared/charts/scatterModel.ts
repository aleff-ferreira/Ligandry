// The arithmetic of the scatter plots (UX_SPEC 6.3): axis extents with room to breathe, the nearest point under a
// pointer (a 24 px target whatever the dot size), the neighbour an arrow key moves to, and the 2D bins that stand in for
// the points above the point limit. Pure.

export interface ScatterPoint {
  id: string;
  x: number;
  y: number;
  /** A name for the tooltip and the screen reader (the molecule). */
  label?: string;
}

/** Points above this count are drawn as a density grid, not as dots (the server does the same above 20,000). */
export const DOT_LIMIT = 1500;
/** Above this many dots the markers shrink so the cloud stays readable. */
export const SMALL_DOT_ABOVE = 150;
/** Keyboard navigation needs one DOM node per point; above this count the table twin is the way in. */
export const KEYBOARD_LIMIT = 400;

export function extent(values: readonly number[], pad = 0.06): [number, number] {
  if (values.length === 0) return [0, 1];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const room = (hi - lo) * pad;
  return [lo - room, hi + room];
}

/** The point nearest to (px, py) within `radius` pixels, in screen space. */
export function nearestPoint<T extends { sx: number; sy: number }>(points: readonly T[], px: number, py: number, radius = 24): T | null {
  let best: T | null = null;
  let bestD = radius * radius;
  for (const p of points) {
    const d = (p.sx - px) ** 2 + (p.sy - py) ** 2;
    if (d <= bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

export type Heading = 'left' | 'right' | 'up' | 'down';

/**
 * The point an arrow key moves to from `from`: the nearest one lying in that direction (a 90 degree cone), by screen
 * distance; the same point when there is none. Screen y grows downward, so `up` means a smaller `sy`.
 */
export function neighbour<T extends { id: string; sx: number; sy: number }>(points: readonly T[], from: T, heading: Heading): T {
  let best: T | null = null;
  let bestScore = Infinity;
  for (const p of points) {
    if (p.id === from.id) continue;
    const dx = p.sx - from.sx;
    const dy = p.sy - from.sy;
    const along = heading === 'right' ? dx : heading === 'left' ? -dx : heading === 'down' ? dy : -dy;
    const across = heading === 'left' || heading === 'right' ? Math.abs(dy) : Math.abs(dx);
    if (along <= 0 || across > along * 1.2 + 1) continue;
    const score = along * along + 2 * across * across;
    if (score < bestScore) {
      best = p;
      bestScore = score;
    }
  }
  return best ?? from;
}

export interface DensityCell {
  col: number;
  row: number;
  count: number;
}

/** 2D bins of the points over `[x0,x1] x [y0,y1]` in `cols x rows` cells; empty cells are left out. */
export function densityGrid(points: readonly { x: number; y: number }[], x0: number, x1: number, y0: number, y1: number, cols: number, rows: number): { cells: DensityCell[]; max: number } {
  const counts = new Map<number, number>();
  for (const p of points) {
    const col = Math.min(cols - 1, Math.max(0, Math.floor(((p.x - x0) / (x1 - x0 || 1)) * cols)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(((p.y - y0) / (y1 - y0 || 1)) * rows)));
    const key = row * cols + col;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let max = 0;
  const cells: DensityCell[] = [];
  counts.forEach((count, key) => {
    max = Math.max(max, count);
    cells.push({ col: key % cols, row: Math.floor(key / cols), count });
  });
  return { cells, max };
}

/** The line y = mean(y) + slope * (x - mean(x)) through the centroid of the points: a plot aid that shows a given slope, not a fit. */
export function lineThroughCentroid(points: readonly { x: number; y: number }[], slope: number): { slope: number; intercept: number } | null {
  if (points.length === 0) return null;
  const mx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const my = points.reduce((s, p) => s + p.y, 0) / points.length;
  return { slope, intercept: my - slope * mx };
}

/** The decimals needed to print every value exactly, at most `max`: whole ranks print whole, -8.4 prints with one. */
export function valueDecimals(values: readonly number[], max = 2): number {
  let out = 0;
  for (const v of values) {
    for (let d = out; d <= max; d++) {
      const scaled = v * 10 ** d;
      if (Math.abs(scaled - Math.round(scaled)) < 1e-9) {
        out = d;
        break;
      }
      if (d === max) out = max;
    }
  }
  return out;
}
