// Lightweight coordinate parser for 3D structure previews (PDB, PDBQT, V2000 SDF).
// Keeps the viewport fast, deterministic and CSP-clean without executing untrusted markup.

export interface Atom3D {
  x: number;
  y: number;
  z: number;
  chain: string;
  resname: string;
  resseq: number;
  name: string;
  element: string;
  isHetero: boolean;
  bFactor?: number;
}

export interface Bond3D {
  a: number;
  b: number;
  order: number;
}

export interface ParsedStructure {
  backbone: Map<string, Atom3D[]>;
  hetero: Atom3D[];
  heteroBonds: Bond3D[];
  ligandAtoms: Atom3D[];
  ligandBonds: Bond3D[];
  bounds: { min: [number, number, number]; max: [number, number, number]; center: [number, number, number]; radius: number } | null;
  atomCount: number;
  chainCount: number;
}

const MAX_HETERO = 400;
const MAX_LIGAND = 300;
const COV_MIN_SQ = 0.36;
const COV_MAX_SQ = 3.65;
const COV_H_MAX_SQ = 1.6;

function inferElement(atomName: string, elementCol: string): string {
  const cleanCol = elementCol.replace(/[^A-Za-z]/g, '').toUpperCase();
  if (cleanCol) return cleanCol;
  const cleanName = atomName.replace(/[^A-Za-z]/g, '').toUpperCase();
  if (!cleanName) return 'C';
  if (cleanName.startsWith('CL') || cleanName.startsWith('BR')) return cleanName.slice(0, 2);
  return cleanName.slice(0, 1);
}

function inferCovalentBonds(nodeList: Atom3D[], sameResidueOnly: boolean): Bond3D[] {
  const links: Bond3D[] = [];
  const count = nodeList.length;
  for (let i = 0; i < count; i += 1) {
    const p = nodeList[i]!;
    for (let j = i + 1; j < count; j += 1) {
      const q = nodeList[j]!;
      if (sameResidueOnly && (p.chain !== q.chain || p.resseq !== q.resseq)) continue;
      if (p.element === 'H' && q.element === 'H') continue;
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      const dz = p.z - q.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      const maxSq = p.element === 'H' || q.element === 'H' ? COV_H_MAX_SQ : COV_MAX_SQ;
      if (dSq >= COV_MIN_SQ && dSq <= maxSq) {
        links.push({ a: i, b: j, order: 1 });
      }
    }
  }
  return links;
}

export function parseStructureText(raw: string | null | undefined): ParsedStructure {
  const backbone = new Map<string, Atom3D[]>();
  const hetero: Atom3D[] = [];
  const ligandAtoms: Atom3D[] = [];
  let ligandBonds: Bond3D[] = [];
  if (!raw) {
    return { backbone, hetero, heteroBonds: [], ligandAtoms, ligandBonds, bounds: null, atomCount: 0, chainCount: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let atomCount = 0;

  const track = (x: number, y: number, z: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };

  const lines = raw.split(/\r?\n/);
  const nonBackboneAtoms: Atom3D[] = [];
  let parsedPdb = false;
  for (const line of lines) {
    if (line.startsWith('ATOM  ') || line.startsWith('HETATM')) {
      const x = Number(line.slice(30, 38).trim());
      const y = Number(line.slice(38, 46).trim());
      const z = Number(line.slice(46, 54).trim());
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      parsedPdb = true;
      atomCount += 1;
      track(x, y, z);
      const isHet = line.startsWith('HETATM');
      const atomName = line.slice(12, 16).trim();
      const resname = line.slice(17, 20).trim();
      const chain = line.slice(21, 22).trim() || 'A';
      const resseq = Number(line.slice(22, 26).trim()) || 0;
      const element = inferElement(atomName, line.slice(76, 78));
      const bRaw = line.slice(60, 66).trim();
      const bVal = bRaw ? Number(bRaw) : NaN;
      const bFactor = Number.isFinite(bVal) ? bVal : undefined;
      if (isHet) {
        if (resname !== 'HOH' && resname !== 'WAT' && hetero.length < MAX_HETERO) {
          hetero.push({ x, y, z, chain, resname, resseq, name: atomName, element, isHetero: true, bFactor });
        }
      } else if (atomName === 'CA' || atomName === "C4'") {
        const list = backbone.get(chain) ?? [];
        list.push({ x, y, z, chain, resname, resseq, name: atomName, element, isHetero: false, bFactor });
        backbone.set(chain, list);
      } else if (nonBackboneAtoms.length < MAX_LIGAND) {
        nonBackboneAtoms.push({ x, y, z, chain, resname, resseq, name: atomName, element, isHetero: false, bFactor });
      }
    }
  }
  if (parsedPdb && backbone.size === 0 && nonBackboneAtoms.length > 0) {
    // Small-molecule pose in PDB/PDBQT without CA atoms
    ligandAtoms.push(...nonBackboneAtoms);
  }

  // Fallback for V2000 SDF / MOL blocks when no PDB records were seen
  if (!parsedPdb && lines.length >= 4) {
    const countsLine = lines[3] ?? '';
    const nAtoms = Number(countsLine.slice(0, 3).trim());
    const nLinks = Number(countsLine.slice(3, 6).trim());
    if (Number.isInteger(nAtoms) && nAtoms > 0 && lines.length >= 4 + nAtoms) {
      for (let i = 0; i < nAtoms; i += 1) {
        const l = lines[4 + i] ?? '';
        const x = Number(l.slice(0, 10).trim());
        const y = Number(l.slice(10, 20).trim());
        const z = Number(l.slice(20, 30).trim());
        const rawEl = l.slice(31, 34).trim() || 'C';
        const element = inferElement(rawEl, rawEl);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        atomCount += 1;
        track(x, y, z);
        if (ligandAtoms.length < MAX_LIGAND) {
          ligandAtoms.push({ x, y, z, chain: 'L', resname: 'LIG', resseq: 1, name: rawEl, element, isHetero: true });
        }
      }
      if (Number.isInteger(nLinks) && nLinks > 0 && lines.length >= 4 + nAtoms + nLinks) {
        const explicit: Bond3D[] = [];
        for (let i = 0; i < nLinks; i += 1) {
          const bl = lines[4 + nAtoms + i] ?? '';
          const aIdx = Number(bl.slice(0, 3).trim()) - 1;
          const bIdx = Number(bl.slice(3, 6).trim()) - 1;
          const ord = Number(bl.slice(6, 9).trim()) || 1;
          if (aIdx >= 0 && bIdx >= 0 && aIdx < ligandAtoms.length && bIdx < ligandAtoms.length && aIdx !== bIdx) {
            explicit.push({ a: aIdx, b: bIdx, order: ord });
          }
        }
        ligandBonds = explicit;
      }
    }
  }

  if (ligandBonds.length === 0 && ligandAtoms.length > 1) {
    ligandBonds = inferCovalentBonds(ligandAtoms, false);
  }
  const heteroBonds = hetero.length > 1 ? inferCovalentBonds(hetero, true) : [];

  const bounds =
    atomCount > 0 && Number.isFinite(minX)
      ? {
          min: [minX, minY, minZ] as [number, number, number],
          max: [maxX, maxY, maxZ] as [number, number, number],
          center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2] as [number, number, number],
          radius: Math.max(10, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2),
        }
      : null;

  return {
    backbone,
    hetero,
    heteroBonds,
    ligandAtoms,
    ligandBonds,
    bounds,
    atomCount,
    chainCount: backbone.size,
  };
}
