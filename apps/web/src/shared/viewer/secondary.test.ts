// Which residues the ribbon shows as helix and as strand: by the hydrogen bonds of a whole backbone, by distances where a file has only C-alphas.
import { describe, expect, it } from 'vitest';
import { vadd, vcross, vdot, vnormalize, vscale, vsub } from './math';
import { assignSecondary, COIL, HELIX, STRAND, type Backbone } from './secondary';
import type { Vec3 } from './types';

const RAD = Math.PI / 180;

/** The atom after `a`, `b` and `c`: `length` from `c`, at `angle` to the bond before it and turned by `torsion` about it. */
function next(a: Vec3, b: Vec3, c: Vec3, length: number, angle: number, torsion: number): Vec3 {
  const along = vnormalize(vsub(c, b));
  const normal = vnormalize(vcross(vsub(b, a), along));
  const across = vscale(vcross(normal, along), Math.sin(angle * RAD) * Math.cos(torsion * RAD));
  const up = vscale(normal, Math.sin(angle * RAD) * Math.sin(torsion * RAD));
  return vadd(c, vscale(vadd(vscale(along, -Math.cos(angle * RAD)), vadd(across, up)), length));
}

/** A backbone with ideal bond lengths and angles, from its phi and psi. */
function peptide(angles: [number, number][]): Backbone[] {
  let n: Vec3 = [0, 0, 0];
  let ca: Vec3 = [1.458, 0, 0];
  let c = next([0, 1, 0], n, ca, 1.525, 111, 0);
  return angles.map(([, psi], i) => {
    const residue = { n, ca, c, o: next(n, ca, c, 1.231, 120.4, psi + 180), joined: i > 0 };
    const n2 = next(n, ca, c, 1.329, 116.6, psi);
    const ca2 = next(ca, c, n2, 1.458, 121.7, 180);
    [n, ca, c] = [n2, ca2, next(c, n2, ca2, 1.525, 111, angles[i + 1]?.[0] ?? -120)];
    return residue;
  });
}

const all = <T>(n: number, value: T): T[] => new Array<T>(n).fill(value);
const helix = peptide(all(14, [-57, -47]));
const strand = peptide(all(8, [-120, 125]));

/** The partner of `strand` in an antiparallel sheet: the strand itself, half a turn about an axis that lets the N-H of each face the C=O of the other. */
const partner = strand.map((r): Backbone => {
  const axis = vnormalize([0.1604, -0.424, -0.8913]);
  const middle: Vec3 = [13.335, 6.051, 1.489];
  const turned = (p: Vec3): Vec3 => {
    const v = vsub(p, middle);
    return vadd(middle, vsub(vscale(axis, 2 * vdot(axis, v)), v));
  };
  return { n: turned(r.n!), ca: turned(r.ca), c: turned(r.c!), o: turned(r.o!), joined: r.joined };
});

const random = (seed: number) => (): number => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};
/** The same chain with nothing but its C-alphas, as in a coarse-grained model. */
const alphas = (chain: Backbone[]): Backbone[] => chain.map(({ ca, joined }) => ({ ca, n: null, c: null, o: null, joined }));
/** The chain with a gap in the model before residue `at`. */
const broken = (chain: Backbone[], at: number): Backbone[] => chain.map((r, i) => (i === at ? { ...r, joined: false } : r));
const classesOf = (chain: Backbone[]): number[] => Array.from(assignSecondary(chain));

