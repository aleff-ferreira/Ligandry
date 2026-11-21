// The aggregates parser: the one shape of API_CONTRACT 8.10, and everything that is not it.
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { AGGREGATE_CHARTS, AGGREGATE_TOP_N, parseAggregates, resultAggregatesQuery } from './aggregates';
import service from './fixtures/service.json';
import serviceBinned from './fixtures/service-binned.json';

const DOC = {
  engines: ['autodock-gpu', 'gnina'],
  n: 12,
  top_n: 20,
  row_cap: 20000,
  distribution: {
    'autodock-gpu': { edges: [-9, -8, -7], counts: [2, 3], n: 5, unit: 'kcal/mol', direction: 'lower_better', control: -7.5, control_band: { low: -8, high: -7 } },
    gnina: { edges: [3, 4], counts: [5], n: 5, unit: null, direction: 'higher_better', control: null, control_band: null },
  },
  size: {
    'autodock-gpu': { n: 3, points: [[5, -8.4], [4, -7.9], [0, -4.1]], names: ['a', 'b', 'c'], bins2d: null, slope_per_bond: { value: 0.2983, basis: 'the torsional coefficient of the scoring function' } },
    gnina: { n: 0, points: null, names: null, bins2d: { counts: [[1]] }, slope_per_bond: null },
  },
  agreement: [{ x: 'autodock-gpu', y: 'gnina', n: 3, spearman: 0.5, rank_points: [[1, 2], [2, 1], [3, 3]], names: ['a', 'b', 'c'], bins2d: null }],
  matrix: { engines: ['autodock-gpu', 'gnina'], spearman: [[1, 0.5], [0.5, 1]], n: [[5, 3], [3, 5]] },
  overlap: { n: 20, sets: { 'autodock-gpu&gnina': 4, 'autodock-gpu': 16 }, members: { 'autodock-gpu&gnina': ['a', 'b', 'c', 'd'], 'autodock-gpu': ['e'] } },
  profile: {},
  stability: null,
};

afterEach(() => vi.restoreAllMocks());

