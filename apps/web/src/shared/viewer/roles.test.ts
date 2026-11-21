// The audit's bond roles as shapes: one shape per role (never a hue alone), placed on the bond's own atoms.
import { describe, expect, it } from 'vitest';
import { vdot, vlength, vsub } from './math';
import { SLOT } from './palette';
import { countRoles, isYours, rolesKey } from './roles';
import { BAR_HALF, crossFrame, DASHES, roleShapes } from './roleshapes';
import type { Vec3 } from './types';

const A: Vec3 = [0, 0, 0];
const C: Vec3 = [1.5, 0, 0];
const mid = (c: { a: Vec3; b: Vec3 }): Vec3 => [(c.a[0] + c.b[0]) / 2, (c.a[1] + c.b[1]) / 2, (c.a[2] + c.b[2]) / 2];

describe('roleShapes', () => {
  it('draws a free bond as a sleeve the length of the bond with a barrel at its middle: a hinge', () => {
    const { cylinders, spheres } = roleShapes(A, C, { state: 'free', reason: 'skeleton' });
    expect(spheres).toEqual([]);
    expect(cylinders).toHaveLength(2);
    const [sleeve, barrel] = cylinders as [(typeof cylinders)[number], (typeof cylinders)[number]];
    expect(sleeve.a).toEqual(A);
    expect(sleeve.b).toEqual(C);
    expect(barrel.radius).toBeGreaterThan(sleeve.radius);                       // the barrel is fatter than the sleeve: it reads as a collar
    expect(vlength(vsub(barrel.b, barrel.a))).toBeLessThan(vlength(vsub(C, A)) / 2);
    expect(mid(barrel)[0]).toBeCloseTo(0.75, 6);
    expect(cylinders.every((c) => c.slot === SLOT.ROLE_FREE)).toBe(true);
  });

  it('draws a frozen bond as a thin cross-bar through its middle: two bars, each perpendicular to the bond and to the other', () => {
    const { cylinders, spheres } = roleShapes(A, C, { state: 'frozen', reason: 'amide' });
    expect(spheres).toEqual([]);
    expect(cylinders).toHaveLength(2);
    const axis = [1, 0, 0] as Vec3;
    const dirs = cylinders.map((c) => vsub(c.b, c.a));
    for (const d of dirs) {
      expect(vlength(d)).toBeCloseTo(2 * BAR_HALF, 6);
      expect(vdot(d, axis)).toBeCloseTo(0, 6);
      expect(mid({ a: cylinders[0]!.a, b: cylinders[0]!.b })[0]).toBeCloseTo(0.75, 6);
    }
    expect(vdot(dirs[0]!, dirs[1]!)).toBeCloseTo(0, 6);
    expect(cylinders.every((c) => c.slot === SLOT.ROLE_FROZEN && c.radius < 0.1)).toBe(true);      // thinner than the 0.18 bond: a pin, not a sleeve
  });

  it('adds a dot to the pin of a bond the person froze, in its own ink', () => {
    const shapes = roleShapes(A, C, { state: 'frozen', reason: 'user' });
    expect(shapes.cylinders.every((c) => c.slot === SLOT.ROLE_USER)).toBe(true);
    expect(shapes.spheres).toHaveLength(1);
    expect(shapes.spheres[0]!.slot).toBe(SLOT.ROLE_USER);
    expect(vlength(vsub(shapes.spheres[0]!.at, [0.75, 0, 0]))).toBeCloseTo(BAR_HALF, 6);            // on the end of one bar
  });

  it('draws a cut bond as dashes with gaps between them', () => {
    const { cylinders } = roleShapes(A, C, { state: 'cut', reason: 'cut' });
    expect(cylinders).toHaveLength(DASHES.length);
    expect(cylinders.every((c) => c.slot === SLOT.ROLE_CUT)).toBe(true);
    for (let i = 1; i < cylinders.length; i += 1) expect(cylinders[i]!.a[0]).toBeGreaterThan(cylinders[i - 1]!.b[0]);   // a gap, never touching
  });

  it('gives each role a different silhouette, so no role is told apart by ink alone', () => {
    const sig = (state: 'free' | 'frozen' | 'cut', reason: string | null) => {
      const s = roleShapes(A, C, { state, reason });
      return `${s.cylinders.length}:${s.spheres.length}:${[...new Set(s.cylinders.map((c) => Math.round(c.radius * 100)))].sort().join('/')}`;
    };
    const all = [sig('free', 'skeleton'), sig('frozen', 'amide'), sig('frozen', 'user'), sig('cut', 'cut')];
    expect(new Set(all).size).toBe(4);
  });

  it('draws nothing for a bond of no length, and follows any direction of the bond', () => {
    expect(roleShapes(A, A, { state: 'free', reason: null })).toEqual({ cylinders: [], spheres: [] });
    const d: Vec3 = [0.5, 0.5, 0.7071];
    const tip: Vec3 = [d[0] * 1.4, d[1] * 1.4, d[2] * 1.4];
    const bars = roleShapes(A, tip, { state: 'frozen', reason: null }).cylinders;
    for (const bar of bars) expect(vdot(vsub(bar.b, bar.a), tip)).toBeCloseTo(0, 5);
  });
});

describe('crossFrame', () => {
  it('is a right-handed frame for any axis, including one along the helper axis', () => {
    for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.6, 0.8, 0]] as Vec3[]) {
      const [one, two] = crossFrame(axis);
      expect(vlength(one)).toBeCloseTo(1, 6);
      expect(vlength(two)).toBeCloseTo(1, 6);
      expect(vdot(one, axis)).toBeCloseTo(0, 6);
      expect(vdot(two, axis)).toBeCloseTo(0, 6);
      expect(vdot(one, two)).toBeCloseTo(0, 6);
    }
  });
});

describe('counting and keying', () => {
  const bonds = [
    { state: 'free' as const, reason: 'skeleton' },
    { state: 'free' as const, reason: 'polar_h' },
    { state: 'frozen' as const, reason: 'amide' },
    { state: 'frozen' as const, reason: 'user' },
    { state: 'cut' as const, reason: 'cut' },
  ];

  it('counts each role once, a bond the person froze apart from the other frozen bonds', () => {
    expect(countRoles(bonds)).toEqual({ free: 2, frozen: 1, user: 1, cut: 1 });
    expect(isYours({ state: 'frozen', reason: 'user' })).toBe(true);
    expect(isYours({ state: 'free', reason: 'user' })).toBe(false);
  });

  it('changes the key when the roles change and keeps it when they do not', () => {
    const a = { atoms: 21, bonds: [{ a: 0, b: 4, state: 'free' as const, reason: 'skeleton' }] };
    expect(rolesKey(a)).toBe(rolesKey({ atoms: 21, bonds: [...a.bonds] }));
    expect(rolesKey(a)).not.toBe(rolesKey({ atoms: 21, bonds: [{ ...a.bonds[0]!, state: 'frozen' }] }));
    expect(rolesKey(a)).not.toBe(rolesKey({ atoms: 22, bonds: a.bonds }));
    expect(rolesKey(a)).not.toBe(rolesKey({ atoms: 21, bonds: [{ ...a.bonds[0]!, reason: 'user' }] }));
    expect(rolesKey(null)).toBe('');
  });
});