describe('assignSecondary on a whole backbone', () => {
  it('calls an ideal alpha helix a helix, but for its two loose ends', () => {
    expect(classesOf(helix)).toEqual([COIL, ...all(12, HELIX), COIL]);
  });

  it('calls two extended strands that face each other strand, but for their loose ends', () => {
    const classes = classesOf([...strand, ...partner]);
    for (const side of [classes.slice(0, 8), classes.slice(8)]) {
      expect(side.slice(2, 7)).toEqual(all(5, STRAND));
      expect(side).not.toContain(HELIX);
    }
  });

  it('does not mistake the neighbour of a chain in the list for its neighbour in the chain', () => {
    // The last residue of the first chain and the first of the second lie next to each other in the list, and in no chain. A strand
    // whose partner follows it must still reach its last residue, as it does when another chain stands between them.
    const lone = peptide(all(6, [-80, 150])).map((r): Backbone => ({ ...r, n: r.n && vadd(r.n, [200, 0, 0]), ca: vadd(r.ca, [200, 0, 0]), c: r.c && vadd(r.c, [200, 0, 0]), o: r.o && vadd(r.o, [200, 0, 0]) }));
    const sheet = [COIL, ...all(7, STRAND), COIL, ...all(7, STRAND)];
    expect(classesOf([...strand, ...partner])).toEqual(sheet);
    expect(classesOf([...strand, ...lone, ...partner])).toEqual([...sheet.slice(0, 8), ...all(6, COIL), ...sheet.slice(8)]);
  });

  it('calls the same strand on its own coil: it is no sheet without a partner', () => {
    expect(classesOf(strand)).toEqual(all(8, COIL));
  });

  it('calls a random coil neither', () => {
    for (const seed of [1, 2, 3]) {
      const draw = random(seed * 977);
      expect(classesOf(peptide(Array.from({ length: 40 }, () => [-160 + 110 * draw(), -60 + 230 * draw()]))), `seed ${seed}`).toEqual(all(40, COIL));
    }
  });

  it('calls a single turn neither: it is too short to read as a helix', () => {
    expect(classesOf(helix.slice(0, 5))).toEqual(all(5, COIL));
  });

  it('never runs a helix across a gap in the model', () => {
    // What is left before the gap is too short to draw as one: the residue after it has no known hydrogen to bond with.
    for (const at of [4, 5]) expect(classesOf(broken(helix, at)), `gap at ${at}`).toEqual([...all(at, COIL), ...all(13 - at, HELIX), COIL]);
  });

  it('reads on past residues that lack an atom', () => {
    for (const atom of ['n', 'c', 'o'] as const) {
      const classes = classesOf(helix.map((r, i) => (i % 5 === 2 ? { ...r, [atom]: null } : r)));
      expect(classes, `without some ${atom}`).toHaveLength(14);
      expect(classes.filter((c) => c === HELIX).length, `without some ${atom}`).toBeGreaterThanOrEqual(8);
    }
  });

  it('gives no classes to no residues', () => {
    expect(classesOf([])).toEqual([]);
  });
});

describe('assignSecondary on C-alphas alone', () => {
  it('calls an ideal alpha helix a helix', () => {
    expect(classesOf(alphas(helix)).slice(0, 13)).toEqual(all(13, HELIX));
  });

  it('calls an extended chain strand', () => {
    expect(classesOf(alphas(strand))).toEqual(all(8, STRAND));
  });

  it('calls a crumpled loop neither', () => {
    const draw = random(977);
    const loop: Vec3[] = [[0, 0, 0], [3.8, 0, 0], [4.6, 3.7, 0]];
    while (loop.length < 40) loop.push(next(loop.at(-3)!, loop.at(-2)!, loop.at(-1)!, 3.8, 85 + 15 * draw(), 110 + 140 * draw()));
    expect(classesOf(loop.map((ca, i) => ({ ca, n: null, c: null, o: null, joined: i > 0 })))).toEqual(all(40, COIL));
  });

  it('calls a chain too short to read as a shape neither', () => {
    expect(classesOf(alphas(helix.slice(0, 4)))).toEqual(all(4, COIL));
    expect(classesOf(alphas(strand.slice(0, 2)))).toEqual(all(2, COIL));
  });

  it('reads each side of a gap on its own', () => {
    const eight = alphas(helix.slice(0, 8));
    expect(classesOf(eight)).toContain(HELIX);
    expect(classesOf(broken(eight, 4))).toEqual(all(8, COIL));
  });

  it('is how a file is read in which most residues lack the other atoms', () => {
    const sparse = helix.map((r, i) => (i % 2 ? r : alphas([r])[0]!));
    expect(classesOf(sparse)).toEqual(classesOf(alphas(helix)));
  });
});
