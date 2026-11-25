import { expect, it } from "vitest";
import { selectedPoseContacts } from "./poseContacts";

it("retains separate zinc-to-oxygen distances for the selected pose", () => {
  const site = { chain: "M", resname: "ZN", resnum: 301 };
  const contacts = selectedPoseContacts({
    pose_id: "example-65", cutoff_A: 4,
    residues: [{ ...site, min_distance_A: 2.37, atoms_within: 1, icode: null, ligand_atoms: [] }],
    pairs: [
      { ...site, receptor_atom: "ZN", ligand_atom: "O17", distance_angstrom: 2.37 },
      { ...site, receptor_atom: "ZN", ligand_atom: "C9", distance_angstrom: 2.48 },
      { ...site, receptor_atom: "ZN", ligand_atom: "O21", distance_angstrom: 2.49 },
    ],
  });
  expect(contacts.residues).toEqual([
    { residue: "M:ZN301", atoms: "ZN · O17", distance_A: 2.37, interaction: "proximity" },
  ]);
  expect(contacts.zinc).toEqual([
    { site: "M:ZN301", atoms: [{ label: "O17", distance: 2.37 }, { label: "O21", distance: 2.49 }] },
  ]);
});
