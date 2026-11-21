// The layout and the words of the score landscape, as pure functions (UX_SPEC 6.3, 8.10). The component draws what
// these return; nothing here touches the DOM.
import { formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { binsFromEdges, binsFromStarts, rangeCount, totalCount, type Bins } from './histogram';
import { niceTicks, stepDecimals } from './scales';

export type Direction = 'lower_better' | 'higher_better';

export interface LandscapeSeries {
  /** API id (`autodock-gpu`) or token key (`ad`). */
  engine: string;
  /** What is scored (`Estimated free energy of binding`); shown beside the engine name. */
  scoreName?: string;
  edges: number[];
  counts: number[];
  unit: string;
  direction: Direction;
  /** The control molecule's score for this engine, drawn as a labelled line. */
  control?: number | null;
  /** The control's seed-to-seed spread, drawn as a band behind the line when the server measured it. */
  controlBand?: { low: number; high: number } | null;
}

export interface LaneGeometry {
  padL: number;
  padR: number;
  plotW: number;
  plotH: number;
  /** The band above the plot where the control label sits. */
  topBand: number;
  /** Tick labels and the unit row under the baseline. */
  axisBand: number;
  height: number;
}

/** Lane sizes for a container width: the filter lane is tall, the others are small multiples; phones lose side padding. */
export function laneGeometry(width: number, primary: boolean): LaneGeometry {
  const padL = width < 480 ? 34 : 46;
  const padR = width < 480 ? 10 : 16;
  const plotW = Math.max(120, width - padL - padR);
  const plotH = primary ? Math.round(Math.min(210, Math.max(128, plotW * 0.26))) : Math.round(Math.min(110, Math.max(72, plotW * 0.12)));
  const topBand = 22;
  const axisBand = 40;
  return { padL, padR, plotW, plotH, topBand, axisBand, height: topBand + plotH + axisBand };
}

/** The bins of a series, or null when its numbers are not a histogram (it is then not drawn, never repaired). */
export function seriesBins(series: Pick<LandscapeSeries, 'edges' | 'counts'>): Bins | null {
  return binsFromEdges(series.edges, series.counts);
}

/** Series from the summary's start-of-bin form (`{ bins, counts }`). */
export function seriesFromStarts(base: Omit<LandscapeSeries, 'edges' | 'counts'>, starts: unknown, counts: unknown): LandscapeSeries | null {
  const bins = binsFromStarts(starts, counts);
  return bins ? { ...base, edges: bins.edges, counts: bins.counts } : null;
}

/**
 * How many decimals the bin edges read with: one at least (scores read `−8.0`); exact for round widths (two for 0.25);
 * for the uneven edges of equal-width bins over a data range (the service sends 30 of them) two decimals, three when a
 * bin is narrower than 0.02, so `−8.87 to −8.73` and not `−8.8667 to −8.7333`.
 */
export function edgeDecimals(bins: Bins): number {
  const widths = bins.edges.slice(1).map((e, i) => e - (bins.edges[i] as number));
  const w = Math.min(...widths);
  const exact = stepDecimals(Math.round(w * 1e6) / 1e6);
  if (exact <= 2) return Math.max(1, exact);
  return w >= 0.02 ? 2 : 3;
}

/** The x ticks of a lane: nice numbers inside the domain, fewer on a narrow chart. */
export function xTicks(domain: readonly [number, number], plotW: number): number[] {
  const count = Math.max(3, Math.min(9, Math.floor(plotW / 72)));
  return niceTicks(domain[0], domain[1], count);
}

export interface Range {
  min: number | null;
  max: number | null;
}

export const hasRange = (r: Range): boolean => r.min !== null || r.max !== null;

export function sameRange(a: Range, b: Range): boolean {
  return a.min === b.min && a.max === b.max;
}

/** `−9.0 to −6.5 kcal/mol`, `from −9.0 kcal/mol`, `up to −6.5 kcal/mol`. */
export function rangeText(range: Range, unit: string, decimals: number): string {
  const min = range.min === null ? null : formatDecimal(range.min, decimals);
  const max = range.max === null ? null : formatDecimal(range.max, decimals);
  if (min !== null && max !== null) return copy('results.chart.range_to', { min, max, unit }).trim();
  if (min !== null) return copy('results.chart.range_from', { min, unit }).trim();
  if (max !== null) return copy('results.chart.range_upto', { max, unit }).trim();
  return '';
}

/** `−8.0 to −7.0 kcal/mol` for one bin. */
export function binText(bins: Bins, index: number, unit: string, decimals: number): string {
  return rangeText({ min: bins.edges[index] as number, max: bins.edges[index + 1] as number }, unit, decimals);
}

export interface LiveCount {
  tone: 'idle' | 'selected' | 'empty';
  text: string;
  count: number;
  exact: boolean;
}

/**
 * The live preview under the chart: how many molecules the range selects, said the same way while dragging, typing or
 * nudging. `exact` is the page's own count (and the population it counts in) when it holds every row; otherwise the
 * bins give it (and say "about" when the range does not sit on bin edges).
 */
export function liveCount(bins: Bins, range: Range, unit: string, exact: { count: number; total: number } | null): LiveCount {
  const total = exact ? exact.total : totalCount(bins);
  const decimals = edgeDecimals(bins);
  if (!hasRange(range)) {
    return { tone: 'idle', text: copy('results.chart.live_all', { total: formatCount(total) }), count: total, exact: true };
  }
  const fromBins = rangeCount(bins, range.min, range.max);
  const count = exact ? exact.count : fromBins.count;
  const isExact = exact !== null || fromBins.exact;
  const span = rangeText(range, unit, decimals);
  if (count === 0) return { tone: 'empty', text: copy('results.chart.live_none', { range: span }), count, exact: isExact };
  const params = { count: formatCount(count), total: formatCount(total), range: span };
  const text = isExact ? copy('results.chart.live_range', params) : copy('results.chart.live_range_about', params);
  return { tone: 'selected', text, count, exact: isExact };
}
