// From parsed structures to the instances the renderer draws: spheres (atoms), rods (bonds, a surface of revolution each)
// and the frames of the backbone ribbon. The GPU side is three instanced draws and the picking side is one list of spheres.
// Nothing here touches the DOM or WebGL: it is plain arrays in, typed arrays out, which is what the unit tests check.
import { perceiveBonds } from './bonds';
import { bondSticks, fillet, inPlanePerpendicular, neckRoom } from './bondshape';
import { isHydrogen, isMetal, symbolOf, vdwRadius } from './elements';
import { insideBox } from './box';
import { POCKET_CUTOFF, POSE_LAYERS, STICK_RESIDUES } from './limits';

export { POSE_LAYERS };
import { elementSlot, SLOT } from './palette';
import { rampSlot } from './ramp';
import { isPolymerResidue, isWaterResidue, type Structure } from './structure';
import { RIBBON_FLOATS, sweepRibbon, traceline } from './ribbon';
import { assignSecondary, COIL, type Backbone } from './secondary';
import { vadd, vdistance, vlerp, vnormalize, vscale, vsub } from './math';
import { countRoles, type RoleCounts } from './roles';
import { roleShapes } from './roleshapes';
import type { PickInfo, PoseRolesInput, Vec3, ViewerBox, ViewerColorBy } from './types';

/** Draw layers: a layer has one opacity, so a pose can fade in while another fades out. */
export const LAYER = { RECEPTOR: 0, BOX: 1, POSE: 2, SELECTION: 9 } as const;
export const LAYER_COUNT = 10;
/** How many poses can be drawn at once (layers 2 to 8). */


const STICK_RADIUS = 0.15;
const LIGAND_BOND_RADIUS = 0.18;
/** The waist of a bond that flares into its atoms, as a part of the radius of a straight one. */
const SLIM = 0.82;
const COFACTOR_RADIUS = 0.18;
const BALL_SCALE = 0.25;
const METAL_RADIUS = 0.62;
// A chain break: consecutive trace points further apart than this are not joined (3.8 for a C-alpha, ~6 for a C4').
const PROTEIN_BREAK = 4.7;
const NUCLEIC_BREAK = 8.5;
const COFACTOR_ATOMS = 6000;
/** Packs an ordered pair of atom indices into one number (a structure has far fewer atoms than this). */
const BOND_KEY = 1_000_000;

export interface PickSet {
  /** x, y, z per pickable sphere. */
  centers: Float32Array;
  radii: Float32Array;
  count: number;
  describe: (index: number) => PickInfo;
}

export interface PartData {
  id: string;
  /** x, y, z, radius, slot, layer. */
  spheres: Float32Array;
  sphereCount: number;
  /** ax, ay, az, bx, by, bz, radius at the waist, slotA, slotB, layer, how fast the square of the radius grows, where the waist is. */
  cylinders: Float32Array;
  cylinderCount: number;
  /** Pairs of frames the section of the backbone is swept between (ribbon.ts). */
  ribbon: Float32Array;
  ribbonCount: number;
  picks: PickSet;
  center: Vec3;
  radius: number;
}

export const SPHERE_FLOATS = 6;
export const CYLINDER_FLOATS = 12;
/** The radius of a contact dot, in angstroms. */
export const DOT_RADIUS = 0.24;

class Builder {
  private spheres: number[] = [];
  private cylinders: number[] = [];
  /** The frames of the backbone, appended by `sweepRibbon`. */
  readonly ribbon: number[] = [];
  private marks: number[] = [];
  private pickCenters: number[] = [];
  private pickRadii: number[] = [];
  private refs: number[] = [];

  sphere(x: number, y: number, z: number, r: number, slot: number, layer: number): void {
    this.spheres.push(x, y, z, r, slot, layer);
  }

  cylinder(a: Vec3, b: Vec3, r: number, slotA: number, slotB: number, layer: number, flare = 0, waist = 0): void {
    this.cylinders.push(a[0], a[1], a[2], b[0], b[1], b[2], r, slotA, slotB, layer, flare, waist);
  }

  /** Something the part's bounds must hold that is not a sphere of it (a point of the backbone). */
  mark(p: Vec3, r: number): void {
    this.marks.push(p[0], p[1], p[2], r);
  }

