// The backbone ribbon: a smooth band through every C-alpha of an unbroken stretch, square and steady, and never across a gap.
import { describe, expect, it } from 'vitest';
import { helixRecords } from './fixtures';
import { vdistance, vdot, vlength } from './math';
import { RIBBON_FLOATS, sweepRibbon, traceline } from './ribbon';
import { buildReceptor } from './scene';
import { COIL, HELIX, STRAND } from './secondary';
import { parseStructure } from './structure';
import type { Vec3 } from './types';

interface Frame {
  at: Vec3;
  /** Half the width of the band, and half its thickness. */
  width: number;
  thickness: number;
  /** The direction of the width, and that of the chain. */
  side: Vec3;
  along: Vec3;
  slot: number;
  /** How fast the half width grows along the chain, and how fast the frame turns about it. */
  widening: number;
  twist: number;
}

const frameAt = (d: ArrayLike<number>, o: number): Frame => ({
  at: [d[o]!, d[o + 1]!, d[o + 2]!],
  width: d[o + 3]!,
  side: [d[o + 4]!, d[o + 5]!, d[o + 6]!],
  thickness: d[o + 7]!,
  along: [d[o + 8]!, d[o + 9]!, d[o + 10]!],
  slot: d[o + 11]!,
  widening: d[o + 12]!,
  twist: d[o + 14]!,
});
const stepsOf = (d: ArrayLike<number>): [Frame, Frame][] =>
  Array.from({ length: d.length / RIBBON_FLOATS }, (_, i) => [frameAt(d, i * RIBBON_FLOATS), frameAt(d, (i + 0.5) * RIBBON_FLOATS)]);

function sweep(trace: Vec3[], classes: ArrayLike<number>): [Frame, Frame][] {
  const out: number[] = [];
  sweepRibbon(out, trace, classes, (i) => i, 12, 0);
  return stepsOf(out);
}

const all = (n: number, kind: number): number[] => new Array<number>(n).fill(kind);
/** The ideal alpha helix at height `z`: radius 2.3, rise 1.5 and 100 degrees per residue. */
const onHelix = (z: number): Vec3 => [2.3 * Math.cos((z / 1.5) * (100 / 180) * Math.PI), 2.3 * Math.sin((z / 1.5) * (100 / 180) * Math.PI), z];
const helix = (n: number): Vec3[] => Array.from({ length: n }, (_, i) => onHelix(1.5 * i));
/** A pleated strand: 6.6 angstroms over two residues. Its binormal points the other way at every residue. */
const strand = (n: number): Vec3[] => Array.from({ length: n }, (_, i) => [3.3 * i, i % 2 ? 1.8 : 0, 0]);

/** A helix (residues 0 to 10), a turn, a strand (13 to 18) and a last residue of coil. */
const CHAIN: Vec3[] = [...helix(12), ...strand(8).map(([x, y, z]): Vec3 => [x + 4.8, y + 2.3, z + 18.8])];
const CLASSES = [...all(11, HELIX), COIL, COIL, ...all(6, STRAND), COIL];

