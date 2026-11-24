import { expect, it } from "vitest";
import { readReferenceLigand } from "./ReferenceLigandOverlay";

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
