// The contacts of a pose: which of the server's pairs the files agree with, which are drawn, how a line is cut into dashes, and
// the camera that shows one across the view.
import { describe, expect, it } from 'vitest';
import { basisOf, eyeOf, fitDistance, MIN_DISTANCE, type CameraState } from './camera';
import { AGREES, blockers, contactRadius, contactView, dashes, keyOfResidue, nearestOf, pairsToDraw, placeContacts, residueKey } from './contacts';
import { demoLigandPdb, demoReceptorPdb, pdbAtom } from './fixtures';
import { vadd, vcross, vdistance, vdot, vlength, vnormalize, vscale, vsub } from './math';
import { atomAt, parseStructure } from './structure';
import type { Vec3, ViewerContact } from './types';

const receptor = parseStructure(demoReceptorPdb());
const ligand = parseStructure(demoLigandPdb());
const zinc = receptor.names.indexOf('ZN');
const oxygen = ligand.names.indexOf('O1');
const apart = vdistance(atomAt(receptor, zinc), atomAt(ligand, oxygen));
const round2 = (x: number) => Math.round(x * 100) / 100;

const pair = (extra: Partial<ViewerContact> = {}): ViewerContact => ({ residue: 'A:ZN100', atom: 'ZN', ligandElement: 'O', ligandIndex: oxygen, distance: round2(apart), ...extra });

describe('placing the server\'s pairs in the files', () => {
  it('finds the two atoms of a pair whose distance the files give', () => {
    const [placed, ...rest] = placeContacts(receptor, ligand, [pair()]);
    expect(rest).toHaveLength(0);
    expect(placed!.receptorAtom).toBe(zinc);
    expect(placed!.ligandAtom).toBe(oxygen);
    expect(placed!.a).toEqual(atomAt(receptor, zinc));
    expect(placed!.b).toEqual(atomAt(ligand, oxygen));
    expect(Math.abs(placed!.measured - placed!.contact.distance)).toBeLessThanOrEqual(AGREES);
  });

  it('leaves out a pair the files do not agree with: a line that disagreed with its number would be worse than none', () => {
    expect(placeContacts(receptor, ligand, [pair({ distance: round2(apart) + 0.05 })]), 'another distance').toHaveLength(0);
    expect(placeContacts(receptor, ligand, [pair({ distance: apart + AGREES / 2 })]), 'a distance within the rounding').toHaveLength(1);
    expect(placeContacts(receptor, ligand, [pair({ ligandElement: 'N' })]), 'another element').toHaveLength(0);
    expect(placeContacts(receptor, ligand, [pair({ residue: 'B:ZN100' })]), 'a residue the file does not have').toHaveLength(0);
    expect(placeContacts(receptor, ligand, [pair({ atom: 'CA' })]), 'an atom the residue does not have').toHaveLength(0);
  });

  it('takes, of two atoms equally far, the one the server counts as its own', () => {
    const at = atomAt(receptor, zinc);
    const text = [pdbAtom(1, 'O1', 'LIG', 'L', 1, vadd(at, [2, 0, 0]), 'O', 'HETATM'), pdbAtom(2, 'O2', 'LIG', 'L', 1, vsub(at, [2, 0, 0]), 'O', 'HETATM')].join('\n');
    const twins = parseStructure(text);
    for (const index of [0, 1]) expect(placeContacts(receptor, twins, [pair({ distance: 2, ligandIndex: index })])[0]!.ligandAtom).toBe(index);
  });

  it('takes the server\'s own atom when the file has it so, though another atom of the element is a hair nearer to the number', () => {
    const at = atomAt(receptor, zinc);
    // The server's atom (the second) is 2.004 away and the other 2.000: both are within the tolerance of the server's 2.00, and
    // the nearer to the number is not the one the server meant.
    const text = [pdbAtom(1, 'O1', 'LIG', 'L', 1, vadd(at, [2, 0, 0]), 'O', 'HETATM'), pdbAtom(2, 'O2', 'LIG', 'L', 1, vsub(at, [2.004, 0, 0]), 'O', 'HETATM')].join('\n');
    expect(placeContacts(receptor, parseStructure(text), [pair({ distance: 2, ligandIndex: 1 })])[0]!.ligandAtom).toBe(1);
    expect(placeContacts(receptor, parseStructure(text), [pair({ distance: 2, ligandIndex: 0 })])[0]!.ligandAtom).toBe(0);
  });

  it('never takes an atom of a protein for the pose\'s: a file of the complex holds both', () => {
    const at = atomAt(receptor, zinc);
    const text = [pdbAtom(1, 'OG', 'SER', 'B', 5, vadd(at, [2, 0, 0]), 'O'), pdbAtom(2, 'O1', 'LIG', 'L', 1, vsub(at, [2.001, 0, 0]), 'O', 'HETATM')].join('\n');
    // The server's count (0) lands on the serine's oxygen in this file, which holds a protein too: it is not the pose's atom.
    expect(placeContacts(receptor, parseStructure(text), [pair({ distance: 2, ligandIndex: 0 })]).map((p) => p.ligandAtom)).toEqual([1]);
  });

  it('is exact to the hundredth the server prints: a distance the files give 0.0095 off is not that distance', () => {
    expect(placeContacts(receptor, ligand, [pair({ distance: apart + 0.0095 })])).toHaveLength(0);
    expect(placeContacts(receptor, ligand, [pair({ distance: apart + 0.005 })])).toHaveLength(1);
  });

  it('finds a residue of a file that gave no chain by the name the page gives it, which has none', () => {
    const blank = parseStructure(demoReceptorPdb().split('\n').map((line) => (/^(ATOM|HETATM)/.test(line) ? `${line.slice(0, 21)} ${line.slice(22)}` : line)).join('\n'));
    const residue = blank.residues[blank.residueOf[zinc]!]!;
    expect(residue.blankChain).toBe(true);
    expect(keyOfResidue(residue)).toBe('ZN100');
    expect(placeContacts(blank, ligand, [pair({ residue: 'ZN100' })])).toHaveLength(1);
    expect(placeContacts(blank, ligand, [pair({ residue: 'A:ZN100' })]), 'the chain the reader lent it is not the file\'s').toHaveLength(0);
    expect(keyOfResidue(receptor.residues[receptor.residueOf[zinc]!]!)).toBe('A:ZN100');
  });

  it('keys a residue as the page does', () => {
    expect(residueKey('A', 'LEU', 399)).toBe('A:LEU399');
    expect(residueKey('B', 'SER', 52, 'A')).toBe('B:SER52A');
    expect(residueKey('', 'ZN', 100)).toBe('ZN100');
  });
});

