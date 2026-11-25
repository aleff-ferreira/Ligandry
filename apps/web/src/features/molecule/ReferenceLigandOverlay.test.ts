import { expect, it } from "vitest";
import { readReferenceLigand, readReferencePeptide } from "./ReferenceLigandOverlay";

const ligand = [
  "Crystal RS2", "  Ligandry      3D", "", "  2  1  0  0  0  0            999 V2000 ",
  "    1.2500    2.5000    3.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    2.5000    2.5000    3.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  1  0  0  0  0", "M  END",
].join("\r\n");

it("keeps the crystal title and coordinates of a single reference ligand", () => {
  const parsed = readReferenceLigand(ligand + "\r\n$$$$\r\n", "reference.sdf");
  expect(parsed?.name).toBe("Crystal RS2");
  expect(parsed?.model).toContain("    1.2500    2.5000    3.0000 C");
});

it("rejects unreadable or multi-molecule reference uploads", () => {
  expect(readReferenceLigand("ATOM", "reference.sdf")).toBeNull();
  expect(readReferenceLigand(ligand + "\r\n$$$$\r\n" + ligand, "reference.sdf")).toBeNull();
});

it("preserves the title and coordinates of a peptide in a single PDB model", () => {
  const record = [
    "TITLE     Collagen cleavage segment",
    "ATOM      1  CA  GLY C 975       1.250   2.500   3.000  1.00  0.00           C",
    "ATOM      2  CA  LEU C 976       2.500   2.500   3.000  1.00  0.00           C",
    "END",
  ].join("\n");
  expect(readReferencePeptide(record, "collagen.pdb")).toEqual({
    name: "Collagen cleavage segment",
    model: record,
  });
  expect(readReferencePeptide(ligand, "collagen.pdb")).toBeNull();
  expect(readReferencePeptide("MODEL        1\n" + record + "\nENDMDL\nMODEL        2\n" + record, "collagen.pdb")).toBeNull();
});
