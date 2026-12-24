// How a bond of a given order is drawn: one stick for a single bond, two parallel thin sticks for a double bond, three
// for a triple bond, a thick stick beside a thin one for an aromatic bond. The sticks sit side by side in the plane of the
// bond and its neighbour (so a ring's double bonds lie in the ring's plane), never one behind another. Only orders a file
// states are drawn: nothing here guesses an order from a length.
import { vcross, vdot, vlength, vnormalize, vscale, vsub } from './math';
import type { Vec3 } from './types';

export interface Stick {
  /** Distance of the stick's axis from the bond's axis, along the in-plane perpendicular. */
  offset: number;
  radius: number;
}

/**
 * The sticks that draw one bond whose single-bond radius is `radius`. Order 2 is two sticks, 3 three, 4 (aromatic) a thick
 * stick and a thinner one on the side of the ring. Anything else is a single stick.
 */
export function bondSticks(order: number, radius: number): Stick[] {
  switch (order) {
    case 2:
      return [
        { offset: -0.7 * radius, radius: 0.5 * radius },
        { offset: 0.7 * radius, radius: 0.5 * radius },
      ];
    case 3:
      return [
        { offset: -1.1 * radius, radius: 0.38 * radius },
        { offset: 0, radius: 0.38 * radius },
        { offset: 1.1 * radius, radius: 0.38 * radius },
      ];
    case 4:
      return [
        { offset: -0.45 * radius, radius: 0.6 * radius },
        { offset: 1.0 * radius, radius: 0.28 * radius },
      ];
    default:
      return [{ offset: 0, radius }];
  }
}

/**
 * The unit direction, perpendicular to the bond a to c and in the plane the neighbour defines, that points to the
 * neighbour's side. With no neighbour, or one on the bond's own line, any perpendicular will do (a stable one is chosen).
 */
export function inPlanePerpendicular(a: Vec3, c: Vec3, neighbour: Vec3 | null): Vec3 {
  const axis = vnormalize(vsub(c, a));
  if (neighbour) {
    const v = vsub(neighbour, a);
    const across = vsub(v, vscale(axis, vdot(axis, v)));
    if (vlength(across) > 1e-3) return vnormalize(across);
  }
  const helper: Vec3 = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return vnormalize(vcross(axis, helper));
}

/** One length of a bond that flows into its atoms: `from` and `to` are parts of the bond; the squared radius is `waist² + flare (s - at)²`. */
export interface Length {
  from: number;
  to: number;
  flare: number;
  at: number;
  /** The atom whose colour it takes; null for the straight part, whose colour changes half way. */
  end: 0 | 1 | null;
}

/** The cosine of the widest a neck is let to open round its atom, 50 degrees from the bond: wider reads as a trumpet, not as a join. */
const REACH_FLOOR = Math.cos((50 * Math.PI) / 180);

/**
 * How far round its atom a neck may reach without running into the neck of another bond: the cosine of half the smallest
 * angle between the bonds of the atom, whose unit directions are `directions`, and never wider than `REACH_FLOOR` allows.
 * Necks that never meet leave no crease in the light on the atom. A lone bond, and bonds at a wide angle, open to 50
 * degrees; bonds nearer than 100 degrees stop half way between them; bonds closer than a right angle do meet.
 */
export function neckRoom(directions: Vec3[]): number {
  let room = REACH_FLOOR;
  for (let i = 1; i < directions.length; i += 1) {
    for (let j = 0; j < i; j += 1) room = Math.max(room, Math.sqrt(Math.max(0, 1 + vdot(directions[i]!, directions[j]!)) / 2));
  }
  return Math.min(room, Math.SQRT1_2);
}

/**
 * A single bond that flows into its atoms (`ra` and `rb`, `length` apart): at each end a hyperboloid that touches the sphere
 * without a crease, at the angle its `neckRoom` allows, and runs out into a straight stick of radius `waist`. The atoms stay
 * where they are and as large as they are. Where there is no room for the straight part, the two necks meet at one waist.
 * Null where the spheres are too thin or too close even for that: such a bond is a plain stick.
 */
export function fillet(ra: number, rb: number, length: number, waist: number, roomA: number, roomB: number): Length[] | null {
  const ea = ra * ra - waist * waist;
  const eb = rb * rb - waist * waist;
  if (!(ea > 0 && eb > 0)) return null;
  // How far from its atom each neck ends.
  let sa = ea / (ra * roomA);
  let sb = eb / (rb * roomB);
  if (sa + sb > length) {
    sa = (length * Math.sqrt(ea)) / (Math.sqrt(ea) + Math.sqrt(eb));
    sb = length - sa;
  }
  // Where it begins: on the sphere, and three hundredths of an angstrom further in, where the end is hidden.
  const xa = ea / sa;
  const xb = eb / sb;
  if (!(xa < 0.8 * sa && xb < 0.8 * sb)) return null;
  const inside = 0.03;
  const lengths: Length[] = [
    { from: (xa - inside) / length, to: sa / length, flare: xa / (sa - xa), at: sa - xa + inside, end: 0 },
    { from: 1 - sb / length, to: 1 - (xb - inside) / length, flare: xb / (sb - xb), at: 0, end: 1 },
  ];
  // The straight part reaches a hair into both necks, so that no gap opens between them.
  if (length - sa - sb > 1e-6) lengths.push({ from: (sa - 0.002) / length, to: 1 - (sb - 0.002) / length, flare: 0, at: 0, end: null });
  return lengths;
}
