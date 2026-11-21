// The histogram model of the score landscape (UX_SPEC 6.3): bins as the server sends them, the arithmetic of a brush
// over them, and nothing invented. A malformed histogram is `null`, never a guess.

export interface Bins {
  /** `counts.length + 1` ascending edges. */
  edges: number[];
  counts: number[];
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Bins from the contract's `edges` form (`GET /api/runs/{id}/results/aggregates`). */
export function binsFromEdges(edges: unknown, counts: unknown): Bins | null {
  if (!Array.isArray(edges) || !Array.isArray(counts)) return null;
  if (counts.length === 0 || edges.length !== counts.length + 1) return null;
  if (!edges.every(finite) || !counts.every((c) => finite(c) && c >= 0)) return null;
  for (let i = 1; i < edges.length; i++) if (!((edges[i] as number) > (edges[i - 1] as number))) return null;
  return { edges: edges as number[], counts: counts as number[] };
}

/** Bins from the summary's `bins` (the start of each bin) and `counts`; the last bin is as wide as the one before it. */
export function binsFromStarts(starts: unknown, counts: unknown): Bins | null {
  if (!Array.isArray(starts) || !Array.isArray(counts) || starts.length === 0 || starts.length !== counts.length) return null;
  if (!starts.every(finite) || !counts.every((c) => finite(c) && c >= 0)) return null;
  const s = starts as number[];
  const width = s.length > 1 ? (s[s.length - 1]! - s[0]!) / (s.length - 1) || 1 : 1;
  const edges = [...s, s[s.length - 1]! + Math.abs(width)];
  return binsFromEdges(edges, counts);
}

export const totalCount = (bins: Bins): number => bins.counts.reduce((a, b) => a + b, 0);

export const domainOf = (bins: Bins): [number, number] => [bins.edges[0] as number, bins.edges[bins.edges.length - 1] as number];

/** The bin that contains `value`; the top edge belongs to the last bin; -1 when outside. */
export function binIndexAt(bins: Bins, value: number): number {
  const [lo, hi] = domainOf(bins);
  if (!(value >= lo && value <= hi)) return -1;
  let a = 0;
  let b = bins.counts.length - 1;
  while (a < b) {
    const mid = (a + b + 1) >> 1;
    if (value >= (bins.edges[mid] as number)) a = mid;
    else b = mid - 1;
  }
  return a;
}

/** The edge nearest to `value`. */
export function nearestEdge(bins: Bins, value: number): number {
  let best = bins.edges[0] as number;
  for (const e of bins.edges) if (Math.abs(e - value) < Math.abs(best - value)) best = e;
  return best;
}

/** The index of the edge nearest to `value`. */
export function nearestEdgeIndex(bins: Bins, value: number): number {
  let best = 0;
  bins.edges.forEach((e, i) => {
    if (Math.abs(e - value) < Math.abs((bins.edges[best] as number) - value)) best = i;
  });
  return best;
}

const EPS = 1e-9;
const onEdge = (bins: Bins, v: number): boolean => bins.edges.some((e) => Math.abs(e - v) <= EPS * Math.max(1, Math.abs(e)));

export interface RangeCount {
  count: number;
  /** True when both ends sit on bin edges, so the count is a sum of whole bins. Otherwise it counts the bins whose middle is inside. */
  exact: boolean;
}

/** Molecules in [lo, hi] from the bins alone. `null` ends mean open. */
export function rangeCount(bins: Bins, lo: number | null, hi: number | null): RangeCount {
  const a = lo ?? (bins.edges[0] as number);
  const b = hi ?? (bins.edges[bins.edges.length - 1] as number);
  let count = 0;
  bins.counts.forEach((c, i) => {
    const mid = ((bins.edges[i] as number) + (bins.edges[i + 1] as number)) / 2;
    if (mid >= a - EPS && mid <= b + EPS) count += c;
  });
  const exact = (lo === null || onEdge(bins, lo)) && (hi === null || onEdge(bins, hi));
  return { count, exact };
}

/** A brush from edge index `i` to edge index `j` (either order) as a numeric range. */
export function rangeBetweenEdges(bins: Bins, i: number, j: number): [number, number] {
  const a = Math.max(0, Math.min(bins.edges.length - 1, Math.min(i, j)));
  const b = Math.max(0, Math.min(bins.edges.length - 1, Math.max(i, j)));
  return [bins.edges[a] as number, bins.edges[b] as number];
}

/**
 * Moves one end of a range by `steps` bins (keyboard nudging of a brush handle). Open ends start at the domain end.
 * The ends never cross: the moved end stops one bin short of the other.
 */
export function nudgeEdge(bins: Bins, range: { min: number | null; max: number | null }, which: 'min' | 'max', steps: number): { min: number; max: number } {
  const last = bins.edges.length - 1;
  const lo = nearestEdgeIndex(bins, range.min ?? (bins.edges[0] as number));
  const hi = nearestEdgeIndex(bins, range.max ?? (bins.edges[last] as number));
  if (which === 'min') {
    const next = Math.max(0, Math.min(hi - 1, lo + steps));
    return { min: bins.edges[next] as number, max: bins.edges[hi] as number };
  }
  const next = Math.min(last, Math.max(lo + 1, hi + steps));
  return { min: bins.edges[lo] as number, max: bins.edges[next] as number };
}
