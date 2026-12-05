// Pure geometry for MoleculeDrawing (UX_SPEC 5.6, bond drawing contract): the server sends 2D coordinates and the
// bond states, the browser lays them out. No chemistry is decided here: a bond is drawn in the state it arrived in.
import { bondKey, type BondKey, type Drawing, type DrawingAtom, type DrawingBond } from './types';

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AtomGeom {
  atom: DrawingAtom;
  x: number;
  y: number;
  /** Carbon is drawn as a corner; every other element, a charged atom and a lone atom wear a label. */
  labelled: boolean;
}

export interface BondGeom {
  key: BondKey;
  bond: DrawingBond;
  /** Endpoints in drawing units, before any shortening for labels. */
  a: AtomGeom;
  b: AtomGeom;
  mx: number;
  my: number;
  /** Length in drawing units; zero-length bonds are dropped. */
  length: number;
  /** Direction of a to b in degrees (SVG convention, y down). */
  angle: number;
}

export interface Layout {
  viewBox: ViewBox;
  atoms: AtomGeom[];
  bonds: BondGeom[];
  /** Median bond length in drawing units: the one scale glyphs and labels are sized against. */
  medianBond: number;
}

const FALLBACK_PAD = 0.12;

/** `0 0 40 40` -> numbers; anything unreadable falls back to the atoms' own bounding box with a margin. */
export function parseViewBox(text: string | undefined | null, atoms: readonly DrawingAtom[]): ViewBox {
  if (text) {
    const parts = text.trim().split(/[\s,]+/).map(Number);
    const [x, y, w, h] = parts;
    if (parts.length === 4 && [x, y, w, h].every((n) => n !== undefined && Number.isFinite(n)) && (w as number) > 0 && (h as number) > 0) {
      return { x: x as number, y: y as number, w: w as number, h: h as number };
    }
  }
  if (atoms.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
  const xs = atoms.map((a) => a.x);
  const ys = atoms.map((a) => a.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const w = Math.max(maxX - minX, 1e-6);
  const h = Math.max(maxY - minY, 1e-6);
  const pad = Math.max(w, h) * FALLBACK_PAD + 1e-6;
  return { x: minX - pad, y: minY - pad, w: w + 2 * pad, h: h + 2 * pad };
}

function median(values: number[]): number {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((p, q) => p - q);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/** Lays a server drawing out. Bonds whose atoms are missing are skipped rather than guessed. */
export function layoutDrawing(drawing: Drawing): Layout {
  const byIndex = new Map<number, AtomGeom>();
  const degree = new Map<number, number>();
  for (const bond of drawing.bonds) {
    degree.set(bond.a, (degree.get(bond.a) ?? 0) + 1);
    degree.set(bond.b, (degree.get(bond.b) ?? 0) + 1);
  }
  for (const atom of drawing.atoms) {
    const labelled = atom.el !== 'C' || atom.charge !== 0 || (degree.get(atom.i) ?? 0) === 0;
    byIndex.set(atom.i, { atom, x: atom.x, y: atom.y, labelled });
  }
  const bonds: BondGeom[] = [];
  for (const bond of drawing.bonds) {
    const a = byIndex.get(bond.a);
    const b = byIndex.get(bond.b);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    bonds.push({ key: bondKey(bond.a, bond.b), bond, a, b, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, length, angle: (Math.atan2(dy, dx) * 180) / Math.PI });
  }
  return {
    viewBox: parseViewBox(drawing.viewBox, drawing.atoms),
    atoms: [...byIndex.values()],
    bonds,
    medianBond: median(bonds.map((b) => b.length)),
  };
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dashed: boolean;
}

/** A stereo bond as the server drew it (`wedge` of a depiction bond, B3): `up` is a solid wedge, `down` a hash. The contract's DrawingBond has no such field yet. */
export type Stereo = 'up' | 'down';

export function stereoOf(bond: DrawingBond): Stereo | null {
  const wedge = (bond as DrawingBond & { wedge?: unknown }).wedge;
  return wedge === 'up' || wedge === 'down' ? wedge : null;
}

/** A wedge: the triangle of three points, narrow at the bond's first atom. */
export interface WedgeShape {
  kind: 'wedge';
  points: ReadonlyArray<readonly [number, number]>;
}

/** A hash: short lines across the bond, growing from its first atom to its second. */
export interface HashShape {
  kind: 'hash';
  lines: ReadonlyArray<Segment>;
}

/** Half the width of the wide end of a wedge or hash, as a fraction of the bond's length. */
const WEDGE_HALF_WIDTH = 0.1;
const HASH_LINES = 6;

/**
 * The shape of a stereo bond. The stereocentre is the bond's first atom (RDKit begins a wedge there): the narrow end sits at it and the wide end at the other atom.
 * Endpoints are pulled back by `shortenA` and `shortenB` like the lines of any bond.
 */
export function stereoShape(bond: BondGeom, stereo: Stereo, shortenA: number, shortenB: number): WedgeShape | HashShape {
  const ux = (bond.b.x - bond.a.x) / bond.length;
  const uy = (bond.b.y - bond.a.y) / bond.length;
  const nx = -uy;
  const ny = ux;
  const most = bond.length * 0.8;
  const asked = shortenA + shortenB;
  const f = asked > most ? most / asked : 1;
  const x1 = bond.a.x + ux * shortenA * f;
  const y1 = bond.a.y + uy * shortenA * f;
  const x2 = bond.b.x - ux * shortenB * f;
  const y2 = bond.b.y - uy * shortenB * f;
  const half = bond.length * WEDGE_HALF_WIDTH;
  if (stereo === 'up') {
    return { kind: 'wedge', points: [[x1, y1], [x2 + nx * half, y2 + ny * half], [x2 - nx * half, y2 - ny * half]] };
  }
  const lines: Segment[] = [];
  for (let i = 1; i <= HASH_LINES; i += 1) {
    const t = i / HASH_LINES;
    const cx = x1 + (x2 - x1) * t;
    const cy = y1 + (y2 - y1) * t;
    lines.push({ x1: cx - nx * half * t, y1: cy - ny * half * t, x2: cx + nx * half * t, y2: cy + ny * half * t, dashed: false });
  }
  return { kind: 'hash', lines };
}

/**
 * The lines of one bond: one line for a single bond, two for a double, three for a triple and a solid plus a dashed one
 * for an aromatic bond. Endpoints are pulled back by `shortenA` and `shortenB` (drawing units) next to a label.
 */
export function bondSegments(bond: BondGeom, gap: number, shortenA: number, shortenB: number): Segment[] {
  const ux = (bond.b.x - bond.a.x) / bond.length;
  const uy = (bond.b.y - bond.a.y) / bond.length;
  const nx = -uy;
  const ny = ux;
  // Never pull the two ends past each other: at least a fifth of the bond stays drawn.
  const most = bond.length * 0.8;
  const asked = shortenA + shortenB;
  const f = asked > most ? most / asked : 1;
  const ka = shortenA * f;
  const kb = shortenB * f;
  const x1 = bond.a.x + ux * ka;
  const y1 = bond.a.y + uy * ka;
  const x2 = bond.b.x - ux * kb;
  const y2 = bond.b.y - uy * kb;
  const line = (offset: number, dashed: boolean): Segment => ({ x1: x1 + nx * offset, y1: y1 + ny * offset, x2: x2 + nx * offset, y2: y2 + ny * offset, dashed });
  switch (bond.bond.order) {
    case 2:
      return [line(-gap / 2, false), line(gap / 2, false)];
    case 3:
      return [line(-gap, false), line(0, false), line(gap, false)];
    case 'aromatic':
      return [line(-gap / 2, false), line(gap / 2, true)];
    default:
      return [line(0, false)];
  }
}