  pick(x: number, y: number, z: number, r: number, ref: number): void {
    this.pickCenters.push(x, y, z);
    this.pickRadii.push(r);
    this.refs.push(ref);
  }

  finish(id: string, describe: (ref: number) => PickInfo): PartData {
    const spheres = Float32Array.from(this.spheres);
    const refs = this.refs;
    let center: Vec3 = [0, 0, 0];
    let radius = 0;
    const count = spheres.length / SPHERE_FLOATS;
    const held = this.marks;
    for (let i = 0; i < count; i += 1) held.push(...spheres.subarray(i * SPHERE_FLOATS, i * SPHERE_FLOATS + 4));
    if (held.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (let o = 0; o < held.length; o += 4) {
        const r = held[o + 3]!;
        minX = Math.min(minX, held[o]! - r);
        minY = Math.min(minY, held[o + 1]! - r);
        minZ = Math.min(minZ, held[o + 2]! - r);
        maxX = Math.max(maxX, held[o]! + r);
        maxY = Math.max(maxY, held[o + 1]! + r);
        maxZ = Math.max(maxZ, held[o + 2]! + r);
      }
      center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
      // The farthest point of anything held from the centre: tighter than the half diagonal of the box around everything.
      for (let o = 0; o < held.length; o += 4) {
        radius = Math.max(radius, Math.hypot(held[o]! - center[0], held[o + 1]! - center[1], held[o + 2]! - center[2]) + held[o + 3]!);
      }
    }
    return {
      id,
      spheres,
      sphereCount: count,
      cylinders: Float32Array.from(this.cylinders),
      cylinderCount: this.cylinders.length / CYLINDER_FLOATS,
      ribbon: Float32Array.from(this.ribbon),
      ribbonCount: this.ribbon.length / RIBBON_FLOATS,
      picks: { centers: Float32Array.from(this.pickCenters), radii: Float32Array.from(this.pickRadii), count: refs.length, describe: (i) => describe(refs[i]!) },
      center,
      radius,
    };
  }
}

const atomXyz = (s: Structure, i: number): Vec3 => [s.xyz[3 * i]!, s.xyz[3 * i + 1]!, s.xyz[3 * i + 2]!];

function residueLabel(s: Structure, residueIndex: number): string {
  const r = s.residues[residueIndex]!;
  return `${r.name} ${r.seq}${r.icode}`;
}

function describeAtom(s: Structure, atom: number, pose: string | null): PickInfo {
  const residue = s.residues[s.residueOf[atom]!]!;
  return { kind: 'atom', element: symbolOf(s.z[atom]!), atom: s.names[atom]!, residue: residueLabel(s, s.residueOf[atom]!), chain: residue.chain, ...(residue.blankChain ? { blankChain: true } : {}), seq: residue.seq, xyz: atomXyz(s, atom), pose };
}

/** Indices of the atoms of a residue range, optionally without hydrogens. */
function atomsOf(s: Structure, residueIndices: ArrayLike<number>, hydrogens: boolean): number[] {
  const out: number[] = [];
  for (let k = 0; k < residueIndices.length; k += 1) {
    const r = s.residues[residueIndices[k]!]!;
    for (let a = r.start; a < r.end; a += 1) if (hydrogens || !isHydrogen(s.z[a]!)) out.push(a);
  }
  return out;
}

// Steps of the ribbon between two residues: enough that a pocket filling the screen shows no facet, fewer on a large complex.
const SUBDIVISIONS = [
  { upTo: 1500, sub: 12 },
  { upTo: 4000, sub: 8 },
  { upTo: Infinity, sub: 4 },
];

interface PolymerTraces {
  /** Per chain: the anchor atom (C-alpha, or C4' for nucleic acids) of every polymer residue, in order. */
  traces: Map<string, { idx: number[]; nucleic: boolean }>;
  /** The residues (indices into `s.residues`) that belong to a polymer chain and have an anchor. */
  residues: Set<number>;
}

