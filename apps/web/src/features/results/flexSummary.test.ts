// The flex document of a results row, in every spelling the interface meets (see flexSummary.ts).
import { describe, expect, it } from 'vitest';
import { engineConfirmedOf, flexSummaryOf, freeBondsOf, type RawFlex } from './flexSummary';

// Captured from GET /api/runs/<id>/results of a finished AutoDock-GPU screen (Ligandry 0.3.4, MMP-1 audit of 25 November 2026).
const REAL_SERVER_FLEX: RawFlex & Record<string, unknown> = {
  mode: 'flexible',
  free_bonds: 5,
  engine_confirmed: { 'autodock-gpu': { value: 5, basis: 'engine' } },
  rdkit: 1,
  frozen_by_user: 0,
  torsional_term_kcal: 1.49,
  penalty_per_free_bond: 0.2983,
  options_hash: '893b178a3da80733c95559548b58ec42bee04d64b312c28824916414ad0d0fba',
  flags: [],
  valid: true,
  basis: 'audit',
};

describe('flexSummaryOf', () => {
  it('reads the count the real server sends, as a plain number, instead of printing "not known yet"', () => {
    const summary = flexSummaryOf(REAL_SERVER_FLEX);
    expect(summary).toMatchObject({ mode: 'flexible', free: 5, rdkit_strict: 1, engine_confirmed: 5, frozen_by_user: 0, flags: [] });
    expect(summary?.options_hash).toBe(REAL_SERVER_FLEX.options_hash);
  });

  it("turns the server's `audit` basis into the contract's words: confirmed by the engine's own count, or estimated", () => {
    expect(flexSummaryOf(REAL_SERVER_FLEX)?.basis).toBe('engine');
    expect(flexSummaryOf({ ...REAL_SERVER_FLEX, engine_confirmed: {} })?.basis).toBe('estimated');
    expect(flexSummaryOf({ mode: 'flexible', basis: 'n/a' })?.basis).toBe('n/a');
  });

  it('keeps reading the contract spelling and the Figure the fake API sends', () => {
    expect(flexSummaryOf({ mode: 'flexible', free: 14, rdkit_strict: 14, engine_confirmed: 14, basis: 'engine' })).toMatchObject({ free: 14, rdkit_strict: 14, engine_confirmed: 14, basis: 'engine' });
    expect(flexSummaryOf({ mode: 'flexible', free_bonds: { value: 7 } })?.free).toBe(7);
    expect(freeBondsOf({ free: 3, free_bonds: 9 })).toBe(3);
  });

  it('never invents a number the server did not send', () => {
    expect(flexSummaryOf({ mode: 'flexible' })).toMatchObject({ free: null, rdkit_strict: null, engine_confirmed: null });
    expect(freeBondsOf({ free_bonds: Number.NaN })).toBeNull();
    expect(freeBondsOf({ free_bonds: { value: null } })).toBeNull();
    expect(freeBondsOf(null)).toBeNull();
    expect(engineConfirmedOf({ engine_confirmed: {} })).toBeNull();
    expect(engineConfirmedOf({ engine_confirmed: { gnina: { value: 'five' } } })).toBeNull();
  });

  it('says nothing about a row that does not say how the molecule moves, and carries the row flags when the document has none', () => {
    expect(flexSummaryOf(null)).toBeNull();
    expect(flexSummaryOf({})).toBeNull();
    expect(flexSummaryOf({ mode: 'engine_decides' }, ['FLAG-A'])?.flags).toEqual(['FLAG-A']);
    expect(flexSummaryOf({ mode: 'engine_decides', flags: [] }, ['FLAG-A'])?.flags).toEqual([]);
  });
});
