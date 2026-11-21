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