/** The polymer chains of a structure as traces. Hetero groups that are not polymer residues (a ligand, a cofactor) have none. */
function polymerTraces(s: Structure): PolymerTraces {
  const traces = new Map<string, { idx: number[]; nucleic: boolean }>();
  const residues = new Set<number>();
  for (let ri = 0; ri < s.residues.length; ri += 1) {
    const res = s.residues[ri]!;
    if (res.hetero && !isPolymerResidue(res.name)) continue;
    let anchor = -1;
    let nucleic = false;
    for (let a = res.start; a < res.end; a += 1) {
      const name = s.names[a]!;
      if (name === 'CA' && s.z[a] === 6) {
        anchor = a;
        break;
      }
      if (name === "C4'") {
        anchor = a;
        nucleic = true;
        break;
      }
    }
    if (anchor < 0) continue;
    const entry = traces.get(res.chain) ?? { idx: [], nucleic };
    entry.idx.push(anchor);
    traces.set(res.chain, entry);
    residues.add(ri);
  }
  return { traces, residues };
}

/** The backbone atoms of the residue an anchor atom belongs to. */
function backboneOf(s: Structure, anchor: number, joined: boolean): Backbone {
  const found: Backbone = { ca: atomXyz(s, anchor), n: null, c: null, o: null, joined };
  const { start, end } = s.residues[s.residueOf[anchor]!]!;
  for (let a = start; a < end; a += 1) {
    const name = s.names[a];
    if (name === 'N') found.n ??= atomXyz(s, a);
    else if (name === 'C') found.c ??= atomXyz(s, a);
    else if (name === 'O') found.o ??= atomXyz(s, a);
  }
  return found;
}

export interface ReceptorBuild {
  part: PartData;
  chains: number;
  cofactors: string[];
}

/**
 * The receptor as the viewer draws it by default: a slender backbone ribbon per chain, and the hetero groups as sticks. With `colorBy` the backbone takes, at
 * each step, the ramp colour of the number its nearest residue carries in the B-factor column (the fluctuation of that residue in a CABS-flex model).
 */
