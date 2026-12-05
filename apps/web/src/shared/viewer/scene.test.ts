// From structures to instances: the tube, the pocket residues and the pose, with the right slots and layers.
import { describe, expect, it } from 'vitest';
import { DEMO_BOX, demoLigandPdb, demoReceptorPdb, pdbAtom } from './fixtures';
import { SLOT } from './palette';
import { buildPocket, buildPose, buildReceptor, CYLINDER_FLOATS, LAYER, pocketNames, selectPocket, SPHERE_FLOATS } from './scene';
import { parseStructure } from './structure';

const receptor = parseStructure(demoReceptorPdb());
const ligand = parseStructure(demoLigandPdb());

const slotsOf = (spheres: Float32Array): Set<number> => new Set(Array.from({ length: spheres.length / SPHERE_FLOATS }, (_, i) => spheres[i * SPHERE_FLOATS + 4]!));

describe('the demo fixtures', () => {
  it('parse as a protein of two helices, a zinc and a ligand', () => {
    expect(receptor.stats.chains).toEqual(['A']);
    expect(receptor.residues.filter((r) => !r.hetero)).toHaveLength(48);
    expect(receptor.residues.some((r) => r.name === 'ZN')).toBe(true);
    expect(ligand.count).toBe(6 + 4 + 2 + 3);
  });
});

describe('buildReceptor', () => {
  const built = buildReceptor(receptor);

  it('draws one neutral tube per chain, as capsules of the chain tint', () => {
    expect(built.part.sphereCount).toBeGreaterThan(48);
    expect(built.part.tubeCount).toBeGreaterThan(40);
    const slots = slotsOf(built.part.spheres);
    expect(slots.has(SLOT.CHAIN0)).toBe(true);
    // Never an engine accent on a protein (UX_SPEC 4.1).
    for (const engine of [SLOT.CARBON_AD, SLOT.CARBON_GN, SLOT.CARBON_VG, SLOT.CARBON_B2, SLOT.CARBON_DB]) expect(slots.has(engine)).toBe(false);
    expect(built.chains).toBe(1);
  });

  it('puts every instance on the receptor layer', () => {
    for (let i = 0; i < built.part.sphereCount; i += 1) expect(built.part.spheres[i * SPHERE_FLOATS + 5]).toBe(LAYER.RECEPTOR);
    for (let i = 0; i < built.part.tubeCount; i += 1) expect(built.part.tube[i * CYLINDER_FLOATS + 9]).toBe(LAYER.RECEPTOR);
    for (let i = 0; i < built.part.cylinderCount; i += 1) expect(built.part.cylinders[i * CYLINDER_FLOATS + 9]).toBe(LAYER.RECEPTOR);
  });

  it('draws the zinc as a metal ball and lists it as a cofactor', () => {
    expect(built.cofactors).toEqual(['ZN']);
    expect(slotsOf(built.part.spheres).has(SLOT.METAL)).toBe(true);
  });

  it('lets a person point at a residue and at the zinc', () => {
    const picks = built.part.picks;
    expect(picks.count).toBeGreaterThan(48);
    const first = picks.describe(0);
    expect(first.kind).toBe('residue');
    expect(first.atom).toBe('CA');
    expect(first.chain).toBe('A');
    expect(picks.describe(picks.count - 1).atom).toBe('ZN');
  });

  it('bounds what it draws', () => {
    expect(built.part.radius).toBeGreaterThan(10);
    expect(built.part.radius).toBeLessThan(60);
  });
});

