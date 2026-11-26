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
  expect(contacts.zincNonDonors).toEqual([]);
});

it("separates non-donor C-Zn clashes from donor coordination and handles element fallback", () => {
  const site = { chain: "M", resname: "ZN", resnum: 301 };
  const contacts = selectedPoseContacts({
    pose_id: "zn-clash", cutoff_A: 4,
    residues: [{ ...site, min_distance_A: 2.15, atoms_within: 3, icode: null, ligand_atoms: [] }],
    pairs: [
      { ...site, receptor_atom: "ZN", receptor_element: "ZN", ligand_atom: "O17", ligand_element: "O", distance_angstrom: 2.15, is_metal_donor: true, non_donor_metal_clash: false },
      { ...site, receptor_atom: "ZN", receptor_element: "ZN", ligand_atom: "Cl1", distance_angstrom: 2.38, is_metal_donor: true, non_donor_metal_clash: false },
      { ...site, receptor_atom: "ZN", receptor_element: "ZN", ligand_atom: "C9", distance_angstrom: 2.42, is_metal_donor: false, non_donor_metal_clash: true, non_donor_metal_cutoff_A: 2.8, covalent_metal_clash: true, covalent_limit_A: 2.574 },
      { ...site, receptor_atom: "ZN", receptor_element: "ZN", ligand_atom: "C10", ligand_element: "C", distance_angstrom: 2.82, is_metal_donor: false, non_donor_metal_clash: false, non_donor_metal_cutoff_A: 2.8 },
    ],
  });
  expect(contacts.zinc).toEqual([
    { site: "M:ZN301", atoms: [{ label: "O17", distance: 2.15 }, { label: "Cl1", distance: 2.38 }] },
  ]);
  expect(contacts.zincNonDonors).toEqual([
    {
      site: "M:ZN301",
      atoms: [{ label: "C9", element: "C", distance: 2.42, cutoffA: 2.8, covalentClash: true, covalentLimitA: 2.574 }],
    },
  ]);
});
