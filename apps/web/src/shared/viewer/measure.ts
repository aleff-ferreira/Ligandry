// Measuring between atoms the person picked, and the order the keyboard walks the atoms in. Pure functions: the controller
// calls them, the tests pin them. Distances are in angstroms and angles in degrees, and a measurement is only ever the
// geometry of the coordinates in the file: it is not an interaction energy and says nothing about one.
import { vdistance, vdot, vlength, vsub } from './math';
import type { MeasureMode, Vec3 } from './types';

/** How many atoms a measurement needs. */
export const MEASURE_ATOMS: Record<MeasureMode, number> = { distance: 2, angle: 3 };

/** The angle a-vertex-c in degrees, or null when an arm has no length (two picks on the same atom). */
export function angleDegrees(a: Vec3, vertex: Vec3, c: Vec3): number | null {
  const u = vsub(a, vertex);
  const v = vsub(c, vertex);
  const lu = vlength(u);
  const lv = vlength(v);
  if (lu < 1e-9 || lv < 1e-9) return null;
  const cosine = Math.min(1, Math.max(-1, vdot(u, v) / (lu * lv)));
  return (Math.acos(cosine) * 180) / Math.PI;
}

export type Measurement = { kind: 'distance'; value: number } | { kind: 'angle'; value: number };

/** The measurement of the picked points once there are enough of them: distance between two, angle at the second of three. */
export function measurementOf(mode: MeasureMode, points: Vec3[]): Measurement | null {
  if (points.length < MEASURE_ATOMS[mode]) return null;
  if (mode === 'distance') return { kind: 'distance', value: vdistance(points[0]!, points[1]!) };
  const value = angleDegrees(points[0]!, points[1]!, points[2]!);
  return value === null ? null : { kind: 'angle', value };
}

export interface Candidate {
  /** Which list of atoms: 0 to `poseCounts.length - 1` are the poses, in order; then the pocket residues; then the receptor's hetero groups. */
  group: number;
  /** The atom's position in that list (for the hetero groups: its place in the receptor's picks). */
  index: number;
}

/** The receptor's hetero atoms (cofactors, metals, ions) among its picks, which also hold one sphere per C-alpha: the picks' centres and which of them are hetero atoms. */
export interface HeteroPicks {
  centers: Float32Array;
  indexes: readonly number[];
}

/** The positions of `indexes` of a list of centres, nearest to `focus` first; ties keep the order they were given in. */
function nearestFirst(centers: Float32Array, indexes: readonly number[], focus: Vec3 | null): number[] {
  const near = indexes.map((index) => {
    const dx = focus ? centers[3 * index]! - focus[0] : 0;
    const dy = focus ? centers[3 * index + 1]! - focus[1] : 0;
    const dz = focus ? centers[3 * index + 2]! - focus[2] : 0;
    return { index, d2: dx * dx + dy * dy + dz * dz };
  });
  near.sort((p, q) => p.d2 - q.d2 || p.index - q.index);
  return near.map((n) => n.index);
}

/**
 * The order the keyboard steps through the atoms: every atom of every docked pose first (in the file's order, which is the
 * order a person reads a molecule in), then the pocket residues' atoms, nearest to `focus` first (the ligand's centre, or the
 * box's), then the receptor's hetero atoms (a zinc, a cofactor) the same way. Ties keep the file's order, so the walk is the same every time.
 */
export function candidateOrder(poseCounts: number[], pocketCenters: Float32Array, pocketCount: number, focus: Vec3 | null, hetero?: HeteroPicks): Candidate[] {
  const out: Candidate[] = [];
  poseCounts.forEach((count, group) => {
    for (let index = 0; index < count; index += 1) out.push({ group, index });
  });
  const pocket = poseCounts.length;
  for (const index of nearestFirst(pocketCenters, Array.from({ length: pocketCount }, (_unused, i) => i), focus)) out.push({ group: pocket, index });
  if (hetero) for (const index of nearestFirst(hetero.centers, hetero.indexes, focus)) out.push({ group: pocket + 1, index });
  return out;
}

/** The next position when stepping through `total` items, wrapping at both ends; from no position (-1) `+1` is the first and `-1` the last. */
export function stepIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0) return delta === 1 ? 0 : total - 1;
  return (current + delta + total) % total;
}