describe('buildReceptor on a prepared receptor, whose every atom is an ATOM record (F218)', () => {
  // The receptor the results page draws is the prepared PDBQT converted to PDB with its record names kept (ligandry/poses.py
  // pdbqt_to_pdb), and a PDBQT writes a zinc, a calcium or a kept cofactor as ATOM like the rest of the protein.
  const asAtoms = (text: string): string => text.replace(/^HETATM/gm, 'ATOM  ');
  const withIons = (extra: string[] = []): string => [asAtoms(demoReceptorPdb()).replace(/\nEND$/, ''), pdbAtom(900, 'CA', 'CA', 'A', 101, [20, 5, 24], 'CA', 'ATOM  '), ...extra, 'END'].join('\n');
  const atomPicks = (b: ReturnType<typeof buildReceptor>) => Array.from({ length: b.part.picks.count }, (_, i) => b.part.picks.describe(i)).filter((p) => p.kind === 'atom');

  it('draws its metals and lists them as cofactors, as it does when the file writes them as HETATM', () => {
    const built = buildReceptor(parseStructure(withIons()));
    expect(built.cofactors).toEqual(['ZN', 'CA']);
    expect(atomPicks(built).map((p) => p.element)).toEqual(['Zn', 'Ca']);
    const same = buildReceptor(parseStructure(demoReceptorPdb()));
    expect(same.cofactors).toEqual(['ZN']);
    expect(built.part.sphereCount).toBe(same.part.sphereCount + 1);                    // the same drawing, and the calcium
  });

  it('covers every ion with what it draws, so the dot surface computed around it never floats outside the scene', () => {
    // The surface is built around all the heavy atoms of the file (startSurface), ions included: an ion that was not drawn left its
    // dots in the air, outside the bounds the camera and the clip are fitted to.
    const far = parseStructure(withIons([pdbAtom(901, 'ZN', 'ZN', 'A', 102, [60, 5, 24], 'ZN', 'ATOM  ')]));
    const { center, radius } = buildReceptor(far).part;
    const ions = Array.from({ length: far.count }, (_, i) => i).filter((i) => far.z[i] === 30 || far.z[i] === 20);
    expect(ions).toHaveLength(3);
    for (const i of ions) expect(Math.hypot(far.xyz[3 * i]! - center[0], far.xyz[3 * i + 1]! - center[1], far.xyz[3 * i + 2]! - center[2])).toBeLessThanOrEqual(radius + 1e-3);
  });

  it('leaves a modified amino acid in the chain: it has a C-alpha to draw the backbone through', () => {
    const lines = asAtoms(demoReceptorPdb()).split('\n').map((l) => (l.startsWith('ATOM') && l.slice(22, 26).trim() === '5' ? `${l.slice(0, 17)}TPO${l.slice(20)}` : l));
    const built = buildReceptor(parseStructure(lines.join('\n')));
    expect(built.cofactors).not.toContain('TPO');
    // Still one pick on the backbone for each of the 48 residues, the modified one included.
    expect(Array.from({ length: built.part.picks.count }, (_, i) => built.part.picks.describe(i)).filter((p) => p.kind === 'residue')).toHaveLength(48);
  });

  it('does not list a water as a cofactor', () => {
    const water = [pdbAtom(902, 'O', 'HOH', 'A', 300, [8, 8, 20], 'O', 'ATOM  ')];
    expect(buildReceptor(parseStructure(withIons(water))).cofactors).toEqual(['ZN', 'CA']);
  });

  it('draws a molecule that came with no receptor even when its records are ATOM (a pose file given as the structure)', () => {
    const molecule = [pdbAtom(1, 'C1', 'UNL', 'A', 1, [0, 0, 0], 'C', 'ATOM  '), pdbAtom(2, 'O1', 'UNL', 'A', 1, [1.3, 0, 0], 'O', 'ATOM  ')].join('\n');
    const built = buildReceptor(parseStructure(molecule));
    expect(built.part.sphereCount).toBe(2);
    expect(built.cofactors).toEqual(['UNL']);
  });
});