describe('sweepRibbon', () => {
  const steps = sweep(CHAIN, CLASSES);
  const frames = steps.flat();
  /** The first frame that sits on residue `i`. */
  const onResidue = (i: number): number => frames.findIndex((f) => vdistance(f.at, CHAIN[i]!) < 1e-9);
  /** The steps of the barbs of the arrowhead: from the C-alpha it begins at to where the band is widest. */
  const widest = Math.max(...frames.map((f) => f.width));
  const barbs = { from: steps.findIndex(([f]) => vdistance(f.at, CHAIN[16]!) < 1e-9), to: steps.findIndex(([, g]) => g.width === widest) + 1 };

  it('passes through every C-alpha of the chain', () => {
    CHAIN.forEach((_, i) => expect(onResidue(i), `residue ${i}`).toBeGreaterThanOrEqual(0));
  });

  it('is one unbroken band: every step begins in the frame where the one before it ended', () => {
    for (let k = 1; k < steps.length; k += 1) {
      const [before, after] = [steps[k - 1]![1], steps[k]![0]];
      expect(vdistance(before.at, after.at), `step ${k}`).toBeLessThan(1e-9);
      expect(vdistance(before.side, after.side), `step ${k}`).toBeLessThan(1e-9);
      expect(after.width, `step ${k}`).toBeCloseTo(before.width, 9);
      expect(after.thickness, `step ${k}`).toBeCloseTo(before.thickness, 9);
    }
  });

  it('keeps its frames square and turns them little by little, never over', () => {
    steps.forEach(([f, g], k) => {
      for (const { side, along } of [f, g]) {
        expect(vlength(side)).toBeCloseTo(1, 9);
        expect(vlength(along)).toBeCloseTo(1, 9);
        expect(vdot(side, along)).toBeCloseTo(0, 9);
      }
      expect(vdot(f.side, g.side), `step ${k}`).toBeGreaterThan(0.95);
      expect(vdot(f.along, g.along), `step ${k}`).toBeGreaterThan(0.9);
    });
  });

  it('draws an ideal alpha helix as a round, even band that stands along its axis', () => {
    const whole = sweep(helix(20), all(20, HELIX)).flat();
    // The width is a line: which way along the axis it points is of no matter.
    for (const f of whole) expect(Math.abs(f.side[2])).toBeGreaterThan(0.9);
    // Without the first and the last interval, where nothing says how the chain goes on.
    const inner = whole.filter((f) => f.at[2] > 1.49 && f.at[2] < 27.01);
    expect(inner.length).toBeGreaterThan(400);
    for (const f of inner) {
      // Half a hundredth of the radius. A curve whose slopes are plain chords is 0.39 off half way between two residues.
      expect(Math.abs(Math.hypot(f.at[0], f.at[1]) - 2.3)).toBeLessThan(0.0115);
      expect(vdistance(f.at, onHelix(f.at[2]))).toBeLessThan(0.03);
      expect(f.width).toBeCloseTo(inner[0]!.width, 9);
      expect(f.thickness).toBeCloseTo(inner[0]!.thickness, 9);
    }
    expect(inner[0]!.width).toBeGreaterThan(3 * inner[0]!.thickness);
  });

  it('draws a coil as a round tube of one thickness', () => {
    const inner = sweep(CHAIN, all(CHAIN.length, COIL)).flat().filter((f) => vdistance(f.at, CHAIN[0]!) > 0.3 && vdistance(f.at, CHAIN[19]!) > 0.3);
    for (const f of inner) {
      expect(f.width).toBeCloseTo(f.thickness, 9);
      expect(f.width).toBeCloseTo(inner[0]!.width, 9);
    }
  });

  it('ends a strand in an arrowhead that opens at once and closes on the C-alpha it points at', () => {
    const [from, open, to] = [onResidue(16), frames.findIndex((f) => f.width === widest), onResidue(18)];
    expect(widest).toBeGreaterThan(1.4 * frames[from]!.width);
    expect(vdistance(frames[open]!.at, CHAIN[16]!)).toBeLessThan(0.4);
    for (let k = from + 1; k <= open; k += 1) expect(frames[k]!.width).toBeGreaterThanOrEqual(frames[k - 1]!.width);
    for (let k = open + 1; k <= to; k += 1) expect(frames[k]!.width).toBeLessThanOrEqual(frames[k - 1]!.width);
    expect(frames[to]!.width, 'as narrow as the coil it runs into').toBeCloseTo(frames[onResidue(12)]!.width, 9);
  });

  it('opens the barbs of an arrowhead in one round sweep, without a corner at either end', () => {
    const slopes = [steps[barbs.from]![0], ...steps.slice(barbs.from, barbs.to).map(([, g]) => g)].map((f) => f.widening);
    expect(Math.max(slopes[0]!, slopes.at(-1)!)).toBeLessThan(0.15);
    expect(slopes[slopes.length >> 1]).toBeGreaterThan(2);
  });

  it('carries the slope of its own width, so the light on it is that of the surface and not of the steps', () => {
    steps.forEach(([f, g], k) => {
      // Not the rounded ends, which are steeper than a slope may be, and not the barbs, which curve within a step.
      if (k < 8 || k >= steps.length - 8 || (k >= barbs.from && k < barbs.to)) return;
      expect(Math.abs((g.width - f.width) / vdistance(f.at, g.at) - (f.widening + g.widening) / 2), `step ${k}`).toBeLessThan(0.0075);
    });
    // Two steps of a barb gain the width that their slopes add up to by Simpson's rule, which is exact for its curve.
    expect((barbs.to - barbs.from) % 2).toBe(0);
    for (let k = barbs.from; k < barbs.to; k += 2) {
      const [f, m, g] = [steps[k]![0], steps[k]![1], steps[k + 1]![1]];
      const gained = (g.width - f.width) / (vdistance(f.at, m.at) + vdistance(m.at, g.at));
      expect(Math.abs(gained - (f.widening + 4 * m.widening + g.widening) / 6), `barb ${k}`).toBeLessThan(0.03);
    }
  });

  it('keeps a band along the axis of its helix up to the last turn, whatever the chain does after it', () => {
    // The axis at a residue comes from the turns on either side of it: the turn at the last residue of a helix is made with the
    // chain that leaves it, and says nothing of the axis. A chain that leaves sideways must not skew the turn before it.
    const leaving: Vec3[] = [...helix(12), [4.3, 2.3, 19.3], [5.1, 2.6, 23], [5.9, -0.2, 25.4], [9.6, -0.8, 24.6], [9.6, 0.9, 21.1]];
    const frames = sweep(leaving, [...all(12, HELIX), ...all(5, COIL)]).flat();
    const inside = frames.filter((f) => f.at[2] > 3 && f.at[2] < 15.5);
    expect(inside.length).toBeGreaterThan(100);
    for (const f of inside) expect(Math.abs(f.side[2]), `at height ${f.at[2]}`).toBeGreaterThan(0.9);
  });

  it('does not spin where the chain leaves its helix along the axis', () => {
    // The band lies along the axis, and the chain runs along it: between two residues the width would have no direction to take.
    // The band takes the direction of the one before it, turned as the chain turns, and narrows into the coil without a twist.
    const leaving: Vec3[] = [...helix(12), [2.89, -0.86, 19.85], [1.39, -0.05, 23.24], [2.41, -2.36, 26.09]];
    const steps12 = sweep(leaving, [...all(12, HELIX), ...all(3, COIL)]);
    let before: Frame | null = null;
    for (const [f, g] of steps12) {
      for (const h of [f, g]) {
        // How far the edge of the band strays round the chain for each angstrom along it: 5.1 where the band spun, about 0.4 at most now.
        expect(Math.abs(h.twist) * (h.width - h.thickness), `at height ${h.at[2]}`).toBeLessThan(0.6);
        if (before) expect(Math.abs(vdot(before.side, h.side)), `at height ${h.at[2]}`).toBeGreaterThan(Math.cos((25 * Math.PI) / 180));
        before = h;
      }
    }
  });

  it('turns from the direction of one band to that of the next on the coil between them, not where a band is wide', () => {
    // Two strands at right angles to each other, and four residues of straight coil from the one to the other.
    const between = [1, 2, 3, 4].map((k): Vec3 => [16.5 + 3.8 * k, 1.8, 0]);
    const second = strand(6).map(([x, y]): Vec3 => [35.5 + x, 1.8, y]);
    const turning = sweep([...strand(6), ...between, ...second], [...all(6, STRAND), ...all(4, COIL), ...all(6, STRAND)]).flat();
    expect(Math.abs(turning[0]!.side[2])).toBeCloseTo(1, 6);
    expect(Math.abs(turning.at(-1)!.side[1])).toBeCloseTo(1, 6);
    // How far the edge of the band strays round the chain for each angstrom along it: 0.18 if the turn were left to the opening of the second strand.
    for (const f of turning) expect(Math.abs(f.twist) * (f.width - f.thickness)).toBeLessThan(0.05);
  });

  it('gives a coil at the start of a chain the direction of its first band', () => {
    const lead: Vec3[] = [[-11.4, 0, 0], [-7.6, 0, 0], [-3.8, 0, 0]];
    for (const f of sweep([...lead, ...strand(6)], [...all(3, COIL), ...all(6, STRAND)]).flat()) expect(Math.abs(f.side[2])).toBeGreaterThan(0.999);
  });

  it('closes both ends on the first and the last C-alpha, so nobody looks into the band', () => {
    const [first, last] = [frames[0]!, frames[frames.length - 1]!];
    expect(vdistance(first.at, CHAIN[0]!)).toBeLessThan(1e-9);
    expect(vdistance(last.at, CHAIN[19]!)).toBeLessThan(1e-9);
    for (const f of [first, last]) expect(Math.max(f.width, f.thickness)).toBeLessThan(0.03);
  });

  it('changes colour half way between two residues', () => {
    const straight = Array.from({ length: 5 }, (_, i): Vec3 => [4 * i, 0, 0]);
    // A step is drawn in the slot of its first frame, and here a slot is the number of its residue.
    for (const [{ at, slot }] of sweep(straight, all(5, COIL))) expect(slot, `at ${at[0]}`).toBe(Math.floor(at[0] / 4 + 0.5 + 1e-9));
  });

  it('draws nothing for a residue on its own', () => {
    expect(sweep([[1, 2, 3]], [COIL])).toEqual([]);
    expect(sweep([], [])).toEqual([]);
  });

  it('never changes the coordinates it is given', () => {
    const trace = CHAIN.map((p): Vec3 => [...p]);
    const classes = [...CLASSES];
    sweep(trace, classes);
    traceline(trace, 12, classes);
    expect(trace).toEqual(CHAIN);
    expect(classes).toEqual(CLASSES);
  });
});

