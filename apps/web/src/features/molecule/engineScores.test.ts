// What the molecule page reads from an engine's cell of the molecule document (F168, F169, F171, F172). The fixtures are the JSON the real server
// sent for real runs (fixtures/real: AutoDock-GPU on a zinc protein, GNINA, Boltz-2, DynamicBind); a test that needs a state those runs did not
// reach (a score declared not valid, a top pose held by a TZ pseudo-atom) changes that one field of the real document and nothing else.
import { describe, expect, it } from 'vitest';
import type { Notice } from '../../shared/api';
import adgMolecule from './fixtures/real/adg.molecule.json';
import adgRun from './fixtures/real/adg.run.json';
import boltzMolecule from './fixtures/real/boltz2.molecule.json';
import dynamicbindMolecule from './fixtures/real/dynamicbind.molecule.json';
import gninaMolecule from './fixtures/real/gnina.molecule.json';
import { engineNotices, invalidOf, legacyScoreCards, naTzView, scoreCards, searchFacts, type EngineCell, type ScoreFigure } from './engineScores';

const cellOf = (doc: unknown, engine: string): EngineCell => (doc as { engines: Record<string, EngineCell> }).engines[engine] as EngineCell;
const adg = cellOf(adgMolecule, 'autodock-gpu');
const gnina = cellOf(gninaMolecule, 'gnina');
const runNotices = adgRun.notices as unknown as Notice[];
const LIGAND = adgMolecule.ligand;

describe('scoreCards: what each engine reported, named by what it is', () => {
  it('AutoDock-GPU: the free energy and the Ki derived from it, the Ki worded as an inhibition constant', () => {
    const cards = scoreCards('autodock-gpu', adg);
    expect(cards.map((c) => c.key)).toEqual(['score', 'ki_uM']);
    expect(cards[0]?.label).toBe('Estimated free energy of binding');
    expect(cards[0]?.figure.unit).toBe('kcal/mol');
    const ki = cards[1];
    expect(ki?.label).toBe('Derived inhibition constant (Ki)');
    expect(ki?.kind).toBe('ki');
    expect(ki?.isKi).toBe(true);
    expect(ki?.figure.value).toBeCloseTo(19.35, 1);
    expect(ki?.figure.unit).toBe('µM');
    expect(ki?.explainField).toBe('autodock-gpu.ki_uM');
  });

  it('F168: GNINA headline is the Vina-style affinity in kcal/mol, lower is stronger; CNNaffinity and CNNscore are cards of their own', () => {
    const cards = scoreCards('gnina', gnina);
    expect(cards.map((c) => c.key)).toEqual(['score', 'cnn_affinity', 'cnn_score', 'cnn_vs', 'cnn_variance']);
    const [headline, affinity, confidence] = cards;
    expect(headline?.label).toBe('Vina-style affinity (minimizedAffinity)');
    expect(headline?.figure).toMatchObject({ value: -10.62469, unit: 'kcal/mol', direction: 'lower_better' });
    expect(headline?.hint).toContain('lower is better');
    expect(headline?.hint).toContain("not always GNINA's top-ranked pose");
    // the neural quantities keep their own units and directions
    expect(affinity?.label).toBe('Neural affinity (CNNaffinity)');
    expect(affinity?.figure).toMatchObject({ unit: 'pK', direction: 'higher_better' });
    expect(affinity?.figure.value).toBeCloseTo(5.666, 3);
    expect(confidence?.label).toBe('Pose confidence (CNNscore)');
    expect(confidence?.figure.value).toBeCloseTo(0.824, 3);
    // no card pairs the neural-affinity words with an energy
    for (const card of cards) expect(card.label.includes('Neural affinity') && card.figure.unit === 'kcal/mol').toBe(false);
  });

  it('Boltz-2 and DynamicBind get the catalogue words of their quantity, never the engine id', () => {
    const b = scoreCards('boltz2', cellOf(boltzMolecule, 'boltz2'));
    expect(b.map((c) => c.label)).toEqual(['Confidence']);                    // this screen asked for the structure only; the extra of the same name is not repeated
    expect(b[0]?.kind).toBe('probability');
    const d = scoreCards('dynamicbind', cellOf(dynamicbindMolecule, 'dynamicbind'));
    expect(d.map((c) => c.label)).toEqual(['Predicted affinity', 'Pose confidence (lDDT)']);
    expect(d[0]?.figure).toMatchObject({ value: 5.355244267889937, unit: 'pKd', direction: 'higher_better' });
    for (const card of [...b, ...d]) expect(card.label).not.toMatch(/boltz2|dynamicbind/);
  });

  it('an engine the page has no words for is named by its display name, not its id', () => {
    const cards = scoreCards('some-new-engine', { status: 'done', score: { state: 'value', value: 1.2, unit: 'x', direction: 'higher_better', basis: 'engine' } });
    expect(cards[0]?.label).toBe('some-new-engine score');
    expect(cards[0]?.hint).toBe('Higher values indicate stronger predicted binding');
  });

  it('an engine that failed has a score card that says so, and no extras', () => {
    const failed: EngineCell = { status: 'failed', score: { state: 'failed', reason: 'could not read the ligand', basis: 'engine' }, extras: {} };
    const cards = scoreCards('gnina', failed);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.figure.state).toBe('failed');
  });
});

