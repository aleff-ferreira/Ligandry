// The server's chart numbers (`GET /api/runs/{id}/results/aggregates`, API_CONTRACT 8.10), read defensively. There is one
// shape: `distribution`, `size`, `agreement[]`, `matrix` and `overlap` (with the molecule names beside the numbers).
// Anything that does not have that shape is not drawn and never repaired: a histogram whose edges and counts disagree,
// a matrix that is not square, points that are not pairs of numbers. A chart the server did not send does not exist.
import { queryOptions } from '@tanstack/react-query';
import { api, keys, unwrap } from '../api';
import { binsFromEdges } from './histogram';
import type { Direction } from './landscapeModel';

/** One point of a scatter, with the name of its molecule when the server sent names. */
export interface NamedPoint {
  x: number;
  y: number;
  name: string | null;
}

export interface DistributionDoc {
  engine: string;
  edges: number[];
  counts: number[];
  /** Molecules in the histogram. */
  n: number;
  control: number | null;
  /** The control's seed-to-seed spread, when the server measured it. */
  band: { low: number; high: number } | null;
  unit: string | null;
  direction: Direction | null;
}

/** Score against free bonds for one engine. */
export interface SizeDoc {
  engine: string;
  n: number;
  /** `x` is the free bonds, `y` the score. Null when the server sent 2D bins instead (above the row cap). */
  points: NamedPoint[] | null;
  /** Whether every point carries the name of its molecule. Without names a dot cannot be matched to a table row. */
  named: boolean;
  binned: boolean;
  /** The reference slope the scoring function adds per free bond, with what it rests on (L3: a bare number is not shown). */
  slope: { value: number; basis: string } | null;
}

export interface AgreementDoc {
  x: string;
  y: string;
  n: number;
  spearman: number | null;
  /** `x` and `y` are the ranks in the two engines, 1 being the best. */
  points: NamedPoint[] | null;
  named: boolean;
  /** True when the server sent 2D bins instead of points (above the row cap); the page says so and draws no dots. */
  binned: boolean;
}

export interface MatrixDoc {
  engines: string[];
  spearman: (number | null)[][];
  n: number[][];
}

export interface OverlapDoc {
  /** The `top_n` the server used. */
  n: number;
  /** Engine ids sorted and joined with `&` -> molecules in exactly that combination of the engines' best lists. */
  sets: Record<string, number>;
  /** The same keys, the molecule names; null when the server sent none. */
  members: Record<string, string[]> | null;
}

export interface AggregatesDoc {
  engines: string[];
  n: number | null;
  distributions: DistributionDoc[];
  size: SizeDoc[];
  agreement: AgreementDoc[];
  matrix: MatrixDoc | null;
  overlap: OverlapDoc | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const direction = (v: unknown): Direction | null => (v === 'lower_better' || v === 'higher_better' ? v : null);

/** `[[x, y], ...]` read strictly (every entry a pair of finite numbers) with the names beside it, when they line up. */
function readPairs(raw: unknown, names: unknown): { points: NamedPoint[]; named: boolean } | 'bad' {
  if (!Array.isArray(raw)) return 'bad';
  const aligned = Array.isArray(names) && names.length === raw.length && names.every((n) => typeof n === 'string');
  const points: NamedPoint[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (!Array.isArray(p) || p.length !== 2 || num(p[0]) === null || num(p[1]) === null) return 'bad';
    points.push({ x: p[0] as number, y: p[1] as number, name: aligned ? ((names as string[])[i] as string) : null });
  }
  return { points, named: aligned && points.length > 0 };
}

function parseDistributions(raw: Record<string, unknown>): DistributionDoc[] {
  if (!isRecord(raw.distribution)) return [];
  const out: DistributionDoc[] = [];
  for (const [engine, value] of Object.entries(raw.distribution)) {
    if (!isRecord(value) || !binsFromEdges(value.edges, value.counts)) continue;
    const band = isRecord(value.control_band) && num(value.control_band.low) !== null && num(value.control_band.high) !== null ? { low: value.control_band.low as number, high: value.control_band.high as number } : null;
    out.push({
      engine,
      edges: value.edges as number[],
      counts: value.counts as number[],
      n: num(value.n) ?? (value.counts as number[]).reduce((a, b) => a + b, 0),
      control: num(value.control),
      band,
      unit: typeof value.unit === 'string' ? value.unit : null,
      direction: direction(value.direction),
    });
  }
  return out;
}

function parseSize(raw: Record<string, unknown>): SizeDoc[] {
  if (!isRecord(raw.size)) return [];
  const out: SizeDoc[] = [];
  for (const [engine, value] of Object.entries(raw.size)) {
    if (!isRecord(value)) continue;
    const read = value.points === null || value.points === undefined ? null : readPairs(value.points, value.names);
    if (read === 'bad') continue;
    const slope = isRecord(value.slope_per_bond) && num(value.slope_per_bond.value) !== null && typeof value.slope_per_bond.basis === 'string' ? { value: value.slope_per_bond.value as number, basis: value.slope_per_bond.basis } : null;
    out.push({ engine, n: num(value.n) ?? read?.points.length ?? 0, points: read?.points ?? null, named: read?.named ?? false, binned: read === null && isRecord(value.bins2d), slope });
  }
  return out;
}

function parseAgreement(raw: Record<string, unknown>): AgreementDoc[] {
  if (!Array.isArray(raw.agreement)) return [];
  const out: AgreementDoc[] = [];
  for (const item of raw.agreement) {
    if (!isRecord(item) || typeof item.x !== 'string' || typeof item.y !== 'string') continue;
    const read = item.rank_points === null || item.rank_points === undefined ? null : readPairs(item.rank_points, item.names);
    if (read === 'bad') continue;
    out.push({ x: item.x, y: item.y, n: num(item.n) ?? read?.points.length ?? 0, spearman: num(item.spearman), points: read?.points ?? null, named: read?.named ?? false, binned: read === null && isRecord(item.bins2d) });
  }
  return out;
}

/** A square matrix of `size x size`, every cell read by `cell`; null when it is not square or a cell is not what it should be. */
function square<T>(raw: unknown, size: number, cell: (v: unknown) => T | undefined): T[][] | null {
  if (!Array.isArray(raw) || raw.length !== size) return null;
  const rows: T[][] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length !== size) return null;
    const cells = row.map(cell);
    if (cells.some((c) => c === undefined)) return null;
    rows.push(cells as T[]);
  }
  return rows;
}