describe('selectPocket', () => {
  it('picks the residues within the cut-off of a ligand atom, nearest first when capped', () => {
    const all = selectPocket(receptor, { ligand: ligand.xyz, box: null }, 4.5, 400);
    expect(all.residues.length).toBeGreaterThan(0);
    expect(all.capped).toBe(false);
    const capped = selectPocket(receptor, { ligand: ligand.xyz, box: null }, 6, 3);
    expect(capped.residues).toHaveLength(3);
    expect(capped.capped).toBe(true);
    expect(capped.qualified).toBeGreaterThan(3);
  });

  it('picks the residues inside the box when there is no ligand', () => {
    const inside = selectPocket(receptor, { ligand: new Float32Array(0), box: DEMO_BOX }, 4.5, 400);
    expect(inside.residues.length).toBeGreaterThan(5);
    for (const ri of inside.residues) {
      const r = receptor.residues[ri]!;
      let any = false;
      for (let a = r.start; a < r.end; a += 1) {
        if (Math.abs(receptor.xyz[3 * a]! - DEMO_BOX.center[0]) <= DEMO_BOX.size[0] / 2 && Math.abs(receptor.xyz[3 * a + 1]! - DEMO_BOX.center[1]) <= DEMO_BOX.size[1] / 2 && Math.abs(receptor.xyz[3 * a + 2]! - DEMO_BOX.center[2]) <= DEMO_BOX.size[2] / 2) any = true;
      }
      expect(any).toBe(true);
    }
  });

  it('selects nothing when it has no ligand and no box', () => {
    expect(selectPocket(receptor, { ligand: new Float32Array(0), box: null }).residues).toEqual([]);
  });

  it('takes the residues near the molecule and not those inside the box once a molecule is shown: the box is an outline then', () => {
    const near = selectPocket(receptor, { ligand: ligand.xyz, box: null }, 4.5, 400).residues;
    const withBox = selectPocket(receptor, { ligand: ligand.xyz, box: DEMO_BOX }, 4.5, 400).residues;
    const boxOnly = selectPocket(receptor, { ligand: new Float32Array(0), box: DEMO_BOX }, 4.5, 400).residues;
    expect(withBox).toEqual(near);
    expect(boxOnly.length).toBeGreaterThan(near.length);                  // with no molecule the box does choose the pocket
  });

  it('never selects the hetero groups: they are drawn as cofactors', () => {
    const picked = selectPocket(receptor, { ligand: ligand.xyz, box: DEMO_BOX }, 20, 400);
    for (const ri of picked.residues) expect(receptor.residues[ri]!.hetero).toBe(false);
  });

  it('names them nearest first', () => {
    const picked = selectPocket(receptor, { ligand: ligand.xyz, box: null }, 6, 400);
    const names = pocketNames(receptor, picked.residues, picked.focus);
    expect(names).toHaveLength(picked.residues.length);
    expect(names[0]).toMatch(/^[A-Z]{3} \d+ A$/);
  });
});

describe('buildPocket', () => {
  it('draws the heavy atoms of the residues as thin sticks in neutral carbon, none hydrogen', () => {
    const picked = selectPocket(receptor, { ligand: ligand.xyz, box: null }, 4.5, 400);
    const part = buildPocket(receptor, picked.residues);
    expect(part.sphereCount).toBeGreaterThan(picked.residues.length * 3);
    expect(part.cylinderCount).toBeGreaterThan(picked.residues.length * 3);
    expect(slotsOf(part.spheres).has(SLOT.H)).toBe(false);
    expect(slotsOf(part.spheres).has(SLOT.CARBON_RECEPTOR)).toBe(true);
    expect(part.picks.describe(0).kind).toBe('atom');
  });
});

describe('buildPose', () => {
  const carbon = SLOT.CARBON_GN;
  const built = buildPose(ligand, 'pose-1', LAYER.POSE, carbon);

  it('tints the carbons with the given slot and colours the heteroatoms by element', () => {
    const slots = slotsOf(built.part.spheres);
    expect(slots.has(carbon)).toBe(true);
    expect(slots.has(SLOT.O)).toBe(true);
    expect(slots.has(SLOT.N)).toBe(true);
    expect(slots.has(SLOT.CARBON_POSE)).toBe(false);
  });

  it('hides the hydrogens on carbon and keeps the polar ones', () => {
    // 4 aromatic C-H are hidden; the O-H and the two N-H stay.
    expect(built.hydrogensHidden).toBe(4);
    expect(built.part.sphereCount).toBe(ligand.count - 4);
    expect(slotsOf(built.part.spheres).has(SLOT.H)).toBe(true);
  });

  it('bonds the ring and its substituents', () => {
    expect(built.part.cylinderCount).toBeGreaterThanOrEqual(6 + 2 + 3);
    expect(built.heavyAtoms).toBe(8);
  });

  it('draws on the layer it is given and answers picks with the pose id', () => {
    expect(built.part.spheres[5]).toBe(LAYER.POSE);
    expect(built.part.picks.describe(0).pose).toBe('pose-1');
    expect(built.part.picks.describe(0).element).toBe('C');
  });

  it('uses the bonds an SDF states and no others', () => {
    const sdf = ['two', '', '', '  2  1  0  0  0  0  0  0  0  0999 V2000', '    0.0000    0.0000    0.0000 C   0  0', '    5.0000    0.0000    0.0000 C   0  0', '  1  2  1  0', 'M  END'].join('\n');
    expect(buildPose(parseStructure(sdf), 'sdf', LAYER.POSE, SLOT.CARBON_POSE).part.cylinderCount).toBe(1);
  });
});

