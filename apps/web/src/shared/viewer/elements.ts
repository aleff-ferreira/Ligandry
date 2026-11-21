// Element data for the viewer: symbols, covalent radii (Cordero et al. 2008) for bond perception, van der Waals radii
// (Bondi; Mantina et al. 2009 for the metals) for the surface and the ball sizes. Only what proteins, cofactors, metal
// sites and drug-like ligands contain; anything else is "unknown" (atomic number 0) and drawn as a neutral ball.

interface ElementRow {
  symbol: string;
  covalent: number;
  vdw: number;
  metal?: true;
}

// Index = atomic number.
const ROWS: (ElementRow | null)[] = [
  null,
  { symbol: 'H', covalent: 0.31, vdw: 1.1 },
  { symbol: 'He', covalent: 0.28, vdw: 1.4 },
  { symbol: 'Li', covalent: 1.28, vdw: 1.82, metal: true },
  { symbol: 'Be', covalent: 0.96, vdw: 1.53, metal: true },
  { symbol: 'B', covalent: 0.84, vdw: 1.92 },
  { symbol: 'C', covalent: 0.76, vdw: 1.7 },
  { symbol: 'N', covalent: 0.71, vdw: 1.55 },
  { symbol: 'O', covalent: 0.66, vdw: 1.52 },
  { symbol: 'F', covalent: 0.57, vdw: 1.47 },
  { symbol: 'Ne', covalent: 0.58, vdw: 1.54 },
  { symbol: 'Na', covalent: 1.66, vdw: 2.27, metal: true },
  { symbol: 'Mg', covalent: 1.41, vdw: 1.73, metal: true },
  { symbol: 'Al', covalent: 1.21, vdw: 1.84, metal: true },
  { symbol: 'Si', covalent: 1.11, vdw: 2.1 },
  { symbol: 'P', covalent: 1.07, vdw: 1.8 },
  { symbol: 'S', covalent: 1.05, vdw: 1.8 },
  { symbol: 'Cl', covalent: 1.02, vdw: 1.75 },
  { symbol: 'Ar', covalent: 1.06, vdw: 1.88 },
  { symbol: 'K', covalent: 2.03, vdw: 2.75, metal: true },
  { symbol: 'Ca', covalent: 1.76, vdw: 2.31, metal: true },
  { symbol: 'Sc', covalent: 1.7, vdw: 2.11, metal: true },
  { symbol: 'Ti', covalent: 1.6, vdw: 2.0, metal: true },
  { symbol: 'V', covalent: 1.53, vdw: 2.0, metal: true },
  { symbol: 'Cr', covalent: 1.39, vdw: 2.0, metal: true },
  { symbol: 'Mn', covalent: 1.39, vdw: 2.0, metal: true },
  { symbol: 'Fe', covalent: 1.32, vdw: 2.0, metal: true },
  { symbol: 'Co', covalent: 1.26, vdw: 2.0, metal: true },
  { symbol: 'Ni', covalent: 1.24, vdw: 1.63, metal: true },
  { symbol: 'Cu', covalent: 1.32, vdw: 1.4, metal: true },
  { symbol: 'Zn', covalent: 1.22, vdw: 1.39, metal: true },
  { symbol: 'Ga', covalent: 1.22, vdw: 1.87, metal: true },
  { symbol: 'Ge', covalent: 1.2, vdw: 2.11 },
  { symbol: 'As', covalent: 1.19, vdw: 1.85 },
  { symbol: 'Se', covalent: 1.2, vdw: 1.9 },
  { symbol: 'Br', covalent: 1.2, vdw: 1.85 },
];

const HEAVY: Record<string, ElementRow & { z: number }> = {
  Mo: { z: 42, symbol: 'Mo', covalent: 1.54, vdw: 2.0, metal: true },
  Ru: { z: 44, symbol: 'Ru', covalent: 1.46, vdw: 2.0, metal: true },
  Pd: { z: 46, symbol: 'Pd', covalent: 1.39, vdw: 1.63, metal: true },
  Ag: { z: 47, symbol: 'Ag', covalent: 1.45, vdw: 1.72, metal: true },
  Cd: { z: 48, symbol: 'Cd', covalent: 1.44, vdw: 1.58, metal: true },
  Sn: { z: 50, symbol: 'Sn', covalent: 1.39, vdw: 2.17, metal: true },
  I: { z: 53, symbol: 'I', covalent: 1.39, vdw: 1.98 },
  Pt: { z: 78, symbol: 'Pt', covalent: 1.36, vdw: 1.75, metal: true },
  Au: { z: 79, symbol: 'Au', covalent: 1.36, vdw: 1.66, metal: true },
  Hg: { z: 80, symbol: 'Hg', covalent: 1.32, vdw: 1.55, metal: true },
  Pb: { z: 82, symbol: 'Pb', covalent: 1.46, vdw: 2.02, metal: true },
};

