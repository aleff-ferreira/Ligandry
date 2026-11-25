import { describe, expect, it } from 'vitest';
import { hbondCaution, type Analysis, type State } from './model';

const state = (id: string, charge: number, populations: (number | null)[], atom?: number, site?: string): State => ({
  id,
  charge,
  populations,
  supplied: atom === undefined,
  smiles: '',
  changes: atom === undefined ? [] : [{ atom, site, element: 'O', before_h: 1, after_h: 0, before_q: 0, after_q: -1 }],
});

const sites = (flagged: number[]): Analysis['site_pkas'] =>
  [3, 17, 20].map((atom) => ({ atom, element: 'O', kind: 'acid' as const, pka: 6.2, site: String(atom), hbond: flagged.includes(atom) }));

/** Quercetin as the model sees it at pH 7.5: the 5-O monoanion leads (atom 20), 7-O and 3-O are minor. */
const doc = (flagged: number[], populations = { five: 0.6, seven: 0.03, three: 0.01 }): Pick<Analysis, 'states' | 'site_pkas'> => ({
  states: [
    state('parent', 0, [0.2]),
    state('five', -1, [populations.five], 20, '5-O'),
    state('seven', -1, [populations.seven], 17, '7-O'),
    state('three', -1, [populations.three], 3, '3-O'),
    state('di', -2, [0.16], 20, '5-O'),
  ],
  site_pkas: sites(flagged),
});

describe('hbondCaution', () => {
  it('warns when the singly deprotonated structure the model prefers gives up an H-bonded hydroxyl, with its share of the monoanions', () => {
    const caution = hbondCaution(doc([20]), 0);
    expect(caution?.site).toBe('5-O');
    expect(caution?.share).toBeCloseTo(0.6 / 0.64, 6);
  });

  it('is silent when the preferred site is not H-bonded, even if another site is', () => {
    expect(hbondCaution(doc([17], { five: 0.01, seven: 0.6, three: 0.03 }), 0)).not.toBeNull();
    expect(hbondCaution(doc([20], { five: 0.01, seven: 0.6, three: 0.03 }), 0)).toBeNull();
  });

  it('is silent when the server flagged nothing, as in an analysis saved before the flag existed', () => {
    expect(hbondCaution(doc([]), 0)).toBeNull();
    const old = doc([20]);
    old.site_pkas = old.site_pkas.map(({ hbond: _drop, ...rest }) => rest);
    expect(hbondCaution(old, 0)).toBeNull();
  });

  it('ignores bases, dianions and structures with no reported share at this pH', () => {
    const base = doc([20]);
    base.site_pkas = base.site_pkas.map((x) => ({ ...x, kind: 'base' as const }));
    expect(hbondCaution(base, 0)).toBeNull();
    const unreported = doc([20]);
    unreported.states = unreported.states.map((s) => ({ ...s, populations: [null] }));
    expect(hbondCaution(unreported, 0)).toBeNull();
  });
});
