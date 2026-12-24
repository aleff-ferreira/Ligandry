// The contacts of a pose, as the viewer shows them. The server finds them and says how far apart each pair of atoms is; the viewer
// only shows where those two atoms stand in the files it holds, and it draws a line when the coordinates of those files give that
// very distance, never otherwise: a line that disagreed with the number beside it would be worse than none (UX_SPEC L7, L8).
import { isMetal, symbolOf, vdwRadius } from './elements';
import { PITCH_LIMIT, basisOf, fitDistance, type CameraLimits, type CameraState, type Viewport } from './camera';
import { clamp, vadd, vcross, vdistance, vdot, vlength, vnormalize, vscale, vsub } from './math';
import { atomAt, type Structure } from './structure';
import type { Vec3, ViewerContact } from './types';

/** How far the distance between two atoms of the files may be from the server's, which has two decimals, and still be that distance. */
export const AGREES = 0.01;

export interface PlacedContact {
  contact: ViewerContact;
  /** Atom indices in the receptor's file and the pose's. */
  receptorAtom: number;
  ligandAtom: number;
  /** Where they are: the receptor's atom, the pose's atom. */
  a: Vec3;
  b: Vec3;
  /** What their coordinates give, which is the server's number to within `AGREES`. */
  measured: number;
}

/** A residue as the page keys it: `A:LEU399`. */
/** The radius of what is looked at when a contact of this length is the subject, in angstroms. */
export const contactRadius = (length: number): number => Math.max(4.5, 0.75 * length + 3);

export const residueKey = (chain: string, name: string, seq: string | number, icode = ''): string => `${chain ? `${chain}:` : ''}${name}${seq}${icode}`;

/**
 * Where the pairs are in the two files. A pair whose atoms are not in the files, or whose distance the files do not give, is left
 * out. The pose's atom is the one of the element the server names whose distance to the receptor's atom is the server's; where two
 * atoms of the pose do equally well, the one the server counts as its own wins.
 */
export function placeContacts(receptor: Structure, ligand: Structure, pairs: readonly ViewerContact[]): PlacedContact[] {
  const residues = new Map<string, number>();
  receptor.residues.forEach((r, i) => residues.set(residueKey(r.chain, r.name, r.seq, r.icode), i));
  const out: PlacedContact[] = [];
  for (const contact of pairs) {
    const ri = residues.get(contact.residue);
    if (ri === undefined) continue;
    const residue = receptor.residues[ri]!;
    let receptorAtom = -1;
    for (let a = residue.start; a < residue.end; a += 1) {
      if (receptor.names[a] === contact.atom) {
        receptorAtom = a;
        break;
      }
    }
    if (receptorAtom < 0) continue;
    const a = atomAt(receptor, receptorAtom);
    const element = contact.ligandElement.toUpperCase();
    let best = -1;
    let bestError = Infinity;
    for (let i = 0; i < ligand.count; i += 1) {
      if (symbolOf(ligand.z[i]!).toUpperCase() !== element) continue;
      const error = Math.abs(vdistance(a, atomAt(ligand, i)) - contact.distance);
      if (error > AGREES) continue;
      const closer = error < bestError - 0.002;
      const tied = Math.abs(error - bestError) <= 0.002 && Math.abs(i - contact.ligandIndex) < Math.abs(best - contact.ligandIndex);
      if (best < 0 || closer || tied) {
        best = i;
        bestError = error;
      }
    }
    if (best < 0) continue;
    const b = atomAt(ligand, best);
    out.push({ contact, receptorAtom, ligandAtom: best, a, b, measured: vdistance(a, b) });
  }
  return out;
}

/** The pairs to draw: the nearest of each residue, and every pair of the residue in front. */
export function pairsToDraw(placed: readonly PlacedContact[], spot: string | null): PlacedContact[] {
  const nearest = new Map<string, PlacedContact>();
  for (const p of placed) {
    const known = nearest.get(p.contact.residue);
    if (!known || p.contact.distance < known.contact.distance) nearest.set(p.contact.residue, p);
  }
  const out = [...nearest.values()];
  if (spot) for (const p of placed) if (p.contact.residue === spot && !out.includes(p)) out.push(p);
  return out;
}

/** The nearest pair of a residue, which the label and the camera go to. */
export function nearestOf(placed: readonly PlacedContact[], residue: string): PlacedContact | null {
  let best: PlacedContact | null = null;
  for (const p of placed) if (p.contact.residue === residue && (!best || p.contact.distance < best.contact.distance)) best = p;
  return best;
}

const DASH = 0.6;
const PERIOD = 0.28;

/** The radius, in angstroms, a sphere of the pose's atom and a stick of the receptor's atom are drawn with: a line begins at their surface. */
const BALL = 0.25;
const STICK = 0.15;
const METAL = 0.62;

