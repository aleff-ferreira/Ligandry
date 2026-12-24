// The viewer's structure reader: PDB, PDBQT (AutoDock atom types) and V2000 SDF text to typed arrays with elements,
// residues and any bonds the file states. It reads text and never executes or injects anything (CSP-clean, no HTML).
// The first model only (its CONECT records may come after the last ENDMDL, where the PDB format puts them); waters are counted
// and dropped; alternate positions keep the first one (A).
import { atomicNumber, elementFromAutoDockType, elementFromPdb, isHydrogen } from './elements';
import type { Vec3 } from './types';

export interface ResidueInfo {
  name: string;
  seq: number;
  icode: string;
  chain: string;
  /** The file gave no chain: `chain` is the letter the reader lends it so that its residues can be told apart from a chain's. */
  blankChain?: boolean;
  /** Atom index range [start, end). */
  start: number;
  end: number;
  hetero: boolean;
}

export interface Bounds {
  min: Vec3;
  max: Vec3;
  center: Vec3;
  radius: number;
}

export interface Structure {
  count: number;
  /** x, y, z of every kept atom. */
  xyz: Float32Array;
  /** Atomic number per atom; 0 when the element is not one the viewer knows. */
  z: Uint8Array;
  names: string[];
  /** The B-factor column of each atom (columns 61 to 66 of a PDB record), 0 where it is blank. A CABS-flex model keeps the residue's fluctuation in angstroms there. */
  bfactor: Float32Array;
  residueOf: Int32Array;
  residues: ResidueInfo[];
  /** Bonds the file states (SDF bond block, PDB CONECT), as atom index pairs; null when it states none. */
  statedBonds: Int32Array | null;
  /** The order of each stated bond, in the same order: 1, 2, 3, or 4 for aromatic. Null when `statedBonds` is. */
  bondOrders: Uint8Array | null;
  stats: { atoms: number; hydrogens: number; waters: number; chains: string[]; residues: number };
  bounds: Bounds | null;
  format: 'pdb' | 'sdf' | 'none';
}

/** A file this large is cut off (the server refuses larger uploads anyway, `T-TOO-BIG`). */
const ATOM_LIMIT = 600_000;
/** Packs an ordered pair of atom indices into one number (a file has far fewer atoms than this). */
const ATOM_KEY = 1_000_000;
const WATER_NAMES = new Set(['HOH', 'WAT', 'H2O', 'DOD', 'TIP', 'TIP3', 'SOL']);
// Standard residues and nucleotides: a ligand pose is never one of these.
const POLYMER_RESIDUES = new Set([
  'ALA', 'ARG', 'ASN', 'ASP', 'CYS', 'GLN', 'GLU', 'GLY', 'HIS', 'ILE', 'LEU', 'LYS', 'MET', 'PHE', 'PRO', 'SER', 'THR', 'TRP', 'TYR', 'VAL',
  'HID', 'HIE', 'HIP', 'CYX', 'CYM', 'ASH', 'GLH', 'LYN', 'MSE', 'SEC', 'PYL', 'A', 'C', 'G', 'U', 'T', 'DA', 'DC', 'DG', 'DT', 'DU',
]);

export function isPolymerResidue(name: string): boolean {
  return POLYMER_RESIDUES.has(name);
}

/** Whether a residue name is a water (the reader drops those from HETATM records; one written as ATOM is no group to draw either). */
export function isWaterResidue(name: string): boolean {
  return WATER_NAMES.has(name);
}

const EMPTY: Structure = {
  count: 0,
  xyz: new Float32Array(0),
  z: new Uint8Array(0),
  names: [],
  bfactor: new Float32Array(0),
  residueOf: new Int32Array(0),
  residues: [],
  statedBonds: null,
  bondOrders: null,
  stats: { atoms: 0, hydrogens: 0, waters: 0, chains: [], residues: 0 },
  bounds: null,
  format: 'none',
};

function boundsOf(xyz: Float32Array, count: number): Bounds | null {
  if (count === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const x = xyz[3 * i]!;
    const y = xyz[3 * i + 1]!;
    const z = xyz[3 * i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], center, radius: Math.max(1, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2) };
}

/** Whether the tail of an ATOM record looks like PDBQT (a signed partial charge in 71 to 76, an AutoDock type after it). */
function pdbqtType(line: string): string | null {
  if (line.length < 78) return null;
  const charge = line.slice(70, 76).trim();
  if (!/^[+-]?\d*\.\d+$/.test(charge)) return null;
  const type = line.slice(77).trim();
  return /^[A-Za-z]{1,2}$/.test(type) ? type : null;
}