const BY_SYMBOL = new Map<string, number>();
ROWS.forEach((row, z) => {
  if (row) BY_SYMBOL.set(row.symbol.toUpperCase(), z);
});
for (const row of Object.values(HEAVY)) BY_SYMBOL.set(row.symbol.toUpperCase(), row.z);

const EXTRA = new Map<number, ElementRow>(Object.values(HEAVY).map((row) => [row.z, row]));

export const UNKNOWN_COVALENT = 1.2;
export const UNKNOWN_VDW = 1.8;

/** Atomic number of a symbol in any case (`ZN`, `Zn`, `zn`), 0 when it is not an element the viewer knows. */
export function atomicNumber(symbol: string): number {
  return BY_SYMBOL.get(symbol.trim().toUpperCase()) ?? 0;
}

function row(z: number): ElementRow | null {
  return ROWS[z] ?? EXTRA.get(z) ?? null;
}

export function symbolOf(z: number): string {
  return row(z)?.symbol ?? '?';
}
export const covalentRadius = (z: number): number => row(z)?.covalent ?? UNKNOWN_COVALENT;
export const vdwRadius = (z: number): number => row(z)?.vdw ?? UNKNOWN_VDW;
export const isMetal = (z: number): boolean => row(z)?.metal === true;
export const isHydrogen = (z: number): boolean => z === 1;

/** AutoDock atom types as PDBQT writes them, mapped to the element they stand for. */
const AUTODOCK_TYPES: Record<string, string> = {
  A: 'C',
  C: 'C',
  N: 'N',
  NA: 'N',
  NS: 'N',
  O: 'O',
  OA: 'O',
  OS: 'O',
  S: 'S',
  SA: 'S',
  H: 'H',
  HD: 'H',
  HS: 'H',
  P: 'P',
  F: 'F',
  CL: 'Cl',
  BR: 'Br',
  I: 'I',
  ZN: 'Zn',
  FE: 'Fe',
  MG: 'Mg',
  MN: 'Mn',
  CA: 'Ca',
  CU: 'Cu',
  NI: 'Ni',
  CO: 'Co',
  K: 'K',
};

export function elementFromAutoDockType(type: string): number {
  const mapped = AUTODOCK_TYPES[type.trim().toUpperCase()];
  return mapped ? atomicNumber(mapped) : 0;
}

/**
 * The element of a PDB atom record. The element column (77 to 78) wins when it holds a known symbol. Without it the atom
 * name decides: a leading digit is a hydrogen (`1HB `); in a HETATM record a name that is just a two-letter element
 * (`ZN`, `FE`, `CA`) or starts with a halogen (`CL1`, `BR2`) is that element; everything else is its first letter
 * (` CA ` is a carbon, `HG1` a hydrogen, `OD1` an oxygen).
 */
export function elementFromPdb(atomName: string, columns13to14: string, elementColumn: string, hetero: boolean): number {
  const given = elementColumn.trim();
  if (/^[A-Za-z]{1,2}$/.test(given)) {
    const z = atomicNumber(given);
    if (z > 0) return z;
  }
  const name = atomName.trim();
  if (name === '') return 0;
  if (/^[0-9]/.test(name)) return 1;
  if (hetero && columns13to14.length === 2 && columns13to14[0] !== ' ' && /^[A-Za-z]{2}$/.test(columns13to14)) {
    const two = atomicNumber(columns13to14);
    const halogen = columns13to14.toUpperCase() === 'CL' || columns13to14.toUpperCase() === 'BR';
    if (two > 0 && (name.length <= 2 || halogen)) return two;
  }
  return atomicNumber(name.slice(0, 1));
}
