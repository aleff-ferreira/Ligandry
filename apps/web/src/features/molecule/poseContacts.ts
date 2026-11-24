import type { PoseContactsDoc } from "../../shared/api";

const siteLabel = (chain: unknown, residue: unknown, number: unknown) =>
  (chain ? String(chain) + ":" : "") + String(residue) + String(number);

export function selectedPoseContacts(doc: PoseContactsDoc) {
  const nearest = new Map<string, string>();
  const zinc = new Map<string, Array<{ label: string; distance: number }>>();
  for (const pair of doc.pairs ?? []) {
    const { chain, resname, resnum, receptor_atom: receptor, ligand_atom: ligand, distance_angstrom: distance } = pair;
    const site = siteLabel(chain, resname, resnum);
    if (typeof receptor !== "string" || typeof ligand !== "string" || typeof distance !== "number") continue;
    if (!nearest.has(site)) nearest.set(site, receptor + " · " + ligand);
    const receptorElement = String(pair.receptor_element ?? receptor).toUpperCase();
    const ligandElement = pair.ligand_element ?? ligand.match(/^[NOS](?=\d*$)/)?.[0];
    if (receptorElement === "ZN" && ["N", "O", "S"].includes(String(ligandElement).toUpperCase())) {
      const atoms = zinc.get(site) ?? [];
      atoms.push({ label: ligand, distance });
      zinc.set(site, atoms);
    }
  }
  const residues = doc.residues.flatMap((row) => {
    if (typeof row.min_distance_A !== "number") return [];
    const residue = siteLabel(row.chain, row.resname, String(row.resnum) + (row.icode ?? ""));
    return [{ residue, atoms: nearest.get(residue) ?? "—", distance_A: row.min_distance_A, interaction: "proximity" }];
  });
  return { residues, zinc: [...zinc].map(([site, atoms]) => ({ site, atoms })) };
}
