// Measuring and walking the atoms from the keyboard.
import { describe, expect, it } from 'vitest';
import { angleDegrees, candidateOrder, MEASURE_ATOMS, measurementOf, stepIndex } from './measure';

describe('angleDegrees', () => {
  it('measures the angle at the vertex', () => {
    expect(angleDegrees([1, 0, 0], [0, 0, 0], [0, 1, 0])).toBeCloseTo(90, 9);
    expect(angleDegrees([1, 0, 0], [0, 0, 0], [-1, 0, 0])).toBeCloseTo(180, 9);
    expect(angleDegrees([1, 0, 0], [0, 0, 0], [1, 0, 0])).toBeCloseTo(0, 9);
  });

  it('reproduces a tetrahedral angle of about 109.5 degrees', () => {
    // Two C-H vectors of a tetrahedron: (1,1,1) and (1,-1,-1) around a carbon at the origin.
    expect(angleDegrees([1, 1, 1], [0, 0, 0], [1, -1, -1])).toBeCloseTo(109.4712, 3);
  });

  it('depends on the vertex, not on the order of the ends', () => {
    expect(angleDegrees([3, 0, 0], [0, 0, 0], [0, 4, 0])).toBeCloseTo(angleDegrees([0, 4, 0], [0, 0, 0], [3, 0, 0])!, 12);
    // At (3,4,0) between (3,0,0) and the origin: the arms are (0,-4,0) and (-3,-4,0), 36.87 degrees apart.
    expect(angleDegrees([3, 0, 0], [3, 4, 0], [0, 0, 0])).toBeCloseTo(36.8699, 3);
  });

  it('says nothing when an arm has no length', () => {
    expect(angleDegrees([1, 1, 1], [1, 1, 1], [0, 0, 0])).toBeNull();
  });
});

describe('measurementOf', () => {
  it('needs two atoms for a distance and three for an angle', () => {
    expect(MEASURE_ATOMS).toEqual({ distance: 2, angle: 3 });
    expect(measurementOf('distance', [[0, 0, 0]])).toBeNull();
    expect(measurementOf('angle', [[0, 0, 0], [1, 0, 0]])).toBeNull();
  });

  it('gives the distance in angstroms', () => {
    expect(measurementOf('distance', [[0, 0, 0], [3, 4, 0]])).toEqual({ kind: 'distance', value: 5 });
  });

  it('gives the angle at the second pick', () => {
    const m = measurementOf('angle', [[1, 0, 0], [0, 0, 0], [0, 1, 0]]);
    expect(m?.kind).toBe('angle');
    expect(m?.value).toBeCloseTo(90, 9);
  });

  it('gives no angle for a degenerate pick', () => {
    expect(measurementOf('angle', [[0, 0, 0], [0, 0, 0], [1, 0, 0]])).toBeNull();
  });
});

describe('candidateOrder', () => {
  it('lists the pose atoms in file order, then the pocket atoms nearest to the focus first', () => {
    const pocket = Float32Array.from([10, 0, 0, 2, 0, 0, 5, 0, 0, 2, 0, 0]);
    const order = candidateOrder([3, 2], pocket, 4, [0, 0, 0]);
    expect(order.slice(0, 5)).toEqual([
      { group: 0, index: 0 },
      { group: 0, index: 1 },
      { group: 0, index: 2 },
      { group: 1, index: 0 },
      { group: 1, index: 1 },
    ]);
    // The pocket group is index 2 (after two poses); nearest first, the tie between atoms 1 and 3 broken by index.
    expect(order.slice(5)).toEqual([
      { group: 2, index: 1 },
      { group: 2, index: 3 },
      { group: 2, index: 2 },
      { group: 2, index: 0 },
    ]);
  });

  // N009: the cofactors, metals and ions of the receptor are drawn and can be picked with the pointer; the walk skipped them, so no keyboard user could measure to the zinc.
  it('lists the hetero atoms of the receptor after the pocket atoms, nearest to the focus first, by their place in the receptor\'s picks', () => {
    const pocket = Float32Array.from([2, 0, 0]);
    // the receptor's picks: two C-alphas (not walked), then three hetero atoms at 9, 3 and 6 A from the focus
    const receptor = Float32Array.from([1, 0, 0, 1, 1, 0, 9, 0, 0, 3, 0, 0, 6, 0, 0]);
    const order = candidateOrder([2], pocket, 1, [0, 0, 0], { centers: receptor, indexes: [2, 3, 4] });
    expect(order).toEqual([
      { group: 0, index: 0 },
      { group: 0, index: 1 },
      { group: 1, index: 0 },
      { group: 2, index: 3 },
      { group: 2, index: 4 },
      { group: 2, index: 2 },
    ]);
    expect(candidateOrder([2], pocket, 1, [0, 0, 0], { centers: receptor, indexes: [] })).toHaveLength(3);
  });

  it('keeps the file order when there is no focus, and lists nothing for an empty scene', () => {
    const order = candidateOrder([], Float32Array.from([9, 0, 0, 1, 0, 0]), 2, null);
    expect(order.map((c) => c.index)).toEqual([0, 1]);
    expect(candidateOrder([], new Float32Array(0), 0, null)).toEqual([]);
  });
});

describe('stepIndex', () => {
  it('steps forward and back, wrapping', () => {
    expect(stepIndex(0, 4, 1)).toBe(1);
    expect(stepIndex(3, 4, 1)).toBe(0);
    expect(stepIndex(0, 4, -1)).toBe(3);
  });
  it('starts at the first on "next" and at the last on "previous" when nothing is chosen', () => {
    expect(stepIndex(-1, 4, 1)).toBe(0);
    expect(stepIndex(-1, 4, -1)).toBe(3);
  });
  it('has nowhere to go with nothing to walk', () => {
    expect(stepIndex(-1, 0, 1)).toBe(-1);
  });
});
