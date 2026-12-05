// F019: the live panel keeps the best few molecules of each engine as scores arrive, not every score of the screen.
import { describe, expect, it } from 'vitest';
import { LIVE_TOP_K, addLiveHits, hitsFromResultRows, type LiveHitsByEngine, type LiveScoredHit } from './liveHits';

describe('hitsFromResultRows', () => {
  const figure = { state: 'value', value: -8.2, unit: 'kcal/mol', direction: 'lower_better', basis: 'autodock-gpu', label: 'dG' };
  const row = (ligand: string, cell: unknown) => ({ ligand, engines: { 'autodock-gpu': cell } });

  it('reads the scored molecules of one engine, with the figure the server drew them with', () => {
    const hits = hitsFromResultRows('autodock-gpu', [row('a', { status: 'done', score: figure, invalid: null })]);
    expect(hits).toEqual([{ ligand: 'a', engine: 'autodock-gpu', score: -8.2, direction: 'lower_better', unit: 'kcal/mol', label: 'dG', scoreFigure: figure }]);
  });

  it('leaves out a molecule that failed, is invalid, has no number, or was not docked by that engine', () => {
    const hits = hitsFromResultRows('autodock-gpu', [
      row('failed', { status: 'failed', score: figure }),
      row('invalid', { status: 'done', score: figure, invalid: 'ENGINE_DISAGREES' }),
      row('nonfinite', { status: 'done', score: { state: 'nonfinite', value: null } }),
      row('nocell', undefined),
      { ligand: 'other-engine', engines: { gnina: { status: 'done', score: figure } } },
      row('fine', { status: 'done', score: figure }),
    ]);
    expect(hits.map((h) => h.ligand)).toEqual(['fine']);
  });

  it('has nothing for an answer that is not a list of rows', () => {
    expect(hitsFromResultRows('autodock-gpu', undefined)).toEqual([]);
    expect(hitsFromResultRows('autodock-gpu', { rows: [] })).toEqual([]);
  });
});

const hit = (ligand: string, score: number, engine = 'autodock-gpu', direction: LiveScoredHit['direction'] = 'lower_better'): LiveScoredHit => ({
  ligand,
  engine,
  score,
  direction,
});

describe('addLiveHits', () => {
  it('keeps the best five of an engine, best first, whatever order the scores come in', () => {
    const scores: Array<[string, number]> = [['a', -4], ['b', -9], ['c', -7], ['d', -8], ['e', -6], ['f', -5], ['g', -10], ['h', -3]];
    const forward = addLiveHits({}, scores.map(([n, s]) => hit(n, s)));
    expect(forward['autodock-gpu']!.map((h) => h.ligand)).toEqual(['g', 'b', 'd', 'c', 'e']);
    // The same scores, one batch at a time, in the opposite order.
    let state: LiveHitsByEngine = {};
    for (const [n, s] of [...scores].reverse()) state = addLiveHits(state, [hit(n, s)]);
    expect(state['autodock-gpu']!.map((h) => h.ligand)).toEqual(['g', 'b', 'd', 'c', 'e']);
    expect(LIVE_TOP_K).toBe(5);
  });

  it('sorts a higher-is-better engine the other way and keeps each engine to itself', () => {
    const state = addLiveHits({}, [
      hit('gn_low', 0.41, 'gnina', 'higher_better'),
      hit('gn_top', 0.94, 'gnina', 'higher_better'),
      hit('ad_best', -10.4),
    ]);
    expect(state.gnina!.map((h) => h.ligand)).toEqual(['gn_top', 'gn_low']);
    expect(state['autodock-gpu']!.map((h) => h.ligand)).toEqual(['ad_best']);
  });

  it('lets a later score of the same molecule replace the earlier one, even when it is worse', () => {
    let state = addLiveHits({}, [hit('a', -9), hit('b', -8)]);
    state = addLiveHits(state, [hit('a', -2)]);
    expect(state['autodock-gpu']!.map((h) => [h.ligand, h.score])).toEqual([['b', -8], ['a', -2]]);
  });

  it('breaks a tie by name and does not hold the same molecule twice in one batch', () => {
    const state = addLiveHits({}, [hit('zz', -5), hit('aa', -5), hit('aa', -5)]);
    expect(state['autodock-gpu']!.map((h) => h.ligand)).toEqual(['aa', 'zz']);
  });

  it('does not copy the lists of engines the batch does not touch, and answers the same object for an empty batch', () => {
    const first = addLiveHits({}, [hit('a', -9, 'gnina', 'higher_better'), hit('b', -9)]);
    const next = addLiveHits(first, [hit('c', -3)]);
    expect(next.gnina).toBe(first.gnina);
    expect(addLiveHits(next, [])).toBe(next);
  });

  it('stays at five molecules per engine across 20,000 scores in batches of 50 (the whole panel state is 5 items)', () => {
    let state: LiveHitsByEngine = {};
    for (let batch = 0; batch < 400; batch++) {
      state = addLiveHits(state, Array.from({ length: 50 }, (_, i) => hit(`mol-${batch * 50 + i}`, -((batch * 50 + i) % 977) / 10)));
    }
    expect(state['autodock-gpu']).toHaveLength(5);
    expect(state['autodock-gpu']![0]!.score).toBeCloseTo(-97.6, 5);
  });
});
