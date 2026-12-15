// One rotation-minimising frame per spline sample. Adjacent instances read identical endpoint
// attributes, including the derivative of the radius. No joint sphere cuts the highlight.
import { vdot, vnormalize, vsub, vscale, vcross, vlength } from '../math';
import { SPHERE_FLOATS, type PartData } from '../scene';
import type { Vec3 } from '../types';

export const FRAME_FLOATS = 12;

export function sweep(part: PartData) {
  const runs = part.stretches ?? [];
  if (!runs.length) return { spheres: part.spheres, segments: part.tube };
  const points = part.spheres;
  const segments = new Float32Array(part.tubeCount * FRAME_FLOATS * 2);
  const caps = new Float32Array((part.sphereCount - part.tubeCount + runs.length) * SPHERE_FLOATS);
  let point = 0, dest = 0, cap = 0;
  const xyz = (i: number): Vec3 => [points[i]!, points[i + 1]!, points[i + 2]!];
  for (const count of runs) {
    let normal: Vec3 = [0, 0, 0];
    let last: Vec3 = [0, 0, 1];
    for (let j = 0; j < count; j++, point += SPHERE_FLOATS) {
      const a = j === 0 ? point : point - SPHERE_FLOATS;
      const b = j + 1 === count ? point : point + SPHERE_FLOATS;
      const delta = vsub(xyz(b), xyz(a));
      const distance = vlength(delta);
      const t = distance > 1e-7 ? vscale(delta, 1 / distance) : last;
      const divisor = 1 + vdot(last, t);
      if (j === 0 || divisor < 1e-5) {
        normal = vnormalize(vcross(t, Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      } else {
        const k = vdot(normal, t) / divisor;
        normal = vnormalize(vsub(vsub(normal, vscale(last, k)), vscale(t, k)));
      }
      last = t;
      const slope = distance > 1e-7 ? (points[b + 3]! - points[a + 3]!) / distance : 0;
      segments.set(points.subarray(point, point + 4), dest);
      segments.set(t, dest + 4);
      segments[dest + 7] = slope;
      segments.set(normal, dest + 8);
      segments[dest + 11] = points[point + 4]!;
      dest += FRAME_FLOATS;
      if (j === 0 || j + 1 === count) {
        caps.set(points.subarray(point, point + SPHERE_FLOATS), cap);
        cap += SPHERE_FLOATS;
      } else {
        segments.copyWithin(dest, dest - FRAME_FLOATS, dest);
        dest += FRAME_FLOATS;
      }
    }
  }
  caps.set(points.subarray(point), cap);
  return { spheres: caps, segments };
}
