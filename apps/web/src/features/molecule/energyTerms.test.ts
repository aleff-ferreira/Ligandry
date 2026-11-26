// The Energy tab reads the real server's own route (see energyTerms.ts).
import { describe, expect, it } from 'vitest';
import type { EnergyDoc } from '../../shared/api';
import { energyReasonOf, energyRowsOf } from './energyTerms';

const figure = (value: number) => ({ basis: 'dlg:ligand.dlg#run 49', state: 'value', value, unit: 'kcal/mol', direction: 'lower_better' }) as never;

// The shape GET /api/runs/<id>/results/<ligand>/energy answered for a finished AutoDock-GPU screen (Ligandry 0.3.4, MMP-1 audit of 25 November 2026),
// with the terms in the order the server wrote them, which is not the order a reader follows the score.
const REAL: EnergyDoc = {
  available: true,
  engine: 'autodock-gpu',
  reason: null,
  pose_id: 'd3abe9301a517cd7-49',
  run: 49,
  terms: {
    intermolecular: figure(-8.38),
    vdw_hbond_desolv: figure(-7.92),
    electrostatic: figure(-0.46),
    internal: figure(-2.09),
    torsional: figure(1.49),
    unbound: figure(-2.09),
  },
  torsional_breakdown: { free_bonds: 5, per_bond_kcal: 0.298, total_kcal: 1.49, text: '+1.49 = 5 free bonds × 0.2980 kcal/mol' },
  score_with_term: figure(-6.88),
  score_without_term: figure(-8.37),
};

describe('energyRowsOf', () => {
  it('turns the real answer into labelled rows in the order a reader follows the score', () => {
    const rows = energyRowsOf(REAL);
    expect(rows.map((r) => r.term)).toEqual([
      'Intermolecular energy', 'van der Waals, hydrogen bond and desolvation', 'Electrostatic', 'Ligand internal energy', 'Torsional free energy', 'Unbound-state energy',
    ]);
    expect(rows[2]!.value).toMatchObject({ state: 'value', value: -0.46 });
  });

  it('keeps a term it does not know under its own id and leaves out a term the server did not send', () => {
    const rows = energyRowsOf({ available: true, terms: { electrostatic: figure(-0.1), exotic_term: figure(0.3) } });
    expect(rows.map((r) => r.term)).toEqual(['Electrostatic', 'exotic_term']);
  });

  it('draws nothing for an engine that wrote no breakdown, and never fills one in', () => {
    expect(energyRowsOf({ available: false, engine: 'gnina', reason: 'not available: GNINA reports no energy terms' })).toEqual([]);
    expect(energyRowsOf(undefined)).toEqual([]);
    expect(energyRowsOf({ available: true })).toEqual([]);
    expect(energyRowsOf({ available: true, terms: { electrostatic: 3 as never } })).toEqual([]);
  });
});

describe('energyReasonOf', () => {
  it("gives the server's own words only when it said there is no breakdown", () => {
    expect(energyReasonOf({ available: false, reason: ' not available: GNINA reports no energy terms ' })).toBe('not available: GNINA reports no energy terms');
    expect(energyReasonOf({ available: false, reason: '' })).toBeNull();
    expect(energyReasonOf(REAL)).toBeNull();
    expect(energyReasonOf(undefined)).toBeNull();
  });
});
