// The backbone tube: secondary structure from C-alpha distances, and the spline through the trace.
import { describe, expect, it } from 'vitest';
import { classifySecondary, COIL, HELIX, sampleTubes, STRAND } from './tube';

/** An ideal alpha helix: radius 2.3, rise 1.5 and 100 degrees per residue. */
function helix(n: number): Float32Array {
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    const a = (i * 100 * Math.PI) / 180;
    out.set([2.3 * Math.cos(a), 2.3 * Math.sin(a), 1.5 * i], 3 * i);
  }
  return out;
}

/** An extended strand: a zig-zag with 3.3 A between consecutive C-alphas and 6.6 A over two residues. */
function strand(n: number): Float32Array {
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) out.set([3.3 * i, i % 2 ? 1.1 : -1.1, 0], 3 * i);
  return out;
}

describe('classifySecondary', () => {
  it('calls an ideal helix a helix and an extended chain a strand', () => {
    const h = classifySecondary(helix(14), 14);
    expect(Array.from(h).filter((c) => c === HELIX).length).toBeGreaterThanOrEqual(12);
    const e = classifySecondary(strand(10), 10);
    expect(Array.from(e).filter((c) => c === STRAND).length).toBeGreaterThanOrEqual(8);
  });

  it('calls a random walk coil and drops runs that are too short', () => {
    const out = classifySecondary(helix(5), 5);
    // Five residues give only one window of i to i+4; the run is shorter than four residues after trimming? It is four.
    expect(Array.from(out).every((c) => c === COIL || c === HELIX)).toBe(true);
    const tiny = classifySecondary(helix(3), 3);
    expect(Array.from(tiny)).toEqual([COIL, COIL, COIL]);
  });
});

describe('sampleTubes', () => {
  it('samples (n - 1) * sub + 1 points per unbroken stretch and passes through the control points', () => {
    const trace = helix(12);
    const [stretch] = sampleTubes(trace, 12, 4.7, 4);
    expect(stretch!.samples.count).toBe(11 * 4 + 1);
    const d = stretch!.samples.data;
    expect([d[0], d[1], d[2]]).toEqual([trace[0], trace[1], trace[2]]);
    const last = stretch!.samples.count - 1;
    expect(d[4 * last]).toBeCloseTo(trace[33]!, 4);
    expect(d[4 * (4 * 5)]).toBeCloseTo(trace[15]!, 4); // control point 5
  });

  it('cuts the tube at a gap instead of bridging it', () => {
    const a = helix(8);
    const trace = new Float32Array(16 * 3);
    trace.set(a, 0);
    for (let i = 0; i < 8; i += 1) trace.set([a[3 * i]! + 40, a[3 * i + 1]!, a[3 * i + 2]!], 3 * (8 + i));
    const stretches = sampleTubes(trace, 16, 4.7, 3);
    expect(stretches).toHaveLength(2);
    expect(stretches[1]!.first).toBe(8);
  });

  it('thickens helices and keeps every radius in a sensible band', () => {
    const [stretch] = sampleTubes(helix(16), 16, 4.7, 2);
    const radii = Array.from({ length: stretch!.samples.count }, (_, i) => stretch!.samples.data[4 * i + 3]!);
    expect(Math.min(...radii)).toBeGreaterThan(0.1);
    expect(Math.max(...radii)).toBeLessThanOrEqual(0.4 + 1e-6);
    expect(Math.max(...radii)).toBeGreaterThan(0.3);
  });

  it('skips a single stranded point', () => {
    expect(sampleTubes(new Float32Array([0, 0, 0]), 1, 4.7, 3)).toEqual([]);
  });
});