describe('parseAggregates', () => {
  it('reads every section of the shape', () => {
    const d = parseAggregates(DOC)!;
    expect(d.engines).toEqual(['autodock-gpu', 'gnina']);
    expect(d.distributions.map((x) => x.engine)).toEqual(['autodock-gpu', 'gnina']);
    expect(d.distributions[0]).toMatchObject({ n: 5, unit: 'kcal/mol', direction: 'lower_better', control: -7.5, band: { low: -8, high: -7 } });
    expect(d.distributions[1]).toMatchObject({ unit: null, direction: 'higher_better', control: null, band: null });
    expect(d.size[0]).toMatchObject({ engine: 'autodock-gpu', n: 3, named: true, binned: false, slope: { value: 0.2983, basis: 'the torsional coefficient of the scoring function' } });
    expect(d.size[0]!.points).toEqual([
      { x: 5, y: -8.4, name: 'a' },
      { x: 4, y: -7.9, name: 'b' },
      { x: 0, y: -4.1, name: 'c' },
    ]);
    expect(d.agreement[0]).toMatchObject({ x: 'autodock-gpu', y: 'gnina', n: 3, spearman: 0.5, named: true });
    expect(d.agreement[0]!.points![2]).toEqual({ x: 3, y: 3, name: 'c' });
    expect(d.matrix!.spearman[0]![1]).toBe(0.5);
    expect(d.matrix!.n[1]![1]).toBe(5);
    expect(d.overlap).toEqual({ n: 20, sets: { 'autodock-gpu&gnina': 4, 'autodock-gpu': 16 }, members: { 'autodock-gpu&gnina': ['a', 'b', 'c', 'd'], 'autodock-gpu': ['e'] } });
  });

  it('says when the server sent bins instead of points', () => {
    const d = parseAggregates(DOC)!;
    expect(d.size[1]).toMatchObject({ points: null, binned: true, named: false });
    const a = parseAggregates({ agreement: [{ x: 'a', y: 'b', n: 90000, spearman: 0.4, rank_points: null, names: null, bins2d: { counts: [[1]] } }] })!;
    expect(a.agreement[0]).toMatchObject({ points: null, binned: true });
  });

  it('knows when there are no names, and never pairs a dot with a name that does not line up', () => {
    const noNames = parseAggregates({ ...DOC, size: { 'autodock-gpu': { ...DOC.size['autodock-gpu'], names: null } } })!;
    expect(noNames.size[0]).toMatchObject({ named: false });
    expect(noNames.size[0]!.points!.every((p) => p.name === null)).toBe(true);
    const short = parseAggregates({ ...DOC, agreement: [{ ...DOC.agreement[0], names: ['a', 'b'] }] })!;
    expect(short.agreement[0]).toMatchObject({ named: false });
    expect(short.agreement[0]!.points!.every((p) => p.name === null)).toBe(true);
    const wrongType = parseAggregates({ ...DOC, agreement: [{ ...DOC.agreement[0], names: ['a', 2, 'c'] }] })!;
    expect(wrongType.agreement[0]!.named).toBe(false);
  });

  it('draws nothing it cannot read, and never repairs it', () => {
    expect(parseAggregates(null)).toBeNull();
    expect(parseAggregates([])).toBeNull();
    expect(parseAggregates({})).toBeNull();
    // A histogram whose edges do not match its counts is dropped; the rest of the document survives.
    const bad = parseAggregates({ ...DOC, distribution: { a: { edges: [1, 2], counts: [1, 2], n: 3 }, 'autodock-gpu': DOC.distribution['autodock-gpu'] } })!;
    expect(bad.distributions.map((d) => d.engine)).toEqual(['autodock-gpu']);
    // A matrix that is not square, or whose counts are not, is not drawn.
    expect(parseAggregates({ matrix: { engines: ['a', 'b'], spearman: [[1]], n: [[1, 1], [1, 1]] } })).toBeNull();
    expect(parseAggregates({ matrix: { engines: ['a', 'b'], spearman: [[1, 0.1], [0.1, 1]], n: [[1, 1]] } })).toBeNull();
    expect(parseAggregates({ matrix: { engines: ['a', 'b'], spearman: [[1, 'x'], [0.1, 1]], n: [[1, 1], [1, 1]] } })).toBeNull();
    // Points that are not pairs of numbers drop the whole engine, not the one point.
    const triple = parseAggregates({ ...DOC, size: { 'autodock-gpu': { ...DOC.size['autodock-gpu'], points: [[1, 2, 3]] } } })!;
    expect(triple.size).toEqual([]);
    const nan = parseAggregates({ ...DOC, agreement: [{ ...DOC.agreement[0], rank_points: [[1, Number.NaN]] }] })!;
    expect(nan.agreement).toEqual([]);
    // An overlap with a negative count is not a count.
    expect(parseAggregates({ overlap: { n: 20, sets: { a: -1 }, members: {} } })).toBeNull();
    // A slope without its basis is not shown: a bare number breaks L3.
    const bare = parseAggregates({ ...DOC, size: { 'autodock-gpu': { ...DOC.size['autodock-gpu'], slope_per_bond: { value: 0.3 } } } })!;
    expect(bare.size[0]!.slope).toBeNull();
  });

  it('keeps the counts of an overlap when its names are malformed, and says it has none', () => {
    const d = parseAggregates({ ...DOC, overlap: { n: 20, sets: { a: 1 }, members: { a: [1, 2] } } })!;
    expect(d.overlap).toEqual({ n: 20, sets: { a: 1 }, members: null });
  });

  it('does not read the old service shape: there is one shape', () => {
    const legacy = {
      engines: ['autodock-gpu', 'gnina'],
      n: 6,
      top_n: 20,
      histograms: { 'autodock-gpu': { edges: [-9, -8, -7], counts: [2, 3], n: 5, unit: 'kcal/mol', direction: 'lower_better', control: -7.5 } },
      free_bonds: { 'autodock-gpu': { points: [[1, 2]], n: 1, reference_slope_kcal_per_bond: { value: 0.2983, basis: 'x' } } },
      agreement: { 'autodock-gpu|gnina': { points: [{ ligand: 'a', x: 1, y: 2 }], n: 1 } },
      spearman: { 'autodock-gpu|gnina': -0.4 },
      overlap: { in_all: ['a', 'b'], only: { 'autodock-gpu': ['c'] }, sizes: { 'autodock-gpu': 3 } },
    };
    expect(parseAggregates(legacy)).toBeNull();
  });
});

