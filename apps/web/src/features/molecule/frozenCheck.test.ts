// The page's wording of a pose's measured frozen-bond check: every answer of the server has a chip with words, a check that measured
// nothing is never worded as verified, and a frozen bond that moved is said first, with the number.
import { describe, expect, it } from 'vitest';
import type { FrozenCheck } from '../../shared/api';
import { frozenCheckView } from './frozenCheck';

const verified = (extra: Partial<FrozenCheck> = {}): FrozenCheck => ({
  state: 'verified',
  basis: 'measured',
  tolerance_deg: 1,
  checked: 12,
  max_change_deg: 0.11,
  moved_frozen: 0,
  worst: { a: 3, b: 4, reason: 'order', dihedral_change_deg: 0.11 },
  free: { checked: 5, turned: 5, max_change_deg: 166.38 },
  atoms: 33,
  code: null,
  reason: null,
  ...extra,
});

const notMeasured = (extra: Partial<FrozenCheck> = {}): FrozenCheck => ({
  state: 'not_measured',
  basis: 'measured',
  tolerance_deg: 1,
  checked: 0,
  max_change_deg: null,
  moved_frozen: 0,
  worst: null,
  free: { checked: 0, turned: 0, max_change_deg: null },
  atoms: null,
  code: 'NO_PREPARED',
  reason: 'The prepared file AutoDock-GPU was handed for this molecule is not on this computer any more.',
  ...extra,
});

describe('frozenCheckView', () => {
  it('shows nothing while the pose metadata is on its way, so nothing can be misread', () => {
    expect(frozenCheckView(true, undefined)).toBeNull();
    expect(frozenCheckView(true, verified())).toBeNull();
  });

  it('words a verified pose with the largest change, what the free bonds did, and how it was measured', () => {
    const view = frozenCheckView(false, verified());
    expect(view?.state).toBe('verified');
    expect(view?.kind).toBe('ok');
    expect(view?.headline).toBe('Frozen bonds stayed frozen (largest change 0.1 degrees)');
    expect(view?.details).toEqual([
      '5 of 5 free bonds turned (largest change 166.4 degrees).',
      'Measured, not planned: the angle around each bond on the molecule the engine was handed, against this pose, held to 1 degree.',
    ]);
  });

  it('says a frozen bond moved before anything else, with its number, and tells the reader not to rely on the score', () => {
    const view = frozenCheckView(
      false,
      verified({ state: 'violated', max_change_deg: 38.01, moved_frozen: 1, worst: { a: 6, b: 7, reason: 'amide', dihedral_change_deg: 38.01 } }),
    );
    expect(view?.state).toBe('violated');
    expect(view?.kind).toBe('invalid');
    expect(view?.headline).toBe('A frozen bond changed by 38.0 degrees on this pose');
    expect(view?.details[0]).toBe(
      "1 frozen bond moved by more than the limit, so the engine did not keep to the audit's plan for this pose. Do not rely on its score.",
    );
  });

  it('uses the plural when more than one frozen bond moved, and leaves out the free-bond sentence when none could be read', () => {
    const view = frozenCheckView(
      false,
      verified({ state: 'violated', moved_frozen: 3, max_change_deg: 12, worst: { a: 1, b: 2, reason: 'amide', dihedral_change_deg: 12 }, free: { checked: 0, turned: 0, max_change_deg: null } }),
    );
    expect(view?.details[0]).toContain('3 frozen bonds moved');
    expect(view?.details.some((line) => line.includes('free bond'))).toBe(false);
  });

  it('never words a pose that measured nothing as verified: it says so and gives the server\'s reason', () => {
    const view = frozenCheckView(false, notMeasured());
    expect(view?.state).toBe('not_measured');
    expect(view?.kind).toBe('not_available');
    expect(view?.headline).toBe('Frozen bonds were not measured for this pose');
    expect(view?.headline).not.toMatch(/stayed frozen/);
    expect(view?.details).toEqual(['The prepared file AutoDock-GPU was handed for this molecule is not on this computer any more.']);
  });

  it('says the measurement could not be loaded when there is no answer', () => {
    const view = frozenCheckView(false, null);
    expect(view?.state).toBe('failed');
    expect(view?.kind).toBe('not_available');
    expect(view?.headline).toBe('Frozen bonds were not measured for this pose');
    expect(view?.details).toEqual(['The measurement could not be loaded for this pose.']);
  });
});