describe('buildPose bond orders', () => {
  // Acetaldehyde-like chain C-C=O plus a nitrile C#N and an aromatic bond, as an SDF that states its bond orders.
  const sdf = (types: number[]): string => {
    const atoms = ['    0.0000    0.0000    0.0000 C   0  0', '    1.5000    0.0000    0.0000 C   0  0', '    2.2000    1.1000    0.0000 O   0  0', '    2.2000   -1.2000    0.0000 N   0  0'];
    const bonds = [[1, 2], [2, 3], [2, 4]].map(([a, b], i) => `  ${a}  ${b}  ${types[i]}  0`);
    return ['m', '', '', '  4  3  0  0  0  0  0  0  0  0999 V2000', ...atoms, ...bonds, 'M  END'].join('\n');
  };

  it('draws a double bond as two sticks and a triple bond as three, where the file states the orders', () => {
    const built = buildPose(parseStructure(sdf([1, 2, 3])), 'p', LAYER.POSE, SLOT.CARBON_POSE);
    expect(built.statesOrders).toBe(true);
    // 1 (single) + 2 (double) + 3 (triple)
    expect(built.part.cylinderCount).toBe(6);
  });

  it('draws an aromatic bond as a thick stick beside a thin one', () => {
    const built = buildPose(parseStructure(sdf([4, 1, 1])), 'p', LAYER.POSE, SLOT.CARBON_POSE);
    expect(built.part.cylinderCount).toBe(2 + 1 + 1);
    const radii = Array.from({ length: built.part.cylinderCount }, (_, i) => built.part.cylinders[i * CYLINDER_FLOATS + 6]!);
    expect(Math.max(...radii)).toBeCloseTo(0.18, 5);
    expect(radii.filter((r) => r < 0.18 - 1e-6).length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the parallel sticks of a double bond apart by their own width, in the bond plane, and on the same atoms', () => {
    const built = buildPose(parseStructure(sdf([1, 2, 1])), 'p', LAYER.POSE, SLOT.CARBON_POSE);
    const rows = Array.from({ length: built.part.cylinderCount }, (_, i) => Array.from(built.part.cylinders.subarray(i * CYLINDER_FLOATS, (i + 1) * CYLINDER_FLOATS)));
    // The C=O bond: the two sticks have the same direction and sit a little way apart.
    const double = rows.filter((r) => r[6]! < 0.18 - 1e-6 && r[6]! > 0.08);
    expect(double).toHaveLength(2);
    const [x, y] = double as [number[], number[]];
    expect(Math.hypot(x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!)).toBeGreaterThan(0.1);
    expect(Math.hypot(x[3]! - y[3]!, x[4]! - y[4]!, x[5]! - y[5]!)).toBeCloseTo(Math.hypot(x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!), 5);
    // The sticks lie in the plane of the molecule (z stays 0): a double bond is drawn in the plane, not out of it.
    expect(x[2]).toBeCloseTo(0, 6);
    expect(y[2]).toBeCloseTo(0, 6);
  });

  it('says a file without bond orders states none, and draws every bond single', () => {
    const built = buildPose(ligand, 'p', LAYER.POSE, SLOT.CARBON_POSE);
    expect(built.statesOrders).toBe(false);
    const radii = new Set(Array.from({ length: built.part.cylinderCount }, (_, i) => Math.round(built.part.cylinders[i * CYLINDER_FLOATS + 6]! * 1000)));
    expect(radii.size).toBe(1);
  });

  it('reads a CONECT record that lists a partner twice as a double bond', () => {
    const text = [pdbAtom(1, 'C1', 'LIG', 'L', 1, [0, 0, 0], 'C', 'HETATM'), pdbAtom(2, 'O1', 'LIG', 'L', 1, [1.2, 0, 0], 'O', 'HETATM'), 'CONECT    1    2    2'].join('\n');
    const s = parseStructure(text);
    expect(Array.from(s.bondOrders ?? [])).toEqual([2]);
    expect(buildPose(s, 'c', LAYER.POSE, SLOT.CARBON_POSE).part.cylinderCount).toBe(2);
  });

  it('draws the stated double bond of a model-wrapped file, whose CONECT records come after the ENDMDL (F224)', () => {
    const text = ['MODEL        1', pdbAtom(1, 'C1', 'LIG', 'L', 1, [0, 0, 0], 'C', 'HETATM'), pdbAtom(2, 'O1', 'LIG', 'L', 1, [1.2, 0, 0], 'O', 'HETATM'), 'ENDMDL', 'CONECT    1    2    2', 'END'].join('\n');
    const built = buildPose(parseStructure(text), 'c', LAYER.POSE, SLOT.CARBON_POSE);
    expect(built.statesOrders, 'the page says the file states its orders').toBe(true);
    expect(built.part.cylinderCount, 'two parallel sticks').toBe(2);
  });
});

describe('a structure that is only a ligand (a pose with no receptor)', () => {
  it('draws as cofactor-style sticks without throwing', () => {
    const built = buildReceptor(parseStructure([pdbAtom(1, 'C1', 'LIG', 'L', 1, [0, 0, 0], 'C', 'HETATM'), pdbAtom(2, 'O1', 'LIG', 'L', 1, [1.3, 0, 0], 'O', 'HETATM')].join('\n')));
    expect(built.part.sphereCount).toBe(2);
    expect(built.part.cylinderCount).toBe(1);
    expect(built.cofactors).toEqual(['LIG']);
  });
});


describe("buildPose with the audit's bond roles", () => {
  // Four atoms in a row, one bond between each: N-CH2-C(=O)-N-CH3 shaped, so there is a free, a frozen and a cut bond to mark.
  // A coordinate in a column of ten with four decimals, written by hand (number formatting lives in shared/lib/format).
  const col = (v: number) => {
    const t = String(Math.round(Math.abs(v) * 10000)).padStart(5, '0');
    return `${v < 0 ? '-' : ''}${t.slice(0, -4)}.${t.slice(-4)}`.padStart(10);
  };
  const sdf = (atoms = 4) => {
    const rows = [['C', 0], ['C', 1.5], ['C', 3], ['C', 4.5], ['C', 6]].slice(0, atoms);
    const lines = ['chain', '', '', `${String(atoms).padStart(3)}${String(atoms - 1).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`];
    for (const [el, x] of rows) lines.push(`${col(Number(x))}${col(0)}${col(0)} ${String(el).padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`);
    for (let i = 1; i < atoms; i += 1) lines.push(`${String(i).padStart(3)}${String(i + 1).padStart(3)}  1  0`);
    return [...lines, 'M  END', '$$$$'].join('\n');
  };
  const slotsOfCylinders = (cylinders: Float32Array, count: number) => Array.from({ length: count }, (_, i) => cylinders[i * CYLINDER_FLOATS + 7]!);
  const roles = { atoms: 4, bonds: [
    { a: 0, b: 1, state: 'free' as const, reason: 'skeleton' },
    { a: 1, b: 2, state: 'frozen' as const, reason: 'amide' },
    { a: 2, b: 3, state: 'cut' as const, reason: 'cut' },
  ] };

  it('draws nothing extra unless roles are handed over', () => {
    const plain = buildPose(parseStructure(sdf()), 'p', LAYER.POSE, SLOT.CARBON_POSE);
    expect(plain.roles).toBeNull();
    expect(plain.part.cylinderCount).toBe(3);
  });

  it('adds one shape set per role on the pose\'s layer, with the role inks, and counts them', () => {
    const built = buildPose(parseStructure(sdf()), 'p', LAYER.POSE + 2, SLOT.CARBON_POSE, roles);
    expect(built.roles).toEqual({ free: 1, frozen: 1, user: 0, cut: 1, mismatch: false });
    expect(built.part.cylinderCount).toBe(3 + 2 + 2 + 3);                              // three sticks; sleeve and barrel; two bars; three dashes
    const slots = new Set(slotsOfCylinders(built.part.cylinders, built.part.cylinderCount));
    expect([SLOT.ROLE_FREE, SLOT.ROLE_FROZEN, SLOT.ROLE_CUT].every((slot) => slots.has(slot))).toBe(true);
    for (let i = 0; i < built.part.cylinderCount; i += 1) expect(built.part.cylinders[i * CYLINDER_FLOATS + 9]).toBe(LAYER.POSE + 2);
    expect(built.part.picks.count).toBe(4);                                            // roles are not something to point at: the atoms are
  });

  it('draws a dot for a bond fixed by the person, and counts it apart', () => {
    const built = buildPose(parseStructure(sdf()), 'p', LAYER.POSE, SLOT.CARBON_POSE, { atoms: 4, bonds: [{ a: 1, b: 2, state: 'frozen', reason: 'user' }] });
    expect(built.roles).toEqual({ free: 0, frozen: 0, user: 1, cut: 0, mismatch: false });
    expect(built.part.sphereCount).toBe(4 + 1);
  });

  it('draws nothing, and says why, on a file of another size than the roles were made for', () => {
    const built = buildPose(parseStructure(sdf(5)), 'p', LAYER.POSE, SLOT.CARBON_POSE, roles);
    expect(built.roles).toEqual({ free: 0, frozen: 0, user: 0, cut: 0, mismatch: true });
    expect(built.part.cylinderCount).toBe(4);                                          // the sticks only
  });

  it('skips a role whose atoms are not bonded in the file, rather than draw a bar in empty space', () => {
    const built = buildPose(parseStructure(sdf()), 'p', LAYER.POSE, SLOT.CARBON_POSE, { atoms: 4, bonds: [{ a: 0, b: 3, state: 'free', reason: null }, { a: 2, b: 9, state: 'free', reason: null }] });
    expect(built.roles).toEqual({ free: 0, frozen: 0, user: 0, cut: 0, mismatch: false });
    expect(built.part.cylinderCount).toBe(3);
  });
});


describe('buildPose with a protein riding on the pose (a model\'s own, induced-fit backbone)', () => {
  // A Boltz-2 or DynamicBind model comes with its protein: the file holds polymer residues and the ligand together.
  const complex = parseStructure(`${demoReceptorPdb()}\n${demoLigandPdb()}`);

  it('draws the protein as a thin dashed trace of its own ink and never as sticks, so only the ligand has atoms', () => {
    const built = buildPose(complex, 'model', LAYER.POSE, SLOT.CARBON_B2);
    expect(built.induced).toEqual({ chains: 1, residues: 48 });
    const tubeSlots = new Set(Array.from({ length: built.part.tubeCount }, (_, i) => built.part.tube[i * CYLINDER_FLOATS + 7]!));
    expect(tubeSlots).toEqual(new Set([SLOT.INDUCED]));
    expect(built.part.tubeCount).toBeGreaterThan(20);
    for (let i = 0; i < built.part.tubeCount; i += 1) expect(built.part.tube[i * CYLINDER_FLOATS + 6]).toBeLessThan(0.3);        // thin
    // the ligand and the zinc that came with the model: 15 + 1 atoms, none of the 48 residues' atoms
    expect(built.part.picks.count).toBeLessThan(20);
    expect(built.ligandXyz.length / 3).toBe(built.part.picks.count + built.hydrogensHidden);
  });

  it('is dashed: segments are drawn in runs with gaps between them, so it cannot be mistaken for the receptor\'s solid tube', () => {
    const solid = buildReceptor(complex).part.tubeCount;
    const dashed = buildPose(complex, 'model', LAYER.POSE, SLOT.CARBON_B2).part.tubeCount;
    expect(dashed).toBeGreaterThan(0);
    expect(dashed).toBeLessThan(solid);
  });

  it('keeps the bounds of the pose on the ligand, so the camera frames the molecule and not the protein', () => {
    const withProtein = buildPose(complex, 'model', LAYER.POSE, SLOT.CARBON_B2);
    const alone = buildPose(parseStructure(demoLigandPdb()), 'alone', LAYER.POSE, SLOT.CARBON_B2);
    expect(withProtein.part.radius).toBeLessThan(alone.part.radius + 3);
    expect(withProtein.induced).not.toBeNull();
    expect(alone.induced).toBeNull();
  });
});