/**
 * A fine dashed line between two atoms, as short cylinders (`cylinder` in scene.ts). It begins at the surface of each atom as it is
 * drawn and not at its centre, so that it is seen where it is: between the two.
 */
export function dashes(pair: PlacedContact, ligand: Structure, receptor: Structure, radius: number, slot: number, layer: number): number[] {
  const { a, b } = pair;
  const length = vdistance(a, b);
  const direction = vnormalize(vsub(b, a));
  const zA = receptor.z[pair.receptorAtom]!;
  const startAt = (isMetal(zA) ? METAL : STICK) + 0.04;
  const endAt = BALL * vdwRadius(ligand.z[pair.ligandAtom]!) + 0.04;
  const span = length - startAt - endAt;
  if (span < 0.25) return [];
  const count = Math.max(2, Math.round(span / PERIOD));
  const period = span / count;
  const out: number[] = [];
  for (let k = 0; k < count; k += 1) {
    const from = startAt + k * period + (period * (1 - DASH)) / 2;
    const to = from + period * DASH;
    const p = vadd(a, vscale(direction, from));
    const q = vadd(a, vscale(direction, to));
    out.push(p[0], p[1], p[2], q[0], q[1], q[2], radius, slot, slot, layer, 0, 0);
  }
  return out;
}

/** The two angles of a camera that looks along `forward`: the eye stands on the opposite side of the target. */
function anglesOf(forward: Vec3): { yaw: number; pitch: number } {
  return { yaw: Math.atan2(-forward[0], -forward[2]), pitch: clamp(Math.asin(clamp(-forward[1], -1, 1)), -PITCH_LIMIT, PITCH_LIMIT) };
}

export interface Occluders {
  centers: Float32Array;
  radii: Float32Array;
  count: number;
}

/** How many atoms stand between the eye and the point `to` (within the reach of their own radius and a margin). */
export function blockers(eye: Vec3, to: Vec3, atoms: Occluders): number {
  const ray = vsub(to, eye);
  const length = vlength(ray);
  if (length < 1e-6) return 0;
  const dir = vscale(ray, 1 / length);
  let n = 0;
  for (let i = 0; i < atoms.count; i += 1) {
    const rel: Vec3 = [atoms.centers[3 * i]! - eye[0], atoms.centers[3 * i + 1]! - eye[1], atoms.centers[3 * i + 2]! - eye[2]];
    const along = vdot(rel, dir);
    if (along < 0 || along > length - 0.5) continue;
    if (vlength(vsub(rel, vscale(dir, along))) < atoms.radii[i]! + 0.3) n += 1;
  }
  return n;
}

/**
 * The camera that shows the contact between `a` and `b` across the view, from the one the person has now. The contact line is made
 * square to the way they look, by turning as little as that takes; then the view is turned about the line, to a side where fewer
 * atoms stand between the eye and the contact, so long as that costs little turning. The contact is at the middle of the view, and
 * the camera comes no nearer than the contact needs and goes no farther than it already is, unless it is far away.
 */
export function contactView(from: CameraState, a: Vec3, b: Vec3, viewport: Viewport, atoms: Occluders, limits: CameraLimits): CameraState {
  const line = vsub(b, a);
  const length = vlength(line);
  const u = length > 1e-6 ? vscale(line, 1 / length) : ([1, 0, 0] as Vec3);
  const middle = vscale(vadd(a, b), 0.5);
  const forward = basisOf(from).forward;
  let flat = vsub(forward, vscale(u, vdot(forward, u)));
  if (vlength(flat) < 0.2) flat = vcross(u, Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  flat = vnormalize(flat);

  const fit = fitDistance(contactRadius(length), viewport);
  const least = fitDistance(0.6 * length + 1.5, viewport);
  const distance = clamp(from.distance > 1.5 * fit ? fit : Math.min(from.distance, fit), least, limits.maxDistance);

  let best = { forward: flat, score: Infinity };
  for (const degrees of [0, 20, -20, 40, -40, 60, -60, 80, -80, 180]) {
    const turn = (degrees * Math.PI) / 180;
    const way = vadd(vscale(flat, Math.cos(turn)), vscale(vcross(u, flat), Math.sin(turn)));
    const score = blockers(vsub(middle, vscale(way, distance)), middle, atoms) + (0.8 * Math.abs(turn)) / (Math.PI / 2);
    if (score < best.score - 1e-9) best = { forward: way, score };
  }
  const { yaw, pitch } = anglesOf(best.forward);
  return { target: middle, yaw, pitch, distance: clamp(distance, limits.minDistance, limits.maxDistance) };
}