export function buildReceptor(s: Structure, colorBy: Pick<ViewerColorBy, 'min' | 'max'> | null = null, soft = false): ReceptorBuild {
  const b = new Builder();
  // Pickable spheres: one per C-alpha (kind residue), then one per hetero atom (kind atom). `refs` index `picked`.
  const picked: { kind: 'residue' | 'atom'; atom: number }[] = [];

  const { traces, residues: traced } = polymerTraces(s);
  const total = [...traces.values()].reduce((n, t) => n + t.idx.length, 0);
  // A software rasteriser draws every vertex on the CPU: half the steps, and the smooth normals of the ribbon carry the shading.
  const whole = SUBDIVISIONS.find((t) => total <= t.upTo)!.sub;
  const sub = soft ? Math.max(2, Math.ceil(whole / 2)) : whole;

  // The whole model is classed at once: a strand of one chain can be paired with a strand of another.
  const stretches: { atoms: number[]; slot: number; first: number; nucleic: boolean }[] = [];
  const backbone: Backbone[] = [];
  /** Where in `backbone` the residues of proteins are: a nucleotide has no N, C or O to class by, and must not thin out the test of a model that has them. */
  const protein: number[] = [];
  let chainNumber = 0;
  for (const [, trace] of traces) {
    const slot = SLOT.CHAIN0 + (chainNumber % 4);
    chainNumber += 1;
    trace.idx.forEach((a, i) => {
      const before = trace.idx[i - 1];
      const joined = before !== undefined && vdistance(atomXyz(s, before), atomXyz(s, a)) <= (trace.nucleic ? NUCLEIC_BREAK : PROTEIN_BREAK);
      if (joined) stretches[stretches.length - 1]!.atoms.push(a);
      else stretches.push({ atoms: [a], slot, first: backbone.length, nucleic: trace.nucleic });
      if (!trace.nucleic) protein.push(backbone.length);
      backbone.push(backboneOf(s, a, joined));
      b.mark(atomXyz(s, a), 0.4);
      b.pick(s.xyz[3 * a]!, s.xyz[3 * a + 1]!, s.xyz[3 * a + 2]!, 1.1, picked.length);
      picked.push({ kind: 'residue', atom: a });
    });
  }
  // The model is classed by its protein alone; whatever else the trace runs through is a coil.
  const classes = new Uint8Array(backbone.length).fill(COIL);
  assignSecondary(protein.map((i) => backbone[i]!)).forEach((kind, k) => {
    classes[protein[k]!] = kind;
  });
  for (const { atoms, slot, first, nucleic } of stretches) {
    // The slot of a residue: the chain's tint, or the ramp colour of the value its C-alpha (or C4') carries.
    const slotOf = (i: number): number => (colorBy ? rampSlot(s.bfactor[atoms[i]!] ?? 0, colorBy.min, colorBy.max) : slot);
    sweepRibbon(b.ribbon, atoms.map((a) => atomXyz(s, a)), nucleic ? atoms.map(() => COIL) : classes.subarray(first, first + atoms.length), slotOf, sub, LAYER.RECEPTOR);
  }

  // Hetero groups kept in the receptor file (cofactors, metals, ions): sticks with element colours. A HETATM record that is no
  // standard residue is one. So is a residue written as ATOM that no trace runs through (no C-alpha, no C4') and that is no water:
  // the prepared receptor is a PDBQT converted to PDB with its record names kept, and a PDBQT writes a zinc, a calcium or a kept
  // cofactor as ATOM like the protein. Left out, those were invisible (and missing from the legend), while the dot surface is
  // computed around every heavy atom and so floated around them.
  const hetResidues: number[] = [];
  const cofactors: string[] = [];
  for (let ri = 0; ri < s.residues.length; ri += 1) {
    const res = s.residues[ri]!;
    if (isPolymerResidue(res.name)) continue;
    if (!res.hetero && (traced.has(ri) || isWaterResidue(res.name))) continue;
    hetResidues.push(ri);
    if (!cofactors.includes(res.name)) cofactors.push(res.name);
  }
  const hetAtoms = atomsOf(s, hetResidues, false).slice(0, COFACTOR_ATOMS);
  const bonds = bondsAmong(s, hetAtoms);
  for (const a of hetAtoms) {
    const z = s.z[a]!;
    const slot = z === 6 ? SLOT.CARBON_COFACTOR : elementSlot(z);
    const r = isMetal(z) ? METAL_RADIUS : COFACTOR_RADIUS;
    b.sphere(s.xyz[3 * a]!, s.xyz[3 * a + 1]!, s.xyz[3 * a + 2]!, r, slot, LAYER.RECEPTOR);
    b.pick(s.xyz[3 * a]!, s.xyz[3 * a + 1]!, s.xyz[3 * a + 2]!, Math.max(r, 0.35), picked.length);
    picked.push({ kind: 'atom', atom: a });
  }
  emitBonds(b, s, bonds, COFACTOR_RADIUS, LAYER.RECEPTOR, (z) => (z === 6 ? SLOT.CARBON_COFACTOR : elementSlot(z)), true);

  const part = b.finish('receptor', (ref) => {
    const p = picked[ref]!;
    if (p.kind === 'atom') return describeAtom(s, p.atom, null);
    const info = describeAtom(s, p.atom, null);
    return { ...info, kind: 'residue', value: colorBy ? (s.bfactor[p.atom] ?? null) : null };
  });
  return { part, chains: s.stats.chains.length, cofactors };
}

/** Bonds as atom index pairs, and the order of each (1 for a bond whose order the file does not state). */
interface BondList {
  pairs: Int32Array;
  orders: Uint8Array;
}

/** Stated bonds among `atoms` where the file gave any, perceived from distances otherwise. */
function bondsAmong(s: Structure, atoms: number[]): BondList {
  // An SDF states every bond it has; a PDB's CONECT records usually cover only some, so distances fill in the rest.
  if (s.format === 'sdf' && s.statedBonds) return { pairs: s.statedBonds, orders: s.bondOrders ?? new Uint8Array(s.statedBonds.length / 2).fill(1) };
  const perceived = perceiveBonds(s.xyz, s.z, atoms);
  if (!s.statedBonds) return { pairs: perceived, orders: new Uint8Array(perceived.length / 2).fill(1) };
  const inSet = new Set(atoms);
  const pairs: number[] = Array.from(perceived);
  const orders: number[] = new Array<number>(perceived.length / 2).fill(1);
  const index = new Map<number, number>();
  for (let i = 0; i < perceived.length; i += 2) index.set(perceived[i]! * BOND_KEY + perceived[i + 1]!, i / 2);
  for (let i = 0; i < s.statedBonds.length; i += 2) {
    const a = s.statedBonds[i]!;
    const c = s.statedBonds[i + 1]!;
    if (!inSet.has(a) || !inSet.has(c)) continue;
    const order = s.bondOrders?.[i / 2] ?? 1;
    const known = index.get(a * BOND_KEY + c);
    if (known !== undefined) orders[known] = order;
    else {
      pairs.push(a, c);
      orders.push(order);
    }
  }
  return { pairs: Int32Array.from(pairs), orders: Uint8Array.from(orders) };
}

