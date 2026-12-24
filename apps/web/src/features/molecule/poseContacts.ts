import type { PoseContactsDoc } from "../../shared/api";
import type { ViewerContact } from "../../shared/viewer";

const siteLabel = (chain: unknown, residue: unknown, number: unknown) =>
  (chain ? String(chain) + ":" : "") + String(residue) + String(number);

export type ZincNonDonorAtom = {
  label: string;
  element: string;
  distance: number;
  cutoffA?: number;
  covalentClash?: boolean;
  covalentLimitA?: number;
};

export function selectedPoseContacts(doc: PoseContactsDoc) {
  const nearest = new Map<string, string>();
  const zinc = new Map<string, Array<{ label: string; distance: number }>>();
  const zincNonDonors = new Map<string, ZincNonDonorAtom[]>();
  for (const pair of doc.pairs ?? []) {
    const { chain, resname, resnum, receptor_atom: receptor, ligand_atom: ligand, distance_angstrom: distance } = pair;
    const site = siteLabel(chain, resname, resnum);
    if (typeof receptor !== "string" || typeof ligand !== "string" || typeof distance !== "number") continue;
    if (!nearest.has(site)) nearest.set(site, receptor + " · " + ligand);
    const receptorElement = String(pair.receptor_element ?? receptor).toUpperCase();
    const rawLigEl = typeof pair.ligand_element === "string" && pair.ligand_element
      ? pair.ligand_element
      : ligand.match(/^([A-Za-z]{1,2})(?=\d|$)/)?.[1];
    const ligandElement = rawLigEl ? String(rawLigEl).toUpperCase() : "";
    if (receptorElement === "ZN") {
      const isDonor = typeof pair.is_metal_donor === "boolean"
        ? pair.is_metal_donor
        : ["N", "O", "S"].includes(ligandElement);
      if (isDonor) {
        const atoms = zinc.get(site) ?? [];
        atoms.push({ label: ligand, distance });
        zinc.set(site, atoms);
      } else if (pair.non_donor_metal_clash === true) {
        const atoms = zincNonDonors.get(site) ?? [];
        atoms.push({
          label: ligand,
          element: ligandElement || "?",
          distance,
          cutoffA: typeof pair.non_donor_metal_cutoff_A === "number" ? pair.non_donor_metal_cutoff_A : undefined,
          covalentClash: pair.covalent_metal_clash === true,
          covalentLimitA: typeof pair.covalent_limit_A === "number" ? pair.covalent_limit_A : undefined,
        });
        zincNonDonors.set(site, atoms);
      }
    }
  }
  const residues = doc.residues.flatMap((row) => {
    if (typeof row.min_distance_A !== "number") return [];
    const residue = siteLabel(row.chain, row.resname, String(row.resnum) + (row.icode ?? ""));
    return [{ residue, atoms: nearest.get(residue) ?? "—", distance_A: row.min_distance_A, interaction: "proximity" }];
  });
  return {
    residues,
    zinc: [...zinc].map(([site, atoms]) => ({ site, atoms })),
    zincNonDonors: [...zincNonDonors].map(([site, atoms]) => ({ site, atoms })),
  };
}

/**
 * The pairs of a contacts document as the 3D view takes them: the residue as this page names it (the same words as the table), the
 * receptor atom, the element of the pose's atom and where the server counts it, and the distance the server measured. A pair that
 * lacks any of them is left out. The view draws a line only where the files it holds give that distance: nothing is said here that the
 * server did not.
 */
export function contactPairsForViewer(doc: PoseContactsDoc): ViewerContact[] {
  const out: ViewerContact[] = [];
  for (const pair of doc.pairs ?? []) {
    const { chain, resname, resnum, receptor_atom: atom, ligand_atom: named, ligand_element: element, ligand_atom_index: index, distance_angstrom: distance } = pair;
    if (typeof atom !== "string" || typeof resname !== "string" || typeof distance !== "number") continue;
    const ligandElement =
      typeof element === "string" && element ? element : typeof named === "string" ? named.match(/^([A-Za-z]{1,2})(?=\d|$)/)?.[1] : undefined;
    if (!ligandElement) continue;
    out.push({
      residue: siteLabel(chain, resname, resnum),
      atom,
      ligandElement,
      ligandIndex: typeof index === "number" ? index : -1,
      ...(typeof named === "string" && named ? { ligandAtom: named } : {}),
      distance,
    });
  }
  return out;
}

/** Every pair of one residue, nearest first: the atoms of the residue and of the pose that lie within the cutoff of each other. */
export function residuePairs(doc: PoseContactsDoc, residue: string): Array<{ residue: string; atoms: string; distance_A: number; interaction: string }> {
  const rows: Array<{ residue: string; atoms: string; distance_A: number; interaction: string }> = [];
  for (const pair of doc.pairs ?? []) {
    const { chain, resname, resnum, receptor_atom: atom, ligand_atom: ligand, distance_angstrom: distance } = pair;
    if (siteLabel(chain, resname, resnum) !== residue) continue;
    if (typeof atom !== "string" || typeof ligand !== "string" || typeof distance !== "number") continue;
    rows.push({ residue, atoms: atom + " · " + ligand, distance_A: distance, interaction: "proximity" });
  }
  return rows.sort((a, b) => a.distance_A - b.distance_A);
}
