// The audit's bond roles drawn on a docked pose (UX_SPEC 5.10): the plan for the molecule, never a measurement of this pose. Each
// role has its own SHAPE, because shape is what survives forced colours, greyscale and a thumbnail (L12), and the neutral ink of
// the 2D ledger's tokens, so the two drawings read as one language:
//
//   free   a thick sleeve along the bond with a barrel (a collar) at its middle: a hinge
//   frozen a thin cross-bar through the middle of the bond: a pin
//   cut    a dashed sleeve: three short segments, the bond is broken
//   yours  (fixed by you) the pin plus a dot on the end of one bar
//
// Pure geometry: two atom positions in, cylinders and spheres out. Nothing here touches WebGL, the DOM or a file format. It imports
// the palette, so only the lazily loaded WebGL layer imports it; the always-loaded shell uses `roles.ts` (counts and keys) alone.
import { vadd, vcross, vlength, vlerp, vnormalize, vscale, vsub } from './math';
import { SLOT } from './palette';
import { isYours } from './roles';
import type { RoleBond, Vec3 } from './types';

/** Radii and lengths in angstroms. A ligand bond is drawn 0.18 thick, an atom's ball is about 0.4 across its radius. */
export const SLEEVE_RADIUS = 0.3;
export const BARREL_RADIUS = 0.44;
export const BARREL_LENGTH = 0.3;
export const BAR_RADIUS = 0.07;
export const BAR_HALF = 0.55;
export const DOT_RADIUS = 0.2;
export const DASH_RADIUS = 0.27;
/** The three dashes of a cut bond, as fractions of its length. */
export const DASHES: readonly (readonly [number, number])[] = [
  [0.12, 0.28],
  [0.42, 0.58],
  [0.72, 0.88],
];

export interface RoleCylinder {
  a: Vec3;
  b: Vec3;
  radius: number;
  slot: number;
}

export interface RoleSphere {
  at: Vec3;
  radius: number;
  slot: number;
}

export interface RoleShapes {
  cylinders: RoleCylinder[];
  spheres: RoleSphere[];
}

/** Two unit vectors that, with the bond's axis, make a right-handed frame: a stable pair for any bond direction. */
export function crossFrame(axis: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const first = vnormalize(vcross(axis, helper));
  return [first, vnormalize(vcross(axis, first))];
}

/** The shapes of one bond's role, or none for a bond of no length. */
export function roleShapes(pa: Vec3, pc: Vec3, role: Pick<RoleBond, 'state' | 'reason'>): RoleShapes {
  const length = vlength(vsub(pc, pa));
  const empty: RoleShapes = { cylinders: [], spheres: [] };
  if (!(length > 1e-6)) return empty;
  const axis = vnormalize(vsub(pc, pa));
  const middle = vlerp(pa, pc, 0.5);
  if (role.state === 'free') {
    const half = vscale(axis, Math.min(BARREL_LENGTH, length) / 2);
    return {
      cylinders: [
        { a: pa, b: pc, radius: SLEEVE_RADIUS, slot: SLOT.ROLE_FREE },
        { a: vsub(middle, half), b: vadd(middle, half), radius: BARREL_RADIUS, slot: SLOT.ROLE_FREE },
      ],
      spheres: [],
    };
  }
  if (role.state === 'cut') {
    return {
      cylinders: DASHES.map(([from, to]) => ({ a: vlerp(pa, pc, from), b: vlerp(pa, pc, to), radius: DASH_RADIUS, slot: SLOT.ROLE_CUT })),
      spheres: [],
    };
  }
  const yours = isYours(role);
  const slot = yours ? SLOT.ROLE_USER : SLOT.ROLE_FROZEN;
  const [one, two] = crossFrame(axis);
  const bar = (direction: Vec3): RoleCylinder => ({ a: vsub(middle, vscale(direction, BAR_HALF)), b: vadd(middle, vscale(direction, BAR_HALF)), radius: BAR_RADIUS, slot });
  return {
    cylinders: [bar(one), bar(two)],
    spheres: yours ? [{ at: vadd(middle, vscale(one, BAR_HALF)), radius: DOT_RADIUS, slot }] : [],
  };
}
