// Bond perception from coordinates, for the atoms a file states no bonds for (PDB records, PDBQT poses). Two atoms are
// bonded when they are closer than the sum of their covalent radii plus a tolerance. Metals are never bonded (a
// coordination site is a ball), hydrogens bond to their nearest atom only, and two hydrogens never bond.
import { covalentRadius, isHydrogen, isMetal } from './elements';

const CELL = 2.7;
const TOLERANCE = 0.4;
const OVERLAP = 0.4;
const OFFSET = 2048;
const SPAN = 4096;

const cellOf = (v: number): number => Math.floor(v / CELL) + OFFSET;
const keyOf = (cx: number, cy: number, cz: number): number => (cx * SPAN + cy) * SPAN + cz;

/** Pairs of atom indices (a < b) bonded among `ids`, as a flat Int32Array [a0, b0, a1, b1, ...]. */
export function perceiveBonds(xyz: Float32Array, z: Uint8Array, ids: ArrayLike<number>): Int32Array {
  const grid = new Map<number, number[]>();
  for (let n = 0; n < ids.length; n += 1) {
    const i = ids[n]!;
    const key = keyOf(cellOf(xyz[3 * i]!), cellOf(xyz[3 * i + 1]!), cellOf(xyz[3 * i + 2]!));
    const bucket = grid.get(key);
    if (bucket) bucket.push(i);
    else grid.set(key, [i]);
  }
  const pairs: number[] = [];
  const nearestForHydrogen = new Map<number, { other: number; d2: number }>();
  const overlap2 = OVERLAP * OVERLAP;

  for (let n = 0; n < ids.length; n += 1) {
    const i = ids[n]!;
    const zi = z[i]!;
    if (isMetal(zi)) continue;
    const xi = xyz[3 * i]!;
    const yi = xyz[3 * i + 1]!;
    const zzi = xyz[3 * i + 2]!;
    const cx = cellOf(xi);
    const cy = cellOf(yi);
    const cz = cellOf(zzi);
    const ri = covalentRadius(zi);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (let m = 0; m < bucket.length; m += 1) {
            const j = bucket[m]!;
            if (j <= i) continue;
            const zj = z[j]!;
            if (isMetal(zj)) continue;
            if (isHydrogen(zi) && isHydrogen(zj)) continue;
            const ex = xyz[3 * j]! - xi;
            const ey = xyz[3 * j + 1]! - yi;
            const ez = xyz[3 * j + 2]! - zzi;
            const d2 = ex * ex + ey * ey + ez * ez;
            if (d2 < overlap2) continue;
            const reach = ri + covalentRadius(zj) + TOLERANCE;
            if (d2 > reach * reach) continue;
            if (isHydrogen(zi) || isHydrogen(zj)) {
              const h = isHydrogen(zi) ? i : j;
              const other = h === i ? j : i;
              const best = nearestForHydrogen.get(h);
              if (!best || d2 < best.d2) nearestForHydrogen.set(h, { other, d2 });
              continue;
            }
            pairs.push(i, j);
          }
        }
      }
    }
  }
  for (const [h, { other }] of nearestForHydrogen) pairs.push(Math.min(h, other), Math.max(h, other));
  return Int32Array.from(pairs);
}