describe('sweepRibbon with input it was not made for', () => {
  const finite = (steps: [Frame, Frame][]): boolean => steps.flat().every((f) => [...f.at, ...f.side, ...f.along, f.width, f.thickness, f.widening, f.twist].every(Number.isFinite));

  it('draws a residue the classes do not reach as a coil, which is round and slender: a class nobody gave is no band', () => {
    const whole = sweep(helix(10), all(10, COIL));
    const short = sweep(helix(10), all(4, COIL));
    expect(short).toHaveLength(whole.length);
    for (const [i, [f]] of short.entries()) expect(f.width, `step ${i}`).toBeCloseTo(whole[i]![0].width, 9);
  });

  it('leaves out a C-alpha written twice: a stretch with no direction has no frame to give', () => {
    const doubled: Vec3[] = [...helix(6).flatMap((p): Vec3[] => [p, [...p] as Vec3])];
    const steps = sweep(doubled, all(doubled.length, COIL));
    expect(steps.length).toBeGreaterThan(0);
    expect(finite(steps)).toBe(true);
    expect(sweep(helix(6), all(6, COIL))).toHaveLength(steps.length);
  });

  it('names the colour of a residue by the residue it is, though one before it was left out', () => {
    const doubled: Vec3[] = [helix(3)[0]!, [...helix(3)[0]!] as Vec3, helix(3)[1]!, helix(3)[2]!];
    const out: number[] = [];
    sweepRibbon(out, doubled, all(4, COIL), (i) => 100 + i, 4, 0);
    const slots = new Set(stepsOf(out).map(([f]) => f.slot));
    expect(slots.has(100)).toBe(true);
    expect(slots.has(101), 'the written-twice residue has no colour of its own').toBe(false);
    expect(slots.has(102)).toBe(true);
    expect(slots.has(103)).toBe(true);
  });
});