function parseMatrix(raw: Record<string, unknown>): MatrixDoc | null {
  const m = raw.matrix;
  if (!isRecord(m) || !Array.isArray(m.engines) || m.engines.length === 0 || !m.engines.every((e) => typeof e === 'string')) return null;
  const size = m.engines.length;
  const spearman = square<number | null>(m.spearman, size, (v) => (v === null ? null : (num(v) ?? undefined)));
  const n = square<number>(m.n, size, (v) => num(v) ?? undefined);
  return spearman && n ? { engines: m.engines as string[], spearman, n } : null;
}

function parseOverlap(raw: Record<string, unknown>): OverlapDoc | null {
  const o = raw.overlap;
  if (!isRecord(o) || !isRecord(o.sets) || num(o.n) === null) return null;
  const sets: Record<string, number> = {};
  for (const [key, count] of Object.entries(o.sets)) {
    if (num(count) === null || (count as number) < 0) return null;
    sets[key] = count as number;
  }
  let members: Record<string, string[]> | null = null;
  if (isRecord(o.members)) {
    const read: Record<string, string[]> = {};
    for (const [key, names] of Object.entries(o.members)) {
      if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) return { n: o.n as number, sets, members: null };
      read[key] = names as string[];
    }
    members = read;
  }
  return { n: o.n as number, sets, members };
}

/** The chart numbers of a run, or null when the answer is not an aggregates document at all. */
export function parseAggregates(raw: unknown): AggregatesDoc | null {
  if (!isRecord(raw)) return null;
  const doc: AggregatesDoc = {
    engines: Array.isArray(raw.engines) ? raw.engines.filter((e): e is string => typeof e === 'string') : [],
    n: num(raw.n),
    distributions: parseDistributions(raw),
    size: parseSize(raw),
    agreement: parseAgreement(raw),
    matrix: parseMatrix(raw),
    overlap: parseOverlap(raw),
  };
  const any = doc.distributions.length > 0 || doc.size.length > 0 || doc.agreement.length > 0 || doc.matrix !== null || doc.overlap !== null;
  return any ? doc : null;
}

/** The sections the charts draw (`profile` and `stability` are reserved and empty today), and how many of each engine's best the overlap counts. */
export const AGGREGATE_CHARTS = 'distribution,size,agreement,matrix,overlap';
export const AGGREGATE_TOP_N = 20;

/**
 * The chart numbers of a run. Not retried and never an error panel: a server without them (an older one, a run that
 * has no results yet) simply has no extra charts, and the page falls back to what it already holds.
 */
export const resultAggregatesQuery = (id: string) =>
  queryOptions({
    queryKey: [...keys.all, 'runs', id, 'results', 'aggregates'] as const,
    queryFn: async () =>
      parseAggregates(unwrap(await api.GET('/api/runs/{id}/results/aggregates', { params: { path: { id }, query: { charts: AGGREGATE_CHARTS, top_n: AGGREGATE_TOP_N } } }))),
    staleTime: 5_000,
    retry: false,
  });