/**
 * Sticks for bonds. With `drawOrders`, a double bond is two parallel sticks, a triple three and an aromatic one a thick
 * stick and a thin one (see bondshape.ts); without it every bond is one stick, which is all that is known of a bond whose
 * order was perceived from a distance. `ball` gives the radius an atom is drawn with: a single bond then flows into its atoms.
 */
function emitBonds(b: Builder, s: Structure, list: BondList, radius: number, layer: number, slotOf: (z: number) => number, drawOrders = false, ball: ((z: number) => number) | null = null): void {
  const { pairs, orders } = list;
  const neighbours = new Map<number, number[]>();
  if (drawOrders) {
    for (let i = 0; i < pairs.length; i += 2) {
      for (const [x, y] of [[pairs[i]!, pairs[i + 1]!], [pairs[i + 1]!, pairs[i]!]] as const) {
        const known = neighbours.get(x);
        if (known) known.push(y);
        else neighbours.set(x, [y]);
      }
    }
  }
  // A neighbour of either end that is not the other end; heavy atoms first (a hydrogen lies in the plane only by chance).
  const neighbourOf = (a: number, c: number): Vec3 | null => {
    for (const [end, other] of [[a, c], [c, a]] as const) {
      const candidates = (neighbours.get(end) ?? []).filter((n) => n !== other);
      const pick = candidates.find((n) => !isHydrogen(s.z[n]!)) ?? candidates[0];
      if (pick !== undefined) return atomXyz(s, pick);
    }
    return null;
  };
  const roomAt = (a: number): number => neckRoom((neighbours.get(a) ?? []).map((n) => vnormalize(vsub(atomXyz(s, n), atomXyz(s, a)))));
  for (let i = 0; i < pairs.length; i += 2) {
    const a = pairs[i]!;
    const c = pairs[i + 1]!;
    const order = drawOrders ? orders[i / 2]! : 1;
    const pa = atomXyz(s, a);
    const pc = atomXyz(s, c);
    const slotA = slotOf(s.z[a]!);
    const slotC = slotOf(s.z[c]!);
    if (order < 2 || order > 4) {
      const f = ball && fillet(ball(s.z[a]!), ball(s.z[c]!), vdistance(pa, pc), SLIM * radius, roomAt(a), roomAt(c));
      if (!f) b.cylinder(pa, pc, radius, slotA, slotC, layer);
      for (const part of f ?? []) {
        b.cylinder(vlerp(pa, pc, part.from), vlerp(pa, pc, part.to), SLIM * radius, part.end === 1 ? slotC : slotA, part.end === 0 ? slotA : slotC, layer, part.flare, part.at);
      }
      continue;
    }
    const perp = inPlanePerpendicular(pa, pc, neighbourOf(a, c));
    for (const stick of bondSticks(order, radius)) {
      const shift = vscale(perp, stick.offset);
      b.cylinder(vadd(pa, shift), vadd(pc, shift), stick.radius, slotA, slotC, layer);
    }
  }
}

export interface PocketSeeds {
  /** Positions of ligand atoms (every pose drawn), as x, y, z triples. */
  ligand: Float32Array;
  box: ViewerBox | null;
}

export interface PocketSelection {
  residues: number[];
  /** More residues qualified than the cap allows; the nearest were kept. */
  capped: boolean;
  qualified: number;
  focus: Vec3 | null;
}

/**
 * The residues drawn as sticks: those with a heavy atom within `cutoff` of a ligand atom. With no ligand (the pocket step) the
 * residues with a heavy atom inside the search box instead: once a molecule is shown the box is only an outline, because every
 * residue inside it would bury the molecule. If more than `cap` qualify, the nearest to the focus point are kept.
 */