describe('the ribbon of a receptor', () => {
  const lines = (chain: string, from: number, to: number): string[] =>
    helixRecords(chain, 1, 1, 20, [0, 0, 0]).lines.filter((line) => Number(line.slice(22, 26)) >= from && Number(line.slice(22, 26)) <= to);
  /** The places where the ribbon stops and starts again: the last point before each and the first one after it. */
  const breaksOf = (file: string[]): [Vec3, Vec3][] => {
    const steps = stepsOf(buildReceptor(parseStructure([...file, 'END'].join('\n'))).part.ribbon);
    for (const [f, g] of steps) expect(vdistance(f.at, g.at), 'no step is long enough to bridge a gap').toBeLessThan(0.6);
    return steps.slice(1).flatMap(([f], k): [Vec3, Vec3][] => (vdistance(steps[k]![1].at, f.at) > 1e-3 ? [[steps[k]![1].at, f.at]] : []));
  };
  const near = (p: Vec3, residue: number): boolean => vdistance(p, helix(20)[residue - 1]!) < 2e-3; // a PDB file has three decimals

  it('does not join residues across a chain break', () => {
    expect(breaksOf(lines('A', 1, 20))).toEqual([]);
    const breaks = breaksOf([...lines('A', 1, 10), ...lines('A', 12, 20)]);
    expect(breaks).toHaveLength(1);
    expect(near(breaks[0]![0], 10)).toBe(true);
    expect(near(breaks[0]![1], 12)).toBe(true);
  });

  it('does not join the end of a chain to the start of the next, however near they are', () => {
    const breaks = breaksOf([...lines('A', 1, 10), ...lines('B', 11, 20)]);
    expect(breaks).toHaveLength(1);
    expect(near(breaks[0]![0], 10)).toBe(true);
    expect(near(breaks[0]![1], 11)).toBe(true);
  });

  it('leaves the coordinates of the file as they are', () => {
    const s = parseStructure([...lines('A', 1, 20), 'END'].join('\n'));
    const copy = s.xyz.slice();
    buildReceptor(s);
    expect(s.xyz).toEqual(copy);
  });
});

describe('traceline', () => {
  it('runs through every C-alpha along the curve of the ribbon', () => {
    const line = traceline(CHAIN, 12, CLASSES);
    expect(line).toHaveLength(19 * 12 + 1);
    CHAIN.forEach((p, i) => expect(vdistance(line[12 * i]!, p), `residue ${i}`).toBeLessThan(1e-9));
    const ribbon = sweep(CHAIN, CLASSES).flat();
    // Between the rounded start and the arrowhead the two take the same steps.
    for (const p of line.slice(12, 16 * 12)) expect(Math.min(...ribbon.map((f) => vdistance(f.at, p)))).toBeLessThan(1e-9);
  });

  it('gives a residue on its own back as it is', () => {
    expect(traceline([[1, 2, 3]], 12)).toEqual([[1, 2, 3]]);
  });
});