// What the real Python service sent for tests/test_aggregates.py's table (docs/design/charts/make_service_fixtures.py records it).
describe('the service output the parser is written for', () => {
  it('is read in full: every section, the names, the units and the basis of the slope', () => {
    const d = parseAggregates(service)!;
    expect(d.engines).toEqual(['autodock-gpu', 'gnina']);
    expect(d.n).toBe(6);
    expect(d.distributions.map((x) => [x.engine, x.n, x.unit, x.direction])).toEqual([
      ['autodock-gpu', 6, 'kcal/mol', 'lower_better'],
      ['gnina', 6, expect.anything(), expect.anything()],
    ]);
    expect(d.distributions[0]!.control).toBe(-7.5);
    expect(d.distributions[0]!.band).toBeNull();
    expect(d.size.map((x) => [x.engine, x.n, x.named, x.binned])).toEqual([['autodock-gpu', 6, true, false], ['gnina', 6, true, false]]);
    expect(d.size[0]!.points![0]).toEqual({ x: 1, y: -9, name: 'a' });
    expect(d.size[0]!.slope).toMatchObject({ value: 0.2983 });
    expect(d.size[0]!.slope!.basis).toContain('0.2983');
    expect(d.size[1]!.slope).toBeNull();
    expect(d.agreement).toHaveLength(1);
    expect(d.agreement[0]).toMatchObject({ x: 'autodock-gpu', y: 'gnina', n: 6, named: true, binned: false });
    expect(d.agreement[0]!.points!.map((p) => p.name)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(d.matrix!.spearman[0]![1]).toBe(d.matrix!.spearman[1]![0]);
    expect(d.matrix!.spearman[0]![1]).toBe(d.agreement[0]!.spearman);
    expect(d.overlap).toEqual({ n: 3, sets: { 'autodock-gpu': 2, 'autodock-gpu&gnina': 1, gnina: 2 }, members: { 'autodock-gpu': ['a', 'b'], 'autodock-gpu&gnina': ['c'], gnina: ['e', 'f'] } });
  });

  it('keeps the numbers and says "bins" when the service lowered its row cap', () => {
    const d = parseAggregates(serviceBinned)!;
    expect(d.distributions).toHaveLength(2);
    expect(d.size.map((x) => [x.points, x.binned, x.named])).toEqual([[null, true, false], [null, true, false]]);
    expect(d.agreement[0]).toMatchObject({ points: null, binned: true, named: false, n: 6 });
    expect(d.matrix).not.toBeNull();
    expect(d.overlap!.members).not.toBeNull();
  });
});

describe('resultAggregatesQuery', () => {
  it('asks for the sections the charts draw and the top N, and parses the answer', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({ data: DOC, error: undefined, response: new Response(null, { status: 200 }) } as never);
    const qc = new QueryClient();
    const doc = await qc.fetchQuery(resultAggregatesQuery('run-1'));
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]![0]).toBe('/api/runs/{id}/results/aggregates');
    expect(get.mock.calls[0]![1]).toMatchObject({ params: { path: { id: 'run-1' }, query: { charts: AGGREGATE_CHARTS, top_n: AGGREGATE_TOP_N } } });
    expect(AGGREGATE_CHARTS.split(',')).toEqual(['distribution', 'size', 'agreement', 'matrix', 'overlap']);
    expect(doc!.distributions).toHaveLength(2);
  });
});