export function selectPocket(s: Structure, seeds: PocketSeeds, cutoff = POCKET_CUTOFF, cap = STICK_RESIDUES): PocketSelection {
  const ligandCount = seeds.ligand.length / 3;
  let focus: Vec3 | null = null;
  if (ligandCount > 0) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let i = 0; i < ligandCount; i += 1) {
      sx += seeds.ligand[3 * i]!;
      sy += seeds.ligand[3 * i + 1]!;
      sz += seeds.ligand[3 * i + 2]!;
    }
    focus = [sx / ligandCount, sy / ligandCount, sz / ligandCount];
  } else if (seeds.box) {
    focus = [...seeds.box.center];
  }
  if (!focus) return { residues: [], capped: false, qualified: 0, focus: null };

  const cutoff2 = cutoff * cutoff;
  const hits: { residue: number; d2: number }[] = [];
  for (let ri = 0; ri < s.residues.length; ri += 1) {
    const res = s.residues[ri]!;
    if (res.hetero && !isPolymerResidue(res.name)) continue;
    let qualifies = false;
    let nearest = Infinity;
    for (let a = res.start; a < res.end; a += 1) {
      if (isHydrogen(s.z[a]!)) continue;
      const x = s.xyz[3 * a]!;
      const y = s.xyz[3 * a + 1]!;
      const z = s.xyz[3 * a + 2]!;
      nearest = Math.min(nearest, (x - focus[0]) ** 2 + (y - focus[1]) ** 2 + (z - focus[2]) ** 2);
      if (qualifies) continue;
      if (!ligandCount && seeds.box && insideBox(seeds.box, x, y, z)) {
        qualifies = true;
        continue;
      }
      for (let l = 0; l < ligandCount; l += 1) {
        const dx = x - seeds.ligand[3 * l]!;
        const dy = y - seeds.ligand[3 * l + 1]!;
        const dz = z - seeds.ligand[3 * l + 2]!;
        if (dx * dx + dy * dy + dz * dz <= cutoff2) {
          qualifies = true;
          break;
        }
      }
    }
    if (qualifies) hits.push({ residue: ri, d2: nearest });
  }
  const qualified = hits.length;
  hits.sort((p, q) => p.d2 - q.d2);
  const kept = hits.slice(0, cap).map((h) => h.residue);
  kept.sort((p, q) => p - q);
  return { residues: kept, capped: qualified > cap, qualified, focus };
}

/** The pocket residues as thin ball-and-stick (heavy atoms only), neutral carbons and element-coloured heteroatoms. */
export function buildPocket(s: Structure, residues: number[], scale = 1): PartData {
  const b = new Builder();
  const atoms = atomsOf(s, residues, false);
  const perceived = perceiveBonds(s.xyz, s.z, atoms);
  const bonds: BondList = { pairs: perceived, orders: new Uint8Array(perceived.length / 2).fill(1) };
  const slotOf = (z: number) => (z === 6 ? SLOT.CARBON_RECEPTOR : elementSlot(z));
  for (const a of atoms) {
    const z = s.z[a]!;
    const r = (isMetal(z) ? METAL_RADIUS : STICK_RADIUS) * scale;
    b.sphere(s.xyz[3 * a]!, s.xyz[3 * a + 1]!, s.xyz[3 * a + 2]!, r, slotOf(z), LAYER.RECEPTOR);
    // The same atoms drawn thicker are an emphasis on the first ones, and are not picked a second time.
    if (scale === 1) b.pick(s.xyz[3 * a]!, s.xyz[3 * a + 1]!, s.xyz[3 * a + 2]!, Math.max(r, 0.4), a);
  }
  emitBonds(b, s, bonds, STICK_RADIUS * scale, LAYER.RECEPTOR, slotOf);
  return b.finish(scale === 1 ? 'pocket' : 'spot', (ref) => describeAtom(s, ref, null));
}

