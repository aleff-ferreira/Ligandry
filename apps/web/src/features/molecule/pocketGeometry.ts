// The geometry of the pocket map, from the files. The pose is laid on the plane it extends most in, and every residue that touches it is
// given the direction, in that plane, in which it lies from the middle of the pose. The server's contacts say which atom of the pose each residue
// touches and how far away; where the two atoms stand is read from the files, and only those pairs whose distance the files give are used
// (the same test the 3D view makes before it draws a line).
import type { PocketGeometry } from "../../shared/chem";
import { nearestOf, parseStructure, placeContacts, symbolOf, type ViewerContact } from "../../shared/viewer";

/** A single atom has no plane to lie in. */
const ATOMS_FOR_A_PLANE = 2;

type V = [number, number, number];

const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The axes of a symmetric 3x3 matrix, the one of the largest eigenvalue first (the method of Jacobi: rotations that clear the off-diagonal). */
export function principalAxes(matrix: number[][]): V[] {
  const a = matrix.map((row) => [...row]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 40; sweep += 1) {
    let p = 0;
    let q = 1;
    let big = Math.abs(a[0]![1]!);
    for (const [i, j] of [[0, 2], [1, 2]] as const) {
      if (Math.abs(a[i]![j]!) > big) {
        big = Math.abs(a[i]![j]!);
        p = i;
        q = j;
      }
    }
    if (big < 1e-14) break;
    const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
    const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
    const c = 1 / Math.sqrt(t * t + 1);
    const s = t * c;
    for (let k = 0; k < 3; k += 1) {
      const kp = a[k]![p]!;
      const kq = a[k]![q]!;
      a[k]![p] = c * kp - s * kq;
      a[k]![q] = s * kp + c * kq;
    }
    for (let k = 0; k < 3; k += 1) {
      const pk = a[p]![k]!;
      const qk = a[q]![k]!;
      a[p]![k] = c * pk - s * qk;
      a[q]![k] = s * pk + c * qk;
    }
    for (let k = 0; k < 3; k += 1) {
      const kp = v[k]![p]!;
      const kq = v[k]![q]!;
      v[k]![p] = c * kp - s * kq;
      v[k]![q] = s * kp + c * kq;
    }
  }
  return [0, 1, 2].sort((i, j) => a[j]![j]! - a[i]![i]!).map((i) => [v[0]![i]!, v[1]![i]!, v[2]![i]!] as V);
}

/** `count` directions spread evenly over a sphere (a Fibonacci lattice). */
function directions(count: number): V[] {
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: count }, (_, i): V => {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    return [Math.cos(golden * i) * r, y, Math.sin(golden * i) * r];
  });
}

/** The directions the map's view is looked for in: at most, at least, and as many as a budget of pairs of atoms allows (about a tenth of a second). */
const MOST_VIEWS = 400;
const LEAST_VIEWS = 24;
const PAIR_BUDGET = 12_000_000;

/**
 * The direction to look at a pose along, so that its atoms lie least on top of each other. Every pair of atoms is judged by what is left of
 * its distance in the picture: a bond seen end-on, or a ring seen edge-on, is a pair whose atoms fall together. The plane the pose extends
 * most in is the first guess and the tie-break, which a flexible molecule whose rings are turned every way does not follow: there, the
 * view is the one in which the fewest atoms are hidden.
 */
export function clearestView(atoms: readonly V[], flat: V): V {
  const n = atoms.length;
  // Every direction costs every pair of atoms: a big molecule (a peptide) is looked at from fewer directions, so that the page is never held up.
  const views = Math.max(LEAST_VIEWS, Math.min(MOST_VIEWS, 40 + 6 * n, Math.floor(PAIR_BUDGET / Math.max(1, (n * (n - 1)) / 2))));
  const aside = (d: V): [V, V] => {
    const helper: V = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = norm(cross(d, helper));
    return [u, cross(d, u)];
  };
  // How far apart every pair is in space, which no view changes, and how far apart the picture must keep it.
  const first: number[] = [];
  const second: number[] = [];
  const wanted: number[] = [];
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      first.push(i);
      second.push(j);
      wanted.push(Math.min(Math.hypot(atoms[i]![0] - atoms[j]![0], atoms[i]![1] - atoms[j]![1], atoms[i]![2] - atoms[j]![2]), 1.5));
    }
  }
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const cost = (d: V): number => {
    const [u, w] = aside(d);
    for (let i = 0; i < n; i += 1) {
      xs[i] = dot(atoms[i]!, u);
      ys[i] = dot(atoms[i]!, w);
    }
    let penalty = 0;
    for (let k = 0; k < wanted.length; k += 1) {
      const dx = xs[first[k]!]! - xs[second[k]!]!;
      const dy = ys[first[k]!]! - ys[second[k]!]!;
      const near = wanted[k]!;
      const seen2 = dx * dx + dy * dy;
      if (seen2 < near * near) penalty += (1 - Math.sqrt(seen2) / near) ** 2;
    }
    return penalty + 0.4 * (1 - Math.abs(dot(d, flat)));
  };
  let best = flat;
  let least = cost(flat);
  for (const d of directions(views)) {
    const c = cost(d);
    if (c < least - 1e-9) {
      least = c;
      best = d;
    }
  }
  return best;
}

