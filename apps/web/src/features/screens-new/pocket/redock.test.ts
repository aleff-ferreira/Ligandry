// How the Pocket step reads a cognate redock result (F164): every structured part is optional, and a number the server did not wrap in a Figure is wrapped here.
import { describe, expect, it } from 'vitest';
import { readRedock, sameBox } from './redock';

const base = {
  run_id: 'r1',
  pose_id: 'k-1',
  rmsd_A: { state: 'value', value: 1.1, unit: 'Å', basis: 'redock:symmetry_rmsd' },
  threshold_A: { value: 2, source: 'Pose redocking standard (< 2.0 Å)' },
  pass: true,
  sentence: 'Re-docked.',
};

describe('readRedock', () => {
  it('reads a result stored before the structured parts existed as the RMSD, the verdict and the sentence', () => {
    const view = readRedock(base);
    expect(view).toMatchObject({ pass: true, sentence: 'Re-docked.', top: null, best: null, first: null, pool: null, metal: null, cause: null, retyped: false, detailed: false });
  });

  it('reads both recoveries, the pool, the first pose that recovers the reference, the metal criterion and the cause', () => {
    const view = readRedock({
      ...base,
      pass: false,
      top_ranked: { run: 3, energy_kcal_mol: -9.2, energy_rank: 1, rmsd_A: { state: 'value', value: 3.4, unit: 'Å' }, pass_rmsd: false, pass: false, metal: { coordinated: false, closest_A: [4.1, 4.6] } },
      best_sampled: { run: 7, energy_kcal_mol: -7.4, energy_rank: 5, rmsd_A: { state: 'value', value: 0.6, unit: 'Å' }, pass_rmsd: true, pass: true, metal: null },
      first_pass: { rank: 5, run: 7, energy_kcal_mol: -7.4, rmsd_A: 0.6, gap_kcal_mol: 1.8 },
      pool: { poses: 50, within_gate: 12, metal_coordinated: 7, na_tz_near: 31, na_tz_captured: 14 },
      metal: { applicable: true, criterion: 'two oxygens within 2.6 Å of the metal' },
      na_tz: { capture_A: 1, near_A: 2.6 },
      cause: 'scoring',
      retyped: true,
    });
    expect(view?.top).toMatchObject({ run: 3, energy: -9.2, rank: 1, withinGate: false, passes: false, metal: { coordinated: false, closest: [4.1, 4.6] } });
    expect(view?.best).toMatchObject({ run: 7, rank: 5, withinGate: true, passes: true, metal: null });
    expect(view?.first).toEqual({ rank: 5, run: 7, gap: 1.8 });
    expect(view?.pool).toEqual({ poses: 50, within: 12, metalCoordinated: 7, naTzNear: 31, naTzCaptured: 14 });
    expect(view?.metal).toEqual({ applicable: true, criterion: 'two oxygens within 2.6 Å of the metal' });
    expect(view?.naTz).toEqual({ near: 2.6, capture: 1 });
    expect(view).toMatchObject({ cause: 'scoring', retyped: true, detailed: true });
  });

  it('wraps a plain RMSD number as a Figure with its basis, and ignores a cause it does not know', () => {
    const view = readRedock({ ...base, top_ranked: { run: 1, rmsd_A: 1.5 }, cause: 'something_new' });
    expect(view?.top?.rmsd).toMatchObject({ state: 'value', value: 1.5, unit: 'Å', basis: 'redock:symmetry_rmsd' });
    expect(view?.cause).toBeNull();
  });

  it('is nothing for what is not a result', () => {
    expect(readRedock(null)).toBeNull();
    expect(readRedock({})).toBeNull();
    expect(readRedock({ ...base, threshold_A: undefined })).toBeNull();
  });
});

describe('sameBox', () => {
  it('is true for the same centre and size and false for any other', () => {
    expect(sameBox({ center: [1, 2, 3], size: [10, 10, 10] }, { center: [1, 2, 3], size: [10, 10, 10] })).toBe(true);
    expect(sameBox({ center: [1, 2, 3], size: [10, 10, 10] }, { center: [1, 2, 4], size: [10, 10, 10] })).toBe(false);
    expect(sameBox({ center: [1, 2, 3], size: [10, 10, 10] }, { center: [1, 2, 3], size: [10, 10, 12] })).toBe(false);
  });
});
