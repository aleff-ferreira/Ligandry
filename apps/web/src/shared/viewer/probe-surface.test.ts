import { describe, expect, it } from 'vitest';
import { occludes } from './probe-layer';
import type { Ray } from './camera';
import { PROBE_RADIUS, probeSurface, type ProbeMesh } from './probe-surface';

function mesh(xyz: number[], z: number[]): ProbeMesh {
  const result = probeSurface({ xyz: Float32Array.from(xyz), z: Uint8Array.from(z) });
  if (!result) throw new Error('Surface missing');
  return result;
}

function checkClosed({ vertices: v, indices }: ProbeMesh) {
  const edges = new Map<number, number>();
  const n = v.length / 6;
  let invalid = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
    if (a >= n || b >= n || c >= n || a === b || b === c || c === a) invalid++;
    for (const [x, y] of [[a, b], [b, c], [c, a]] as const) {
      const id = x * n + y;
      if (edges.has(id)) invalid++;
      edges.set(id, y * n + x);
    }
  }
  expect(invalid).toBe(0);
  expect(Array.from(edges.values()).every((rev) => edges.has(rev))).toBe(true);
  expect(v.every(Number.isFinite)).toBe(true);
  // Euler characteristic for the simple closed components in the tests.
  return n - edges.size / 2 + indices.length / 3;
}

