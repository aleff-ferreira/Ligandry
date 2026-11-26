import type { PoseContactsDoc } from "../../shared/api";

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