/** Heavy-atom van der Waals envelope. Sphere hits and picks share the exact centres and element radii. */
export function buildEnvelope(s: Structure): PartData {
  const b = new Builder();
  for (let i = 0; i < s.count; i += 1) {
    const z = s.z[i]!;
    if (isHydrogen(z)) continue;
    const x = s.xyz[3 * i]!, y = s.xyz[3 * i + 1]!, depth = s.xyz[3 * i + 2]!;
    const radius = vdwRadius(z);
    b.sphere(x, y, depth, radius, z === 6 ? SLOT.CARBON_RECEPTOR : elementSlot(z), LAYER.RECEPTOR);
    b.pick(x, y, depth, radius, i);
  }
  return b.finish('envelope', (ref) => describeAtom(s, ref, null));
}

export interface PoseBuild {
  part: PartData;
  heavyAtoms: number;
  hydrogensHidden: number;
  /** The file states its bond orders, so double, triple and aromatic bonds are drawn as such. */
  statesOrders: boolean;
  /**
   * The bond roles drawn on this pose, counted: null when none were asked for; `mismatch` when the file has another number of
   * atoms than the roles were made for, in which case nothing is drawn (an index into another file is not a bond).
   */
  roles: (RoleCounts & { mismatch: boolean }) | null;
  /** The ligand's own atoms, x, y, z each (the pocket is chosen around these, never around a protein riding on the pose). */
  ligandXyz: Float32Array;
  /**
   * A protein in the pose's file (a Boltz-2 or DynamicBind model carries its own, induced-fit): drawn as a thin dashed backbone
   * in its own ink, never as sticks; null when the file holds only the ligand.
   */
  induced: { chains: number; residues: number } | null;
}

/** Thin and dashed: the model's own protein must never be mistaken for the receptor file. Segments drawn, then segments skipped. */
const INDUCED_RADIUS = 0.2;
const INDUCED_DASH = { drawn: 4, skipped: 2 };

export const ballRadius = (z: number): number => (isHydrogen(z) ? 0.26 : Math.max(0.3, BALL_SCALE * vdwRadius(z)));

/** A protein riding on a pose as a thin dashed trace (rods only: it adds no sphere, so it never moves the pose's bounds). */
function emitInducedBackbone(b: Builder, s: Structure, polymer: PolymerTraces, layer: number): PoseBuild['induced'] {
  if (polymer.residues.size === 0) return null;
  let chains = 0;
  for (const [, trace] of polymer.traces) {
    const at = trace.idx.map((a) => atomXyz(s, a));
    let count = 0;
    for (let from = 0; from < at.length; ) {
      let to = from + 1;
      while (to < at.length && vdistance(at[to - 1]!, at[to]!) <= (trace.nucleic ? NUCLEIC_BREAK : PROTEIN_BREAK)) to += 1;
      const line = traceline(at.slice(from, to), 6);
      for (let i = 1; i < line.length; i += 1) {
        const phase = count % (INDUCED_DASH.drawn + INDUCED_DASH.skipped);
        count += 1;
        if (phase < INDUCED_DASH.drawn) b.cylinder(line[i - 1]!, line[i]!, INDUCED_RADIUS, SLOT.INDUCED, SLOT.INDUCED, layer);
      }
      from = to;
    }
    chains += 1;
  }
  return { chains, residues: polymer.residues.size };
}

/**
 * A docked molecule as ball-and-stick. Carbons take `carbonSlot` (the engine's accent). Hydrogens on carbon are hidden;
 * polar hydrogens stay, because those are the ones a reader looks for.
 */
