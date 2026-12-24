// Drawing bond orders: how many sticks, how far apart, and which way they lie. And how a single bond flows into its atoms.
import { describe, expect, it } from 'vitest';
import { bondSticks, fillet, inPlanePerpendicular, neckRoom } from './bondshape';
import { vdot, vlength } from './math';
import type { Vec3 } from './types';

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

describe('neckRoom', () => {
  const at = (degrees: number): Vec3 => [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0];
  /** How far round the atom a neck may reach, in degrees from its bond, where the atom has bonds in these directions. */
  const reach = (...bonds: number[]): number => (Math.acos(neckRoom(bonds.map(at))) * 180) / Math.PI;

  it('opens the neck of a lone bond to 50 degrees and no wider, and those of two bonds in line as far', () => {
    expect(reach(0)).toBeCloseTo(50, 6);
    expect(reach(0, 180)).toBe(reach(0));
    expect(reach()).toBe(reach(0));
  });

  it('opens no neck wider than 50 degrees where there is room for more: a join, not a trumpet', () => {
    expect(reach(0, 120)).toBeCloseTo(50, 6);
    expect(reach(0, 109.5)).toBeCloseTo(50, 6);
    expect(reach(0, 120, 240)).toBeCloseTo(50, 6);
  });

  it('stops a neck half way to the next bond where the bonds are nearer than 100 degrees, so that two never run into each other', () => {
    expect(reach(0, 98)).toBeCloseTo(49, 6);
    expect(reach(0, 90)).toBeCloseTo(45, 6);
  });

  it('goes by the closest two bonds of the atom', () => {
    // 120 and 220 are 100 degrees apart, 120 and 215 are 95, 120 and 210 are 90 (and 0 is 140 or more from all three).
    expect(reach(0, 120, 220)).toBeCloseTo(50, 6);
    expect(reach(0, 120, 215)).toBeCloseTo(47.5, 6);
    expect(reach(0, 120, 210)).toBeCloseTo(45, 6);
  });

  it('narrows no neck any further for the tight angles of a small ring', () => {
    expect(reach(0, 90)).toBeCloseTo(45, 6);
    expect(reach(0, 60)).toBeCloseTo(45, 6);
  });
});

describe('fillet', () => {
  const waist = 0.15;
  const room = 0.5;
  const MEETING = { ra: 0.42, rb: 0.38, length: 1.2 };
  const APART = { ra: 0.42, rb: 0.38, length: 2.4 };
  const SMALL = { ra: 0.38, rb: 0.26, length: 0.97 };
  type Bond = typeof MEETING;
  /** The lengths of a bond in order, in angstroms from its first atom, each with the square of its radius at `x`. */
  const drawn = ({ ra, rb, length }: Bond) =>
    fillet(ra, rb, length, waist, room, room)!
      .map((part) => ({ from: part.from * length, to: part.to * length, end: part.end, squared: (x: number) => waist ** 2 + part.flare * (x - part.from * length - part.at) ** 2 }))
      .sort((p, q) => p.from - q.from);
  /** How far the square of the radius of each neck is above that of the atom it belongs to, all along the neck. */
  const above = (bond: Bond) => {
    const parts = drawn(bond);
    return [
      { neck: parts[0]!, radius: bond.ra, from: (x: number) => x },
      { neck: parts.at(-1)!, radius: bond.rb, from: (x: number) => bond.length - x },
    ].map(({ neck, radius, from }) => {
      const over = Array.from({ length: 4001 }, (_, k) => neck.from + ((neck.to - neck.from) * k) / 4000).map((x) => ({ at: from(x), by: neck.squared(x) - (radius ** 2 - from(x) ** 2) }));
      return { radius, touch: over.reduce((least, o) => (o.by < least.by ? o : least)) };
    });
  };

  it('reaches from inside one atom to inside the other with no gap on the way', () => {
    for (const bond of [MEETING, APART, SMALL]) {
      const parts = drawn(bond);
      expect(parts[0]!.from).toBeLessThan(bond.ra);
      for (let i = 1; i < parts.length; i += 1) {
        expect(parts[i]!.from).toBeLessThanOrEqual(parts[i - 1]!.to + 1e-9);
        expect(parts[i]!.from, 'nor any length drawn twice').toBeGreaterThan(parts[i - 1]!.to - 0.01);
      }
      expect(parts.at(-1)!.to).toBeGreaterThan(bond.length - bond.rb);
    }
  });

  it('is as wide where one length ends as where the next begins, with no corner between them', () => {
    for (const bond of [MEETING, APART, SMALL]) {
      const parts = drawn(bond);
      for (let i = 1; i < parts.length; i += 1) {
        const [before, after, x] = [parts[i - 1]!, parts[i]!, parts[i]!.from];
        const slope = ({ squared }: { squared: (x: number) => number }) => (squared(x + 1e-4) - squared(x - 1e-4)) / 2e-4;
        expect(after.squared(x)).toBeCloseTo(before.squared(x), 5);
        expect(Math.abs(slope(after) - slope(before))).toBeLessThan(0.005);
      }
    }
  });

  it('comes down on each atom without a crease: it touches the sphere and nowhere cuts into it', () => {
    for (const bond of [MEETING, APART, SMALL]) {
      for (const { touch } of above(bond)) {
        expect(touch.by).toBeGreaterThan(-1e-9);
        expect(touch.by).toBeLessThan(1e-6);
      }
    }
  });

  it('reaches as far round each atom as there is room, and less far where the atoms are near', () => {
    for (const { touch, radius } of above(APART)) expect(touch.at / radius).toBeCloseTo(room, 3);
    for (const { touch, radius } of above(MEETING)) expect(touch.at / radius).toBeGreaterThan(room + 0.01);
  });

  it('has a straight part between its necks, unless they meet at one waist', () => {
    expect(drawn(APART).map((part) => part.end)).toEqual([0, null, 1]);
    expect(drawn(MEETING).map((part) => part.end)).toEqual([0, 1]);
  });

  it('is none where an atom is no thicker than the stick or the two are too near: that bond stays a plain stick', () => {
    expect(fillet(waist, 0.42, 1.5, waist, room, room)).toBeNull();
    expect(fillet(0.42, 0.1, 1.5, waist, room, room)).toBeNull();
    expect(fillet(0.42, 0.42, 0.8, waist, room, room)).toBeNull();
  });
});
