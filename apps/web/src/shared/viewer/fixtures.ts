// Small structures built in code, for the unit tests and the gallery (UX_SPEC 8.13, 13.5): two helices facing each other
// across a pocket, a zinc ion, and a ligand that sits in the pocket. The geometry is a drawing aid (bond lengths within a
// few hundredths of a real peptide), not a model of any protein.
import type { Vec3, ViewerBox } from './types';

/** One ATOM or HETATM record in PDB column layout, element in columns 77 to 78. */
export function pdbAtom(serial: number, name: string, res: string, chain: string, seq: number, p: Vec3, element: string, record: 'ATOM  ' | 'HETATM' = 'ATOM  '): string {
  // A coordinate in columns of eight with three decimals (written by hand: number formatting lives in shared/lib/format).
  const n = (v: number) => {
    const thousandths = String(Math.round(Math.abs(v) * 1000)).padStart(4, '0');
    return `${v < 0 ? '-' : ''}${thousandths.slice(0, -3)}.${thousandths.slice(-3)}`.padStart(8);
  };
  const atom = name.length >= 4 ? name : name.length === 3 || (record === 'HETATM' && element.length === 2) ? name.padEnd(4) : ` ${name}`.padEnd(4);
  return `${record}${String(serial).padStart(5)} ${atom} ${res.padStart(3)} ${chain}${String(seq).padStart(4)}    ${n(p[0])}${n(p[1])}${n(p[2])}  1.00  0.00          ${element.padStart(2)}`;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const NAMES = ['LEU', 'ALA', 'SER', 'GLU', 'VAL', 'LYS', 'ALA', 'ILE'];

/** An ideal alpha helix (radius 2.3, rise 1.5 and 100 degrees per residue) along z, as ATOM records. */
export function helixRecords(chain: string, firstSerial: number, firstSeq: number, residues: number, origin: Vec3, phase = 0, flip = false): { lines: string[]; next: number } {
  const ca: Vec3[] = [];
  for (let i = 0; i < residues + 1; i += 1) {
    const a = ((i * 100 + phase) * Math.PI) / 180;
    ca.push([origin[0] + 2.3 * Math.cos(a), origin[1] + 2.3 * Math.sin(a), origin[2] + (flip ? -1.5 : 1.5) * i]);
  }
  // For each residue: the chord to the next C-alpha, and the outward direction made perpendicular to it.
  const frames = ca.slice(0, residues).map((here, i) => {
    const chord = unit(sub(ca[i + 1]!, here));
    const radial = unit([here[0] - origin[0], here[1] - origin[1], 0]);
    return { chord, out: unit(sub(radial, mul(chord, dot(radial, chord)))) };
  });
  const lines: string[] = [];
  let serial = firstSerial;
  const push = (name: string, res: string, seq: number, p: Vec3, element: string) => {
    lines.push(pdbAtom(serial, name, res, chain, seq, p, element));
    serial += 1;
  };
  for (let i = 0; i < residues; i += 1) {
    const here = ca[i]!;
    const { chord, out } = frames[i]!;
    const res = NAMES[i % NAMES.length]!;
    const seq = firstSeq + i;
    // The amide nitrogen sits 2.6 A along the previous residue's chord (1.2 A short of this C-alpha), so the peptide bond is 1.33 A.
    const nitrogen = i === 0 ? add(add(here, mul(chord, -1.2)), mul(out, 0.83)) : add(add(ca[i - 1]!, mul(frames[i - 1]!.chord, 2.6)), mul(frames[i - 1]!.out, 0.83));
    const carbonyl = add(add(here, mul(chord, 1.25)), mul(out, 0.865));
    push('N', res, seq, nitrogen, 'N');
    push('CA', res, seq, here, 'C');
    push('C', res, seq, carbonyl, 'C');
    push('O', res, seq, add(carbonyl, mul(unit(add(mul(out, 0.9), mul(chord, 0.1))), 1.23)), 'O');
    push('CB', res, seq, add(here, mul(unit(add(mul(out, 0.9), mul(chord, -0.35))), 1.53)), 'C');
  }
  return { lines, next: serial };
}

/** The search box of the demo pocket. */
export const DEMO_BOX: ViewerBox = { center: [6.5, 0, 17], size: [18, 14, 20] };

/** Two helices 13 angstroms apart with a zinc ion between them, as a PDB file. */
export function demoReceptorPdb(): string {
  const a = helixRecords('A', 1, 1, 24, [0, 0, 6], 0);
  const b = helixRecords('A', a.next, 25, 24, [13, 0, 42], 160, true);
  return [...a.lines, ...b.lines, pdbAtom(b.next, 'ZN', 'ZN', 'A', 100, [6.5, 5.6, 24], 'ZN', 'HETATM'), 'END'].join('\n');
}

/** Benzene with a hydroxyl and an amino group, lying in the pocket, as HETATM records of a pose. */
export function demoLigandPdb(origin: Vec3 = [6.5, 0, 17]): string {
  const lines: string[] = [];
  let serial = 1;
  const at = (name: string, p: Vec3, element: string) => {
    lines.push(pdbAtom(serial, name, 'LIG', 'L', 1, add(origin, p), element, 'HETATM'));
    serial += 1;
  };
  for (let k = 0; k < 6; k += 1) {
    const a = (k * Math.PI) / 3;
    at(`C${k + 1}`, [1.39 * Math.cos(a), 0, 1.39 * Math.sin(a)], 'C');
  }
  for (let k = 2; k < 6; k += 1) {
    const a = (k * Math.PI) / 3;
    at(`H${k + 1}`, [2.47 * Math.cos(a), 0, 2.47 * Math.sin(a)], 'H');
  }
  at('O1', [2.75, 0, 0], 'O');
  at('H1', [3.35, 0, 0.75], 'H');
  at('N1', [-2.8, 0, 0], 'N');
  at('H7', [-3.35, 0, 0.8], 'H');
  at('H8', [-3.35, 0, -0.8], 'H');
  return lines.join('\n');
}

/**
 * 4-nitrobenzonitrile as an SDF record (V2000) with its bond orders written the way an engine's pose file writes them: the ring
 * in one Kekule form (alternating single and double bonds), a triple bond in the nitrile, a double and a single in the nitro
 * group. It lies in the pocket like `demoLigandPdb`, so a pose drawn from either sits in the same place.
 */
export function demoLigandSdf(origin: Vec3 = [6.5, 0, 17]): string {
  // A coordinate in a column of ten with four decimals (written by hand: number formatting lives in shared/lib/format).
  const n = (v: number) => {
    const tenThousandths = String(Math.round(Math.abs(v) * 10000)).padStart(5, '0');
    return `${v < 0 ? '-' : ''}${tenThousandths.slice(0, -4)}.${tenThousandths.slice(-4)}`.padStart(10);
  };
  const ring = (k: number, radius: number): Vec3 => [radius * Math.cos((k * Math.PI) / 3), 0, radius * Math.sin((k * Math.PI) / 3)];
  const atoms: { element: string; at: Vec3 }[] = [
    ...[0, 1, 2, 3, 4, 5].map((k) => ({ element: 'C', at: ring(k, 1.39) })), // 1-6: the ring
    { element: 'C', at: [2.83, 0, 0] }, // 7: the nitrile carbon
    { element: 'N', at: [3.99, 0, 0] }, // 8: the nitrile nitrogen
    { element: 'N', at: [-2.86, 0, 0] }, // 9: the nitro nitrogen
    { element: 'O', at: [-3.47, 0, 1.06] }, // 10
    { element: 'O', at: [-3.47, 0, -1.06] }, // 11
    ...[1, 2, 4, 5].map((k) => ({ element: 'H', at: ring(k, 2.47) })), // 12-15: the ring's hydrogens
  ];
  // [from, to, order] with atoms numbered from one.
  const bonds: [number, number, number][] = [
    [1, 2, 2], [2, 3, 1], [3, 4, 2], [4, 5, 1], [5, 6, 2], [6, 1, 1],
    [1, 7, 1], [7, 8, 3], [4, 9, 1], [9, 10, 2], [9, 11, 1],
    [2, 12, 1], [3, 13, 1], [5, 14, 1], [6, 15, 1],
  ];
  const count = (v: number) => String(v).padStart(3);
  return [
    'nitrobenzonitrile',
    '  Ligandry',
    '',
    `${count(atoms.length)}${count(bonds.length)}  0  0  0  0  0  0  0  0999 V2000`,
    ...atoms.map(({ element, at }) => `${n(origin[0] + at[0])}${n(origin[1] + at[1])}${n(origin[2] + at[2])} ${element.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`),
    ...bonds.map(([a, b, order]) => `${count(a)}${count(b)}${count(order)}  0`),
    'M  END',
    '$$$$',
  ].join('\n');
}

/**
 * A protein-sized scene for timing the renderer: `helices` helices of `residues` residues each on a grid, alternating in
 * direction, five atoms per residue (3,600 atoms for the defaults). It is geometry for a stopwatch, not a model.
 */
export function syntheticProteinPdb(helices = 12, residues = 60): string {
  const lines: string[] = [];
  let serial = 1;
  const columns = 4;
  for (let h = 0; h < helices; h += 1) {
    const flip = h % 2 === 1;
    const origin: Vec3 = [(h % columns) * 13, Math.floor(h / columns) * 13, flip ? residues * 1.5 : 0];
    const built = helixRecords('A', serial, h * residues + 1, residues, origin, (h * 47) % 360, flip);
    lines.push(...built.lines);
    serial = built.next;
  }
  lines.push('END');
  return lines.join('\n');
}