export function parseStructure(raw: string | null | undefined): Structure {
  if (!raw) return EMPTY;
  const lines = raw.split('\n');

  const xs: number[] = [];
  const zs: number[] = [];
  const names: string[] = [];
  const bfactors: number[] = [];
  const residueOf: number[] = [];
  const residues: ResidueInfo[] = [];
  const chains: string[] = [];
  const serialToIndex = new Map<number, number>();
  // CONECT: a partner listed twice in one record is a double bond, three times a triple bond (the PDB convention).
  const conect: { a: number; b: number; count: number }[] = [];
  let hydrogens = 0;
  let waters = 0;
  let sawPdb = false;
  let sawModelEnd = false;
  let previousKey = '';

  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li]!;
    if (line.startsWith('ENDMDL')) {
      if (sawPdb) sawModelEnd = true;
      continue;
    }
    // After the first model only the CONECT records are read: the PDB format puts them after the last model's ENDMDL, and they name
    // atoms by serial number, which the first model's atoms carry. The atoms of the later models are not read.
    if (sawModelEnd && !line.startsWith('CONECT')) continue;
    const isAtom = line.startsWith('ATOM  ');
    const isHet = line.startsWith('HETATM');
    if (!isAtom && !isHet) {
      if (line.startsWith('CONECT') && sawPdb) {
        const a = Number(line.slice(6, 11));
        if (Number.isFinite(a)) {
          const partners = new Map<number, number>();
          for (let f = 11; f + 5 <= line.length; f += 5) {
            const b = Number(line.slice(f, f + 5));
            if (Number.isFinite(b) && b > 0) partners.set(b, (partners.get(b) ?? 0) + 1);
          }
          for (const [b, count] of partners) conect.push({ a, b, count });
        }
      }
      continue;
    }
    const x = Number(line.slice(30, 38));
    const y = Number(line.slice(38, 46));
    const zc = Number(line.slice(46, 54));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zc)) continue;
    sawPdb = true;
    const alt = line[16] ?? ' ';
    if (alt !== ' ' && alt !== 'A' && alt !== '1') continue;
    const resName = line.slice(17, 20).trim();
    if (isHet && WATER_NAMES.has(resName)) {
      waters += 1;
      continue;
    }
    if (xs.length / 3 >= ATOM_LIMIT) break;
    const atomName = line.slice(12, 16).trim();
    const type = pdbqtType(line);
    const z = type ? elementFromAutoDockType(type) || elementFromPdb(atomName, line.slice(12, 14), '', isHet) : elementFromPdb(atomName, line.slice(12, 14), line.slice(76, 78), isHet);
    const given = line.slice(21, 22).trim();
    const chain = given || 'A';
    const seq = Number(line.slice(22, 26)) || 0;
    const icode = line.slice(26, 27).trim();
    const key = `${chain}|${seq}|${icode}|${resName}|${isHet ? 1 : 0}`;
    if (key !== previousKey) {
      const last = residues[residues.length - 1];
      if (last) last.end = xs.length / 3;
      residues.push({ name: resName, seq, icode, chain, ...(given ? {} : { blankChain: true }), start: xs.length / 3, end: xs.length / 3, hetero: isHet });
      previousKey = key;
      if (!isHet && !chains.includes(chain)) chains.push(chain);
    }
    const index = xs.length / 3;
    xs.push(x, y, zc);
    zs.push(z);
    names.push(atomName);
    bfactors.push(Number(line.slice(60, 66)) || 0);
    residueOf.push(residues.length - 1);
    if (isHydrogen(z)) hydrogens += 1;
    if (isHet) {
      const serial = Number(line.slice(6, 11));
      if (Number.isFinite(serial)) serialToIndex.set(serial, index);
    }
  }
  const lastResidue = residues[residues.length - 1];
  if (lastResidue) lastResidue.end = xs.length / 3;

  if (sawPdb) {
    const count = xs.length / 3;
    const xyz = Float32Array.from(xs);
    // A bond is stated from either end (or both): one entry, the larger of the two multiplicities as its order.
    const found = new Map<number, { a: number; b: number; order: number }>();
    for (const { a: serialA, b: serialB, count } of conect) {
      const a = serialToIndex.get(serialA);
      const b = serialToIndex.get(serialB);
      if (a === undefined || b === undefined || a === b) continue;
      const low = Math.min(a, b);
      const high = Math.max(a, b);
      const key = low * ATOM_KEY + high;
      const known = found.get(key);
      if (known) known.order = Math.max(known.order, count);
      else found.set(key, { a: low, b: high, order: count });
    }
    const stated: number[] = [];
    const orders: number[] = [];
    for (const bond of found.values()) {
      stated.push(bond.a, bond.b);
      orders.push(Math.min(3, bond.order));
    }
    return withAppendedSdf(
      {
        count,
        xyz,
        z: Uint8Array.from(zs),
        names,
        bfactor: Float32Array.from(bfactors),
        residueOf: Int32Array.from(residueOf),
        residues,
        statedBonds: stated.length ? Int32Array.from(stated) : null,
        bondOrders: stated.length ? Uint8Array.from(orders) : null,
        stats: { atoms: count, hydrogens, waters, chains, residues: residues.length },
        bounds: boundsOf(xyz, count),
        format: 'pdb',
      },
      lines,
    );
  }
  return parseSdf(lines);
}

