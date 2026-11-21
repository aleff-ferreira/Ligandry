// The dot surface: even points on the sphere, buried points removed, work done in slices.
import { describe, expect, it } from 'vitest';
import { createDotSurface, fibonacciSphere } from './surface';

describe('fibonacciSphere', () => {
  it('gives unit vectors spread over the sphere', () => {
    const p = fibonacciSphere(200);
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let i = 0; i < 200; i += 1) {
      expect(Math.hypot(p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!)).toBeCloseTo(1, 5);
      sx += p[3 * i]!;
      sy += p[3 * i + 1]!;
      sz += p[3 * i + 2]!;
    }
    expect(Math.hypot(sx, sy, sz) / 200).toBeLessThan(0.02);
  });
});

describe('createDotSurface', () => {
  it('puts the dots of a lone atom on its van der Waals sphere with outward normals', () => {
    const job = createDotSurface({ xyz: Float32Array.from([1, 2, 3]), z: Uint8Array.from([6]), emit: [0] });
    const slice = job.step(10);
    expect(slice.done).toBe(true);
    expect(slice.fraction).toBe(1);
    const n = slice.points.length / 6;
    expect(n).toBeGreaterThan(30);
    for (let i = 0; i < n; i += 1) {
      const o = 6 * i;
      expect(Math.hypot(slice.points[o]! - 1, slice.points[o + 1]! - 2, slice.points[o + 2]! - 3)).toBeCloseTo(1.7, 4);
      expect(Math.hypot(slice.points[o + 3]!, slice.points[o + 4]!, slice.points[o + 5]!)).toBeCloseTo(1, 4);
    }
  });

  it('removes the dots a neighbour buries', () => {
    const alone = createDotSurface({ xyz: Float32Array.from([0, 0, 0]), z: Uint8Array.from([6]), emit: [0] }).step(1).points.length;
    const pair = createDotSurface({ xyz: Float32Array.from([0, 0, 0, 1.5, 0, 0]), z: Uint8Array.from([6, 6]), emit: [0] }).step(1).points.length;
    expect(pair).toBeLessThan(alone);
    expect(pair).toBeGreaterThan(0);
  });

  it('does the same work in slices as in one go', () => {
    const xyz = new Float32Array(30 * 3).map((_, i) => ((i * 37) % 11) * 0.9);
    const z = new Uint8Array(30).fill(6);
    const emit = Array.from({ length: 30 }, (_, i) => i);
    const whole = createDotSurface({ xyz, z, emit }).step(30).points;
    const job = createDotSurface({ xyz, z, emit });
    const parts: Float32Array[] = [];
    let slice = job.step(4);
    parts.push(slice.points);
    while (!slice.done) {
      slice = job.step(4);
      parts.push(slice.points);
    }
    expect(parts.reduce((n, p) => n + p.length, 0)).toBe(whole.length);
    expect(slice.fraction).toBe(1);
  });
});