/**
 * The pose and its pocket in the plane, or null when the files do not allow one (the pose is not an SDF, which is where the bonds are,
 * or the receptor is empty, or the pose is a single atom). Seen from the side away from the residues that touch it, as a picture of the pose
 * with its pocket behind it: the same view for the same files.
 */
export function pocketGeometry(poseText: string, receptorText: string, pairs: readonly ViewerContact[]): PocketGeometry | null {
  const pose = parseStructure(poseText);
  const receptor = parseStructure(receptorText);
  if (pose.format !== "sdf" || !pose.statedBonds || receptor.count === 0) return null;
  const heavy: number[] = [];
  const index = new Map<number, number>();
  for (let i = 0; i < pose.count; i += 1) {
    if (pose.z[i] === 1) continue;
    index.set(i, heavy.length);
    heavy.push(i);
  }
  if (heavy.length < ATOMS_FOR_A_PLANE) return null;
  const at = (i: number): V => [pose.xyz[3 * i]!, pose.xyz[3 * i + 1]!, pose.xyz[3 * i + 2]!];
  const centre = heavy.reduce<V>((s, i) => [s[0] + at(i)[0] / heavy.length, s[1] + at(i)[1] / heavy.length, s[2] + at(i)[2] / heavy.length], [0, 0, 0]);
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const i of heavy) {
    const d = sub(at(i), centre);
    for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) covariance[r]![c]! += d[r]! * d[c]!;
  }
  const [long, , first] = principalAxes(covariance);
  const flat = clearestView(heavy.map((i) => sub(at(i), centre)), first!);
  const placed = placeContacts(receptor, pose, pairs);
  // The viewer stands on the side where the residues are not: they lie behind the pose.
  let toward = 0;
  for (const p of placed) toward += dot(sub(p.a, centre), flat!);
  const view: V = toward > 0 ? [-flat[0], -flat[1], -flat[2]] : flat;
  // The long way of the picture is across the page: the in-plane direction the atoms are most spread along.
  let across = norm(sub(long!, [view[0] * dot(long!, view), view[1] * dot(long!, view), view[2] * dot(long!, view)]));
  const spreadOn = (d: V) => heavy.reduce((s, i) => s + dot(sub(at(i), centre), d) ** 2, 0);
  const other = cross(view, across);
  if (spreadOn(other) > spreadOn(across)) across = other;
  const right = across;
  const up = cross(view, right);
  const plane = (p: V): { x: number; y: number } => {
    const d = sub(p, centre);
    return { x: dot(d, right), y: -dot(d, up) };
  };
  const residues: Record<string, { atom: number; angle: number }> = {};
  const keys = new Set(placed.map((p) => p.contact.residue));
  for (const residue of keys) {
    const pair = nearestOf(placed, residue);
    const atom = pair ? index.get(pair.ligandAtom) : undefined;
    if (!pair || atom === undefined) continue;
    let v = plane(pair.a);
    // A residue that touches from straight above or below the pose has no direction in the plane of its own: it takes that of the atom it touches.
    if (Math.hypot(v.x, v.y) < 0.5) v = plane(pair.b);
    residues[residue] = { atom, angle: Math.atan2(v.y, v.x) };
  }
  const bonds: Array<{ a: number; b: number; order: number }> = [];
  for (let k = 0; k < pose.statedBonds.length; k += 2) {
    const a = index.get(pose.statedBonds[k]!);
    const b = index.get(pose.statedBonds[k + 1]!);
    if (a !== undefined && b !== undefined) bonds.push({ a, b, order: pose.bondOrders?.[k / 2] ?? 1 });
  }
  return {
    atoms: heavy.map((i) => ({ ...plane(at(i)), element: symbolOf(pose.z[i]!) })),
    bonds,
    residues,
  };
}
