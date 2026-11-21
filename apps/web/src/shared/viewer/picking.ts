// CPU picking: a ray against the spheres the scene draws. A few tens of thousands of spheres is a fraction of a
// millisecond, so there is no picking buffer and no extra render pass.
import type { Ray } from './camera';

/** Distance along the ray to the nearest intersection with a sphere in front of the origin, or null. */
export function raySphere(ray: Ray, cx: number, cy: number, cz: number, radius: number): number | null {
  const ox = cx - ray.origin[0];
  const oy = cy - ray.origin[1];
  const oz = cz - ray.origin[2];
  const b = ox * ray.dir[0] + oy * ray.dir[1] + oz * ray.dir[2];
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const near = b - root;
  if (near > 0) return near;
  const far = b + root;
  return far > 0 ? far : null;
}

export interface Hit {
  index: number;
  t: number;
}

/**
 * The nearest sphere the ray passes through. `centers` holds x, y, z per sphere. `minRadius` widens small spheres so a thin
 * stick stays easy to point at (the caller derives it from a pixel size at the sphere's depth). Hits nearer than `minT`
 * along the ray are ignored (parts the view has faded out cannot be picked).
 */
export function pickNearest(ray: Ray, centers: Float32Array, radii: Float32Array, count: number, minRadius = 0, minT = 0): Hit | null {
  let best: Hit | null = null;
  for (let i = 0; i < count; i += 1) {
    const t = raySphere(ray, centers[3 * i]!, centers[3 * i + 1]!, centers[3 * i + 2]!, Math.max(radii[i]!, minRadius));
    if (t !== null && t >= minT && (best === null || t < best.t)) best = { index: i, t };
  }
  return best;
}