describe('solvent-excluded surface in receptor coordinates', () => {
  it('a single carbon recovers the van der Waals radius, with outward unit normals', () => {
    const m = mesh([0, 0, 0], [6]);
    const v = m.vertices;
    let maxError = 0, minFacing = 1, unitError = 0;
    for (let i = 0; i < v.length; i += 6) {
      const r = Math.hypot(v[i]!, v[i + 1]!, v[i + 2]!);
      const length = Math.hypot(v[i + 3]!, v[i + 4]!, v[i + 5]!);
      const dot = v[i]! * v[i + 3]! + v[i + 1]! * v[i + 4]! + v[i + 2]! * v[i + 5]!;
      maxError = Math.max(maxError, Math.abs(r - 1.7));
      minFacing = Math.min(minFacing, dot / r);
      unitError = Math.max(unitError, Math.abs(length - 1));
    }
    expect(maxError).toBeLessThan(0.001);
    expect(minFacing).toBeGreaterThan(0.999);
    expect(unitError).toBeLessThan(1e-6);
    expect(checkClosed(m)).toBe(2);
  });

  it('follows the inner envelope of a probe touching two carbons at once', () => {
    expect(PROBE_RADIUS).toBe(1.4);
    const m = mesh([-2, 0, 0, 2, 0, 0], [6, 6]);
    const v = m.vertices;
    const circle = Math.sqrt((1.7 + PROBE_RADIUS) ** 2 - 2 ** 2);
    const errors: number[] = [];
    for (let i = 0; i < v.length; i += 6) {
      const x = v[i]!;
      if (Math.abs(x) > 0.3) continue;
      const expected = circle - Math.sqrt(PROBE_RADIUS ** 2 - x * x);
      errors.push(Math.abs(Math.hypot(v[i + 1]!, v[i + 2]!) - expected));
    }
    expect(errors.length).toBeGreaterThan(12);
    expect(Math.max(...errors)).toBeLessThan(0.018);
    expect(checkClosed(m)).toBe(2);
  });

  it('keeps a narrow passage open even when the two expanded spheres overlap', () => {
    const m = mesh([-2.8, 0, 0, 2.8, 0, 0], [6, 6]);
    expect(checkClosed(m)).toBe(4);
    const v = m.vertices;
    for (let i = 0; i < v.length; i += 6) if (Math.abs(v[i]!) < 0.3) throw new Error('False bridge');
  });

  it('gives opposite cells the same saddle cut for a non-planar cluster', () => {
    const m = mesh([-2.7, 0, 1, 2.7, 0, 1, 0, -2.7, -1, 0, 2.7, -1, 0, 0, 2.9], [6, 6, 8, 16, 7]);
    checkClosed(m);
  });

  it('keeps the mean lighting normal outward at a sharp three-sphere junction', () => {
    // At 0.24 Å a detached six-vertex patch used to form inside this cusp.
    const m = mesh([0, 0, 0, 0.6, -0.33, 4.04, 4.64, -2.27, 1.74], [6, 6, 6]);
    expect(m.spacing).toBeLessThan(0.24);
    const { vertices: v, indices } = m;
    let min = 1;
    for (let i = 0; i < indices.length; i += 3) {
      const a = 6 * indices[i]!, b = 6 * indices[i + 1]!, c = 6 * indices[i + 2]!;
      const x = v[b]! - v[a]!, y = v[b + 1]! - v[a + 1]!, z = v[b + 2]! - v[a + 2]!;
      const u = v[c]! - v[a]!, w = v[c + 1]! - v[a + 1]!, t = v[c + 2]! - v[a + 2]!;
      const nx = y * t - z * w, ny = z * u - x * t, nz = x * w - y * u;
      const normal = (j: number) => v[a + j]! + v[b + j]! + v[c + j]!;
      const dot = nx * normal(3) + ny * normal(4) + nz * normal(5);
      min = Math.min(min, dot / (3 * Math.hypot(nx, ny, nz)));
    }
    expect(min).toBeGreaterThan(0);
    expect(checkClosed(m)).toBe(2);
  });

  it('translates with the atoms, ignores hydrogen and neither mutates nor detaches its input', () => {
    const xyz = new Float32Array([4, 6, 7, 5, 6, 8, 1000, 1000, 1000]);
    const z = new Uint8Array([6, 8, 1]);
    const progress: number[] = [];
    const m = probeSurface({ xyz, z }, (fraction) => progress.push(fraction))!;
    const base = mesh([0, 0, 0, 1, 0, 1], [6, 8]);
    expect([...xyz]).toEqual([4, 6, 7, 5, 6, 8, 1000, 1000, 1000]);
    expect([...z]).toEqual([6, 8, 1]);
    expect(m.indices).toEqual(base.indices);
    expect(m.vertices.length).toEqual(base.vertices.length);
    const delta = [4, 6, 7, 0, 0, 0];
    expect(m.vertices.every((p, i) => Math.abs(p - base.vertices[i]! - delta[i % 6]!) < 0.00001)).toBe(true);
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((p, i) => (progress[i - 1] ?? 0) <= p && p <= 1)).toBe(true);
  });

  it('does not let pointer rays pick through a visible wall and respects the moving cut', () => {
    const m = mesh([0, 0, 0], [6]);
    const ray: Ray = { origin: [0.04, 0.03, 8], dir: [0, 0, -1] };
    expect(occludes(m, ray, 0, 6)).toBe(false);
    expect(occludes(m, ray, 0, 7)).toBe(true);
    expect(occludes(m, ray, 7, 8)).toBe(false);
    expect(occludes(m, ray, 7, 11)).toBe(true);
    expect(occludes(m, { ...ray, origin: [2, 0, 8] }, 0, 14)).toBe(false);
    expect(occludes(m, { origin: [0.05, -4, 0], dir: [0, 1, 0] }, 0, 6)).toBe(true);
  });

  it('fails closed on empty, invalid, oversized or pathological input', () => {
    for (const xyz of [[], [0, 0], [Infinity, 0, 0], [NaN, 0, 0], [2 ** 40, 2 ** 40, 2 ** 40]]) {
      expect(probeSurface({ xyz: Float32Array.from(xyz), z: Uint8Array.of(6) })).toBeNull();
    }
    expect(probeSurface({ xyz: new Float32Array(3), z: Uint8Array.of(1) })).toBeNull();
    expect(probeSurface({ xyz: Float32Array.of(-900, 0, 0, 900, 400, 600), z: Uint8Array.of(6, 6) })).toBeNull();
    expect(probeSurface({ xyz: new Float32Array(3 * 120_001), z: new Uint8Array(120_001) })).toBeNull();
  });
});