describe('which pairs are drawn', () => {
  const near = (residue: string, distance: number): ViewerContact => ({ residue, atom: 'ZN', ligandElement: 'O', ligandIndex: 0, distance });
  const placed = [near('A:ZN100', 3.1), near('A:ZN100', 2.4), near('B:SER14', 3.3), near('B:LEU17', 3.5)].map((contact) => ({ contact, receptorAtom: 0, ligandAtom: 0, a: [0, 0, 0] as Vec3, b: [0, 0, contact.distance] as Vec3, measured: contact.distance }));

  it('is the nearest pair of every residue', () => {
    const drawn = pairsToDraw(placed, null);
    expect(drawn.map((p) => [p.contact.residue, p.contact.distance])).toEqual([['A:ZN100', 2.4], ['B:SER14', 3.3], ['B:LEU17', 3.5]]);
  });

  it('is every pair of the residue in front, and still the nearest of the others', () => {
    expect(pairsToDraw(placed, 'A:ZN100').map((p) => p.contact.distance).sort()).toEqual([2.4, 3.1, 3.3, 3.5]);
    expect(pairsToDraw(placed, 'nobody')).toHaveLength(3);
  });

  it('names the nearest pair of a residue, or nothing', () => {
    expect(nearestOf(placed, 'A:ZN100')!.contact.distance).toBe(2.4);
    expect(nearestOf(placed, 'C:ALA1')).toBeNull();
  });
});

describe('the dashes of a line', () => {
  const [placed] = placeContacts(receptor, ligand, [pair()]);

  it('lie on the line between the two atoms, in order, and begin and end at their surfaces', () => {
    const cylinders = dashes(placed!, ligand, receptor, 0.04, 2, 1);
    expect(cylinders.length % 12).toBe(0);
    expect(cylinders.length / 12).toBeGreaterThanOrEqual(3);
    const along = vnormalize(vsub(placed!.b, placed!.a));
    let last = 0;
    for (let i = 0; i < cylinders.length; i += 12) {
      const p: Vec3 = [cylinders[i]!, cylinders[i + 1]!, cylinders[i + 2]!];
      const q: Vec3 = [cylinders[i + 3]!, cylinders[i + 4]!, cylinders[i + 5]!];
      for (const x of [p, q]) {
        const rel = vsub(x, placed!.a);
        expect(vlength(vsub(rel, vscale(along, vdot(rel, along)))), 'off the line').toBeLessThan(1e-4);
      }
      const from = vdot(vsub(p, placed!.a), along);
      const to = vdot(vsub(q, placed!.a), along);
      expect(from).toBeGreaterThan(last);
      expect(to).toBeGreaterThan(from);
      expect(to - from).toBeLessThan(0.28);
      last = to;
      expect([cylinders[i + 6], cylinders[i + 7], cylinders[i + 8], cylinders[i + 9]]).toEqual([0.04, 2, 2, 1]);
    }
    expect(Math.abs(vdot(vsub(vadd(placed!.a, vscale(along, 0)), placed!.a), along))).toBe(0);
    expect(placed!.measured - last, 'the last dash ends before the pose atom').toBeGreaterThan(0.25 * 1.52);
  });

  it('are none where the atoms are too close for a line to show between them', () => {
    const close = { ...placed!, b: vadd(placed!.a, [0.5, 0, 0]) as Vec3 };
    expect(dashes(close, ligand, receptor, 0.04, 2, 1)).toEqual([]);
  });
});