export function buildPose(s: Structure, id: string, layer: number, carbonSlot: number, roles: PoseRolesInput | null = null, referencePeptide = false): PoseBuild {
  const b = new Builder();
  const polymer = referencePeptide ? null : polymerTraces(s);
  const inPolymer = (a: number): boolean => polymer?.residues.has(s.residueOf[a]!) ?? false;
  const all = Array.from({ length: s.count }, (_, i) => i).filter((a) => !inPolymer(a));
  const bonds = bondsAmong(s, all);
  const partner = new Map<number, number>();
  for (let i = 0; i < bonds.pairs.length; i += 2) {
    const p = bonds.pairs[i]!;
    const q = bonds.pairs[i + 1]!;
    if (isHydrogen(s.z[p]!)) partner.set(p, q);
    if (isHydrogen(s.z[q]!)) partner.set(q, p);
  }
  const hidden = new Set<number>();
  for (const [h, other] of partner) if (s.z[other] === 6) hidden.add(h);
  const slotOf = (z: number) => (z === 6 ? carbonSlot : elementSlot(z));
  for (const a of all) {
    if (hidden.has(a)) continue;
    const z = s.z[a]!;
    const r = ballRadius(z);
    b.sphere(s.xyz[3 * a]!, s.xyz[3 * a + 1]!, s.xyz[3 * a + 2]!, r, slotOf(z), layer);
    b.pick(s.xyz[3 * a]!, s.xyz[3 * a + 1]!, s.xyz[3 * a + 2]!, r, a);
  }
  const keptPairs: number[] = [];
  const keptOrders: number[] = [];
  for (let i = 0; i < bonds.pairs.length; i += 2) {
    const p = bonds.pairs[i]!;
    const q = bonds.pairs[i + 1]!;
    if (hidden.has(p) || hidden.has(q)) continue;
    keptPairs.push(p, q);
    keptOrders.push(bonds.orders[i / 2]!);
  }
  emitBonds(b, s, { pairs: Int32Array.from(keptPairs), orders: Uint8Array.from(keptOrders) }, LIGAND_BOND_RADIUS, layer, slotOf, true, ballRadius);
  // The audit's roles go on top of the sticks, as shapes of their own. They are placed by position in the file's atom list, so
  // they are drawn only on the file they were made for (same number of atoms) and only on bonds that exist in it.
  let drawn: PoseBuild['roles'] = null;
  if (roles) {
    const exists = new Set<number>();
    for (let i = 0; i < bonds.pairs.length; i += 2) exists.add(Math.min(bonds.pairs[i]!, bonds.pairs[i + 1]!) * BOND_KEY + Math.max(bonds.pairs[i]!, bonds.pairs[i + 1]!));
    const fits = roles.atoms === s.count;
    const placed = fits ? roles.bonds.filter((r) => r.a < s.count && r.b < s.count && exists.has(Math.min(r.a, r.b) * BOND_KEY + Math.max(r.a, r.b))) : [];
    for (const role of placed) {
      const shapes = roleShapes(atomXyz(s, role.a), atomXyz(s, role.b), role);
      for (const c of shapes.cylinders) b.cylinder(c.a, c.b, c.radius, c.slot, c.slot, layer);
      for (const ball of shapes.spheres) b.sphere(ball.at[0], ball.at[1], ball.at[2], ball.radius, ball.slot, layer);
    }
    drawn = { ...countRoles(placed), mismatch: !fits };
  }
  const induced = polymer ? emitInducedBackbone(b, s, polymer, layer) : null;
  const part = b.finish(id, (ref) => describeAtom(s, ref, id));
  // Orders are drawn only where the file states them: an SDF's bond block (or CONECT records). Otherwise every bond is single.
  const statesOrders = s.statedBonds !== null && s.bondOrders !== null;
  // The docking pocket stays centred on the docked molecules when a long peptide is attached.
  const ligandXyz = new Float32Array(referencePeptide ? 0 : all.length * 3);
  if (!referencePeptide) all.forEach((a, i) => ligandXyz.set([s.xyz[3 * a]!, s.xyz[3 * a + 1]!, s.xyz[3 * a + 2]!], 3 * i));
  return { part, heavyAtoms: all.length - s.stats.hydrogens, hydrogensHidden: hidden.size, statesOrders, roles: drawn, ligandXyz, induced };
}

/** Residue names for the text twin, nearest first, capped for a sentence. */
export function pocketNames(s: Structure, residues: number[], focus: Vec3 | null): string[] {
  const keyed = residues.map((ri) => {
    const r = s.residues[ri]!;
    let best = Infinity;
    if (focus) {
      for (let a = r.start; a < r.end; a += 1) {
        const dx = s.xyz[3 * a]! - focus[0];
        const dy = s.xyz[3 * a + 1]! - focus[1];
        const dz = s.xyz[3 * a + 2]! - focus[2];
        best = Math.min(best, dx * dx + dy * dy + dz * dz);
      }
    }
    return { label: `${r.name} ${r.seq}${r.icode} ${r.chain}`, d2: best };
  });
  keyed.sort((p, q) => p.d2 - q.d2);
  return keyed.map((k) => k.label);
}