/**
 * An SDF block that follows PDB records in one text (a receptor and a pose joined) is one more group, a ligand `LIG` of chain L, with the bonds the SDF states
 * renumbered after the receptor's atoms. Skipped, it left a PDB that had no ligand, without a word (N050).
 */
function withAppendedSdf(pdb: Structure, lines: string[]): Structure {
  let counts = -1;
  for (let i = 3; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/V2000\s*$/.test(line) && Number(line.slice(0, 3)) > 0) {
      counts = i;
      break;
    }
  }
  if (counts < 0) return pdb;
  const sdf = parseSdf(lines.slice(counts - 3));
  if (sdf.count === 0) return pdb;
  const n = pdb.count;
  const total = n + sdf.count;
  const xyz = new Float32Array(3 * total);
  xyz.set(pdb.xyz);
  xyz.set(sdf.xyz, 3 * n);
  const z = new Uint8Array(total);
  z.set(pdb.z);
  z.set(sdf.z, n);
  const bfactor = new Float32Array(total);
  bfactor.set(pdb.bfactor);
  const residueOf = new Int32Array(total);
  residueOf.set(pdb.residueOf);
  residueOf.fill(pdb.residues.length, n);
  const pairs = [...(pdb.statedBonds ?? []), ...Array.from(sdf.statedBonds ?? [], (index) => index + n)];
  const orders = [...(pdb.bondOrders ?? []), ...(sdf.bondOrders ?? [])];
  return {
    count: total,
    xyz,
    z,
    names: [...pdb.names, ...sdf.names],
    bfactor,
    residueOf,
    residues: [...pdb.residues, { ...sdf.residues[0]!, start: n, end: total }],
    statedBonds: pairs.length ? Int32Array.from(pairs) : null,
    bondOrders: orders.length ? Uint8Array.from(orders) : null,
    stats: { ...pdb.stats, atoms: total, hydrogens: pdb.stats.hydrogens + sdf.stats.hydrogens, residues: pdb.stats.residues + 1 },
    bounds: boundsOf(xyz, total),
    format: 'pdb',
  };
}

/** The first molecule of a V2000 SDF or MOL block. */
function parseSdf(lines: string[]): Structure {
  if (lines.length < 4) return EMPTY;
  const counts = lines[3] ?? '';
  if (counts.includes('V3000')) return EMPTY;
  const atomTotal = Number(counts.slice(0, 3));
  const bondTotal = Number(counts.slice(3, 6)) || 0;
  if (!Number.isInteger(atomTotal) || atomTotal <= 0 || lines.length < 4 + atomTotal) return EMPTY;
  const xs: number[] = [];
  const zs: number[] = [];
  const names: string[] = [];
  let hydrogens = 0;
  for (let i = 0; i < atomTotal; i += 1) {
    const l = lines[4 + i] ?? '';
    const x = Number(l.slice(0, 10));
    const y = Number(l.slice(10, 20));
    const zc = Number(l.slice(20, 30));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zc)) return EMPTY;
    const symbol = l.slice(31, 34).trim() || 'C';
    const z = atomicNumber(symbol);
    xs.push(x, y, zc);
    zs.push(z);
    names.push(`${symbol}${i + 1}`);
    if (isHydrogen(z)) hydrogens += 1;
  }
  const bonds: number[] = [];
  const orders: number[] = [];
  for (let i = 0; i < bondTotal; i += 1) {
    const l = lines[4 + atomTotal + i] ?? '';
    const a = Number(l.slice(0, 3)) - 1;
    const b = Number(l.slice(3, 6)) - 1;
    if (Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= 0 && a < atomTotal && b < atomTotal && a !== b) {
      bonds.push(Math.min(a, b), Math.max(a, b));
      // The bond type column: 1 single, 2 double, 3 triple, 4 aromatic. Query types (5 to 8) are drawn single.
      const type = Number(l.slice(6, 9));
      orders.push(type >= 1 && type <= 4 ? type : 1);
    }
  }
  const xyz = Float32Array.from(xs);
  return {
    count: atomTotal,
    xyz,
    z: Uint8Array.from(zs),
    names,
    bfactor: new Float32Array(atomTotal),
    residueOf: new Int32Array(atomTotal),
    residues: [{ name: 'LIG', seq: 1, icode: '', chain: 'L', start: 0, end: atomTotal, hetero: true }],
    statedBonds: bonds.length ? Int32Array.from(bonds) : null,
    bondOrders: bonds.length ? Uint8Array.from(orders) : null,
    stats: { atoms: atomTotal, hydrogens, waters: 0, chains: [], residues: 1 },
    bounds: boundsOf(xyz, atomTotal),
    format: 'sdf',
  };
}

export const atomAt = (s: Structure, i: number): Vec3 => [s.xyz[3 * i]!, s.xyz[3 * i + 1]!, s.xyz[3 * i + 2]!];
