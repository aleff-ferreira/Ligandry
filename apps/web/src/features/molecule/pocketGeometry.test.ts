// The pocket map's geometry: the pose on its own plane, and the direction of each residue that touches it.
import { describe, expect, it } from "vitest";
import type { ViewerContact } from "../../shared/viewer";
import { clearestView, pocketGeometry, principalAxes } from "./pocketGeometry";

/** A number in a column of fixed width, written by hand: number formatting for people lives in shared/lib/format. */
const fixed = (x: number, width: number, decimals: number) => {
  const digits = String(Math.round(Math.abs(x) * 10 ** decimals)).padStart(decimals + 1, "0");
  return `${x < 0 ? "-" : ""}${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.padStart(width);
};
/** A V2000 record of a pose: atoms as [element, x, y, z], bonds as [a, b, order] counted from 1. */
function sdf(atoms: Array<[string, number, number, number]>, bonds: Array<[number, number, number]>): string {
  const lines = ["pose", "  test", "", `${String(atoms.length).padStart(3)}${String(bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`];
  for (const [e, x, y, z] of atoms) lines.push(`${fixed(x, 10, 4)}${fixed(y, 10, 4)}${fixed(z, 10, 4)} ${e.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`);
  for (const [a, b, o] of bonds) lines.push(`${String(a).padStart(3)}${String(b).padStart(3)}${String(o).padStart(3)}  0`);
  lines.push("M  END", "$$$$");
  return lines.join("\n");
}
/** A protein atom as a PDB record: one residue each, in chain A. */
function atom(serial: number, name: string, residue: string, seq: number, x: number, y: number, z: number, element: string): string {
  return `ATOM  ${String(serial).padStart(5)} ${name.padEnd(4)} ${residue} A${String(seq).padStart(4)}    ${fixed(x, 8, 3)}${fixed(y, 8, 3)}${fixed(z, 8, 3)}  1.00  0.00          ${element.padStart(2)}`;
}

// A benzene ring in the x-z plane, with a hydroxyl: the ring of six carbons at 1.4 A, the oxygen 1.36 A out from the first.
const ring: Array<[string, number, number, number]> = Array.from({ length: 6 }, (_, k): [string, number, number, number] => [
  "C", 1.4 * Math.cos((k * Math.PI) / 3), 0, 1.4 * Math.sin((k * Math.PI) / 3),
]);
const POSE = sdf([...ring, ["O", 2.76, 0, 0]], [[1, 2, 2], [2, 3, 1], [3, 4, 2], [4, 5, 1], [5, 6, 2], [6, 1, 1], [1, 7, 1]]);
const dist = (a: [string, number, number, number], b: [string, number, number, number]) => Math.hypot(a[1] - b[1], a[2] - b[2], a[3] - b[3]);

/** The pair the server would name for a receptor atom at `at`: the nearest atom of the pose, at its distance, to two decimals. */
function contact(residue: string, name: string, at: [number, number, number], ligandAtom: number): ViewerContact {
  const poseAtoms = [...ring, ["O", 2.76, 0, 0] as [string, number, number, number]];
  const target = poseAtoms[ligandAtom]!;
  return { residue, atom: name, ligandElement: target[0], ligandIndex: ligandAtom, distance: Math.round(Math.hypot(at[0] - target[1], at[1] - target[2], at[2] - target[3]) * 100) / 100 };
}

describe("the axes of a cloud of points", () => {
  it("are the directions it extends in, the longest first", () => {
    const points: Array<[number, number, number]> = [];
    for (let i = -5; i <= 5; i += 1) for (let j = -2; j <= 2; j += 1) points.push([i, 0.01 * i, 0.3 * j + 0.2 * i]);
    const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const p of points) for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) cov[r]![c]! += p[r]! * p[c]!;
    const [first, second, third] = principalAxes(cov);
    expect(Math.abs(first![0])).toBeGreaterThan(0.9);
    for (const axis of [first!, second!, third!]) expect(Math.hypot(...axis)).toBeCloseTo(1, 9);
    expect(Math.abs(first![0] * second![0] + first![1] * second![1] + first![2] * second![2])).toBeLessThan(1e-9);
    expect(Math.abs(third![1])).toBeGreaterThan(0.99);
  });
});

describe("the pose in its plane", () => {
  // Three residues round the ring in its plane, at 0, 90 and 200 degrees, 3.6 A from its middle; one more above the ring.
  const around = (deg: number, y = -0.2): [number, number, number] => [3.6 * Math.cos((deg * Math.PI) / 180), y, 3.6 * Math.sin((deg * Math.PI) / 180)];
  const spots: Array<[string, string, number, number]> = [["LEU", "CD1", 1, 0], ["SER", "OG", 2, 90], ["PHE", "CZ", 3, 200]];
  const receptor = (extra: string[] = []) => [...spots.map(([r, n, seq, deg], i) => atom(i + 1, n, r, seq, ...around(deg), n[0]!)), ...extra].join("\n");
  // Each touches the ring atom nearest to it.
  const nearest = (deg: number): number => {
    const target = around(deg);
    return ring.map((a, i) => [i, Math.hypot(target[0] - a[1], target[1] - a[2], target[2] - a[3])] as const).sort((p, q) => p[1] - q[1])[0]![0];
  };
  const pairsAt = (y: number) => spots.map(([r, n, seq, deg]) => contact(`A:${r}${seq}`, n, around(deg, y), nearest(deg)));
  const pairs = pairsAt(-0.2);

  it("keeps the distances of a flat pose, and the bonds with their orders", () => {
    const g = pocketGeometry(POSE, receptor(), pairs)!;
    expect(g.atoms).toHaveLength(7);
    const all = [...ring, ["O", 2.76, 0, 0] as [string, number, number, number]];
    for (let i = 0; i < 7; i += 1) for (let j = i + 1; j < 7; j += 1) {
      expect(Math.hypot(g.atoms[i]!.x - g.atoms[j]!.x, g.atoms[i]!.y - g.atoms[j]!.y)).toBeCloseTo(dist(all[i]!, all[j]!), 3);
    }
    expect(g.atoms.map((a) => a.element)).toEqual(["C", "C", "C", "C", "C", "C", "O"]);
    expect(g.bonds).toHaveLength(7);
    expect(g.bonds.filter((b) => b.order === 2)).toHaveLength(3);
    // The middle of the pose is the origin.
    const mean = g.atoms.reduce((s, a) => [s[0]! + a.x / 7, s[1]! + a.y / 7], [0, 0]);
    expect(Math.hypot(mean[0]!, mean[1]!)).toBeLessThan(1e-9);
  });

  it("puts each residue where it lies round the pose, the atom it touches with it", () => {
    const g = pocketGeometry(POSE, receptor(), pairs)!;
    const turn = (a: number, b: number) => ((((b - a) * 180) / Math.PI + 540) % 360) - 180;
    const [a, b, c] = ["A:LEU1", "A:SER2", "A:PHE3"].map((k) => g.residues[k]!);
    // The directions are those from the middle of the pose, which is the ring's middle drawn towards the hydroxyl by a seventh of its length.
    const from = (deg: number) => (Math.atan2(3.6 * Math.sin((deg * Math.PI) / 180), 3.6 * Math.cos((deg * Math.PI) / 180) - 2.76 / 7) * 180) / Math.PI;
    // Which way the picture turns is the view's, but it is the same for all three.
    const sign = Math.sign(turn(a!.angle, b!.angle) * (from(90) - from(0)));
    expect(sign).not.toBe(0);
    expect(turn(a!.angle, b!.angle)).toBeCloseTo(sign * (from(90) - from(0)), 1);
    expect(turn(a!.angle, c!.angle)).toBeCloseTo(sign * (((from(200) - from(0) + 540) % 360) - 180), 1);
    expect(g.residues["A:LEU1"]!.atom).toBe(nearest(0));
    expect(g.residues["A:SER2"]!.atom).toBe(nearest(90));
  });

  it("is seen from the side away from the residues, so the picture has one handedness for them and the other when they stand on the other side", () => {
    const handed = (g: NonNullable<ReturnType<typeof pocketGeometry>>) => {
      // The turn from the first carbon to the second, about the middle: counter-clockwise on a screen with y downwards is a negative cross product.
      const [p, q] = [g.atoms[0]!, g.atoms[1]!];
      return Math.sign(p.x * q.y - p.y * q.x);
    };
    const behind = pocketGeometry(POSE, receptor(), pairs)!;
    const mirrored = pocketGeometry(POSE, spots.map(([r, n, seq, deg], i) => atom(i + 1, n, r, seq, ...around(deg, 0.4), n[0]!)).join("\n"), pairsAt(0.4))!;
    expect(handed(behind)).not.toBe(0);
    expect(handed(mirrored)).toBe(-handed(behind));
  });

  it("gives a residue straight above the pose the direction of the atom it touches", () => {
    const above: [number, number, number] = [1.4, 3.4, 0];
    const g = pocketGeometry(POSE, receptor([atom(9, "CB", "VAL", 4, ...above, "C")]), [...pairs, contact("A:VAL4", "CB", above, 0)])!;
    const v = g.residues["A:VAL4"]!;
    expect(v.atom).toBe(0);
    expect(Math.hypot(Math.cos(v.angle) - g.atoms[0]!.x / Math.hypot(g.atoms[0]!.x, g.atoms[0]!.y), Math.sin(v.angle) - g.atoms[0]!.y / Math.hypot(g.atoms[0]!.x, g.atoms[0]!.y))).toBeLessThan(1e-6);
  });

  it("leaves out a residue whose pair the files do not agree with, and gives nothing where there is nothing to lay out", () => {
    const wrong = { ...pairs[0]!, distance: pairs[0]!.distance + 0.5 };
    expect(Object.keys(pocketGeometry(POSE, receptor(), [wrong, pairs[1]!])!.residues)).toEqual(["A:SER2"]);
    expect(pocketGeometry("ATOM  ", receptor(), pairs)).toBeNull();
    expect(pocketGeometry(POSE, "", pairs)).toBeNull();
    expect(pocketGeometry(sdf([["C", 0, 0, 0]], []), receptor(), [])).toBeNull();
  });
});

describe("the view of a large molecule", () => {
  it("is looked for in fewer directions the more atoms there are, so that a peptide never holds the page up", () => {
    const atoms = Array.from({ length: 400 }, (_, i): [number, number, number] => [Math.cos(i * 0.7) * (5 + (i % 9)), Math.sin(i * 0.7) * (5 + (i % 7)), (i * 0.13) % 25]);
    const started = performance.now();
    const view = clearestView(atoms, [0, 0, 1]);
    // 400 atoms in 400 directions took close to three seconds; the budget takes about a tenth of a second of an idle machine.
    expect(performance.now() - started).toBeLessThan(1200);
    expect(Math.hypot(...view)).toBeCloseTo(1, 6);
  });
});