describe('F169: a score declared not valid is marked, wherever the server says so', () => {
  const invalidScore = { ...adg.score, invalid: true, reason: 'ENGINE_DISAGREES: the engine used a different number of free bonds than Ligandry wrote' } as ScoreFigure;

  it('reads the mark the server puts on the score figure', () => {
    expect(invalidOf({ ...adg, score: invalidScore })).toBe('ENGINE_DISAGREES');
    expect(invalidOf(undefined, invalidScore)).toBe('ENGINE_DISAGREES');
  });

  it('reads the audit verdict (flex.valid) and the cell code the contract describes', () => {
    expect(invalidOf({ ...adg, flex: { ...adg.flex, valid: false } })).toBe('ENGINE_DISAGREES');
    expect(invalidOf({ ...adg, invalid: 'FROZEN_MOVED' })).toBe('FROZEN_MOVED');
  });

  it('is null for a valid score', () => {
    expect(invalidOf(adg, adg.score)).toBeNull();
    expect(invalidOf(gnina, gnina.score)).toBeNull();
  });

  it('marks every card derived from that score: the energy, the Ki', () => {
    const cards = scoreCards('autodock-gpu', { ...adg, score: invalidScore });
    expect(cards.map((c) => c.invalid)).toEqual(['ENGINE_DISAGREES', 'ENGINE_DISAGREES']);
    expect(scoreCards('autodock-gpu', adg).map((c) => c.invalid)).toEqual([null, null]);
  });
});

describe('F171: how the AutoDock-GPU search ended, as the server read it', () => {
  it('keeps the engine\'s own words and says the limit, not the convergence test, ended it', () => {
    const facts = searchFacts(adg);
    expect(facts?.stopText).toBe('evaluation limit reached, not converged');
    expect(facts?.notConverged).toBe(true);
    expect(facts?.topCluster).toEqual({ size: 75, of: 100 });
    expect(facts?.clusters).toBe(4);
    expect(facts?.runEnergies).toEqual({ low: -6.43, high: -5.56 });
    expect(facts?.evals).toEqual({ done: 261051, limit: 244898 });
  });

  it('a search AutoStop ended is not called not converged', () => {
    const facts = searchFacts({ ...adg, stop: { reason: 'autostop', text: "stopped by AutoStop (the engine's own convergence test)", evals_performed: 100, evals_set: 500 } });
    expect(facts?.notConverged).toBe(false);
    expect(facts?.stopText).toBe("stopped by AutoStop (the engine's own convergence test)");
  });

  it('an engine that reports nothing of the kind has nothing to show', () => {
    expect(searchFacts(gnina)).toBeNull();
    expect(searchFacts(cellOf(boltzMolecule, 'boltz2'))).toBeNull();
  });
});