describe('the camera that shows a contact', () => {
  const viewport = { width: 800, height: 600 };
  const limits = { minDistance: MIN_DISTANCE, maxDistance: 400 };
  const none = { centers: new Float32Array(0), radii: new Float32Array(0), count: 0 };
  const from: CameraState = { target: [3, -2, 5], yaw: 0.55, pitch: 0.32, distance: 80 };
  const a: Vec3 = [10, 4, 8];
  const b: Vec3 = [11.5, 1.6, 9.9];
  const u = vnormalize(vsub(b, a));
  const middle = vscale(vadd(a, b), 0.5);

  it('puts the contact across the view and in the middle of it', () => {
    const view = contactView(from, a, b, viewport, none, limits);
    expect(Math.abs(vdot(basisOf(view).forward, u))).toBeLessThan(1e-9);
    expect(vdistance(view.target, middle)).toBeLessThan(1e-9);
    expect(view.distance).toBeCloseTo(fitDistance(contactRadius(vdistance(a, b)), viewport), 9);
  });

  it('does not turn a camera that already has it across, nor change a distance that suits it', () => {
    const across = { ...from, target: middle, distance: 14 };
    const { right } = basisOf(across);
    const x = vadd(middle, vscale(right, -1.5));
    const y = vadd(middle, vscale(right, 1.5));
    const view = contactView(across, x, y, viewport, none, limits);
    expect(view.yaw).toBeCloseTo(across.yaw, 9);
    expect(view.pitch).toBeCloseTo(across.pitch, 9);
    expect(view.distance, 'between what the contact needs and what would fit it').toBe(14);
    const close = contactView({ ...across, distance: 6 }, x, y, viewport, none, limits);
    expect(close.distance, 'no nearer than the contact needs').toBeCloseTo(fitDistance(0.6 * 3 + 1.5, viewport), 9);
  });

  it('turns about the line, to a side where nothing stands in front of it, when that costs little turning', () => {
    const plain = contactView(from, a, b, viewport, none, limits);
    // One atom on the line of sight, a little in front of the contact.
    const eye = eyeOf(plain);
    const way = vnormalize(vsub(middle, eye));
    const wall: Vec3 = vsub(middle, vscale(way, 5));
    const atoms = { centers: Float32Array.from(wall), radii: Float32Array.from([0.5]), count: 1 };
    expect(blockers(eye, middle, atoms)).toBe(1);
    const view = contactView(from, a, b, viewport, atoms, limits);
    expect(blockers(eyeOf(view), view.target, atoms)).toBe(0);
    expect(Math.abs(vdot(basisOf(view).forward, u)), 'the contact is across the view still').toBeLessThan(1e-9);
    const turned = Math.acos(Math.min(1, vdot(basisOf(view).forward, basisOf(plain).forward)));
    expect(turned).toBeGreaterThan(0.2);
    expect(turned, 'the nearest side that is free').toBeLessThanOrEqual((20 * Math.PI) / 180 + 1e-9);
  });

  it('is never nearer than the pointing allows nor farther than the scene lets', () => {
    expect(contactView({ ...from, distance: 1000 }, a, b, viewport, none, limits).distance).toBeLessThanOrEqual(limits.maxDistance);
    expect(contactView({ ...from, distance: 0.1 }, a, b, viewport, none, { minDistance: 6, maxDistance: 400 }).distance).toBeGreaterThanOrEqual(6);
  });

  it('turns from a camera that looks straight along the contact, which has no across to keep', () => {
    const along = { target: middle, yaw: 0, pitch: 0, distance: 30 };
    const straight = vadd(middle, [0, 0, 0]);
    const x = vadd(straight, [0, 0, -1.5]);
    const y = vadd(straight, [0, 0, 1.5]);
    const view = contactView(along, x, y, viewport, none, limits);
    expect(Math.abs(vdot(basisOf(view).forward, [0, 0, 1]))).toBeLessThan(1e-9);
    expect(vlength(vcross(basisOf(view).forward, [0, 0, 1]))).toBeCloseTo(1, 9);
  });
});
