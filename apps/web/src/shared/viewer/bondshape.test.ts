// Drawing bond orders: how many sticks, how far apart, and which way they lie.
import { describe, expect, it } from 'vitest';
import { bondSticks, inPlanePerpendicular } from './bondshape';
import { vdot, vlength } from './math';

describe('bondSticks', () => {
  it('draws a single bond as one stick of the full radius, centred', () => {
    expect(bondSticks(1, 0.2)).toEqual([{ offset: 0, radius: 0.2 }]);
  });

  it('draws a double bond as two parallel sticks, thinner and symmetric about the bond', () => {
    const [a, b] = bondSticks(2, 0.2);
    expect(bondSticks(2, 0.2)).toHaveLength(2);
    expect(a!.offset).toBeCloseTo(-b!.offset, 9);
    expect(a!.radius).toBe(b!.radius);
    expect(a!.radius).toBeLessThan(0.2);
    // They do not overlap: the distance between their axes exceeds the sum of their radii.
    expect(b!.offset - a!.offset).toBeGreaterThan(a!.radius + b!.radius);
  });

  it('draws a triple bond as three sticks with a gap between neighbours', () => {
    const sticks = bondSticks(3, 0.2);
    expect(sticks).toHaveLength(3);
    expect(sticks[1]!.offset).toBe(0);
    for (let i = 1; i < 3; i += 1) expect(sticks[i]!.offset - sticks[i - 1]!.offset).toBeGreaterThan(sticks[i]!.radius + sticks[i - 1]!.radius);
  });

  it('draws an aromatic bond as a thick stick and a thinner one, on opposite sides of the axis', () => {
    const [thick, thin] = bondSticks(4, 0.2);
    expect(thick!.radius).toBeGreaterThan(thin!.radius);
    expect(Math.sign(thick!.offset)).toBe(-Math.sign(thin!.offset));
  });

  it('draws any other order as a single stick', () => {
    expect(bondSticks(0, 0.2)).toHaveLength(1);
    expect(bondSticks(7, 0.2)).toHaveLength(1);
  });
});

describe('inPlanePerpendicular', () => {
  it('is a unit vector perpendicular to the bond, lying toward the neighbour', () => {
    const perp = inPlanePerpendicular([0, 0, 0], [1.4, 0, 0], [-0.5, 1.2, 0]);
    expect(vlength(perp)).toBeCloseTo(1, 9);
    expect(vdot(perp, [1, 0, 0])).toBeCloseTo(0, 9);
    expect(perp[1]).toBeCloseTo(1, 9);
    expect(inPlanePerpendicular([0, 0, 0], [1.4, 0, 0], [-0.5, -1.2, 0])[1]).toBeCloseTo(-1, 9);
  });

  it('stays in the plane of the bond and the neighbour', () => {
    const perp = inPlanePerpendicular([0, 0, 0], [1, 1, 0], [0, 1, 0.8]);
    // The plane through the bond (1,1,0) and the neighbour (0,1,0.8) has the normal (1,1,0) x (0,1,0.8) = (0.8,-0.8,1).
    expect(vdot(perp, [0.8, -0.8, 1])).toBeCloseTo(0, 9);
    expect(vdot(perp, [1, 1, 0])).toBeCloseTo(0, 9);
  });

  it('chooses a stable perpendicular when there is no neighbour or it lies on the bond line', () => {
    for (const nb of [null, [3, 0, 0] as [number, number, number]]) {
      const perp = inPlanePerpendicular([0, 0, 0], [1.4, 0, 0], nb);
      expect(vlength(perp)).toBeCloseTo(1, 9);
      expect(vdot(perp, [1, 0, 0])).toBeCloseTo(0, 9);
    }
    expect(inPlanePerpendicular([0, 0, 0], [0, 1.4, 0], null)).toEqual(inPlanePerpendicular([0, 0, 0], [0, 1.4, 0], null));
  });
});