describe('F172: the NA-TZ reading of an AutoDock4Zn result', () => {
  const held = {
    ...adg,
    na_tz: { ...adg.na_tz, na_atoms: 3, pool_near: 14, pool_captured: 6, top: { min_distance_A: 0.62, atom: 7, n_na: 3, captured: true, near: true } },
  } as EngineCell;

  it('reads the real measurement of a top pose with no NA atom', () => {
    expect(naTzView(adg)).toEqual({ state: 'none', capture: 1, reach: 2.6, near: 0, pool: 100 });
  });

  it('says a top pose held by a TZ pseudo-atom is captured, with the distance and the atom', () => {
    expect(naTzView(held)).toEqual({ state: 'captured', distance: 0.62, atom: 7, capture: 1, reach: 2.6, near: 14, pool: 100 });
  });

  it('says a nearby NA atom outside the capture limit is close, not captured', () => {
    const close = { ...held, na_tz: { ...held.na_tz, top: { min_distance_A: 1.8, atom: 7, n_na: 3, captured: false, near: true } } } as EngineCell;
    expect(naTzView(close)).toMatchObject({ state: 'close', distance: 1.8 });
  });

  it('says nothing when the run was not measured (not an AutoDock4Zn run)', () => {
    expect(naTzView(gnina)).toBeNull();
    expect(naTzView({ ...adg, na_tz: null })).toBeNull();
  });
});

describe('F172: the notices of one engine\'s result', () => {
  it('uses the words the run raised the notice in', () => {
    const notices = engineNotices(adg, runNotices, LIGAND);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.code).toBe('ADG-NOT-CONVERGED');
    expect(notices[0]?.title).toBe('the evaluation limit was reached before the search converged');
    expect(notices[0]?.raw).toBe('evaluation limit reached, not converged');
  });

  it('falls back on the catalogue when the run no longer lists the notice (it keeps the last 200)', () => {
    const [notice] = engineNotices(adg, [], LIGAND);
    expect(notice?.code).toBe('ADG-NOT-CONVERGED');
    expect(notice?.title).toBe("The evaluation limit ended the search before the engine's own convergence test was met");
    expect(notice?.cause).toBe('evaluation limit reached, not converged');
    expect(notice?.effect).toContain('larger search budget');
    expect(notice?.severity).toBe('heads_up');
  });

  it('a top pose held by a TZ pseudo-atom always carries its notice, with the numbers of this molecule', () => {
    const held = { ...adg, notices: [], na_tz: { ...adg.na_tz, top: { min_distance_A: 0.62, atom: 7, n_na: 3, captured: true, near: true }, pool_near: 14 } } as EngineCell;
    const notices = engineNotices(held, [], LIGAND);
    expect(notices.map((n) => n.code)).toEqual(['ADG-NA-TZ-CAPTURE']);
    expect(notices[0]?.title).toContain('0.62 Å');
    expect(notices[0]?.title).toContain('atom 7');
    expect(notices[0]?.effect).toContain('14 of the 100 poses');
  });

  it('an engine with no notices has none', () => {
    expect(engineNotices(gnina, runNotices, LIGAND)).toEqual([]);
  });
});

describe('the first design of the document (a `scores` map keyed by column) is still read as it was', () => {
  it('names the columns it knows and passes the five parts the document carries', () => {
    const figure = { state: 'value', value: -7.2, unit: 'kcal/mol', basis: 'dlg:x' } as ScoreFigure;
    const cards = legacyScoreCards({ 'adg.dg': figure, 'adg.ki': figure, 'gn.cnnaffinity': figure, mystery: figure }, { 'adg.dg': { what: 'The energy.' } }, null);
    expect(cards.map((c) => c.label)).toEqual(['Estimated free energy of binding', 'Derived inhibition constant (Ki)', 'Neural affinity (CNNaffinity)', 'mystery']);
    expect(cards[0]?.provenance).toEqual({ what: 'The energy.' });
    expect(cards.every((c) => c.explainField === null)).toBe(true);
    expect(cards[1]?.isKi).toBe(true);
  });
});
