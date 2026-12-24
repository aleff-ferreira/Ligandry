import { describe, expect, it } from 'vitest';
import { clamp, vadd, vcross, vdistance, vdot, vlength, vnormalize, vscale, vsub } from './math';
import { occludes } from './probe-layer';
import type { Ray } from './camera';
import { DEPTH_STEPS, DEPTH_ZERO, PROBE_RADIUS, probeSurface, type ProbeMesh, type Region } from './probe-surface';
import type { Vec3 } from './types';

function mesh(xyz: number[], z: number[], region?: Region): ProbeMesh {
  const result = probeSurface({ xyz: Float32Array.from(xyz), z: Uint8Array.from(z), region });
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

const verticesOf = ({ vertices: v }: ProbeMesh): Vec3[] => Array.from({ length: v.length / 6 }, (_, i) => [v[6 * i]!, v[6 * i + 1]!, v[6 * i + 2]!]);

function facesOf(m: ProbeMesh): [Vec3, Vec3, Vec3][] {
  const at = verticesOf(m);
  return Array.from({ length: m.indices.length / 3 }, (_, i) => [at[m.indices[3 * i]!]!, at[m.indices[3 * i + 1]!]!, at[m.indices[3 * i + 2]!]!]);
}

/** Measures how far a point is from a surface, by trying every face of it (or every one that `counts`). */
function rulerOf(m: ProbeMesh, counts: (corner: Vec3) => boolean = () => true): (p: Vec3) => number {
  const faces = facesOf(m).filter(([a]) => counts(a)).map((face) => ({ face, size: Math.max(vdistance(face[0], face[1]), vdistance(face[0], face[2])) }));
  const toSide = (p: Vec3, a: Vec3, b: Vec3) => vdistance(p, vadd(a, vscale(vsub(b, a), clamp(vdot(vsub(p, a), vsub(b, a)) / vdot(vsub(b, a), vsub(b, a)), 0, 1))));
  return (p) => {
    let least = Infinity;
    for (const { face: [a, b, c], size } of faces) {
      if ((p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2 + (p[2] - a[2]) ** 2 > (least + size) ** 2) continue;
      const n = vnormalize(vcross(vsub(b, a), vsub(c, a)));
      const sides = [[a, b], [b, c], [c, a]] as const;
      const over = sides.every(([s, e]) => vdot(vcross(vsub(e, s), vsub(p, s)), n) >= 0);
      least = Math.min(least, over ? Math.abs(vdot(vsub(p, a), n)) : Math.min(...sides.map(([s, e]) => toSide(p, s, e))));
    }
    return least;
  };
}

/** The points of the grid, `every` so many, each with the depth it was given. */
function depthsOf({ depth: { data, size: [nx, ny], origin }, spacing }: ProbeMesh, every: number): { p: Vec3; depth: number }[] {
  return Array.from({ length: Math.floor(data.length / every) }, (_, i) => {
    const q = i * every;
    const cell: Vec3 = [q % nx, Math.floor(q / nx) % ny, Math.floor(q / nx / ny)];
    return { p: vadd(origin, vscale(cell, spacing)), depth: (data[q]! - DEPTH_ZERO) / DEPTH_STEPS };
  });
}

describe('how deep a point of the grid lies below the surface', () => {
  it('is known exactly inside a ball and just outside it', () => {
    const all = depthsOf(mesh([0, 0, 0], [6]), 1).map(({ p, depth }) => ({ depth, below: 1.7 - vlength(p) }));
    expect(Math.max(...all.filter(({ below }) => below > -1.3).map(({ depth, below }) => Math.abs(depth - below)))).toBeLessThan(0.03);
    // Farther out there is only the word that it is outside.
    expect(all.filter(({ below }) => below <= -1.3).every(({ depth }) => depth < -1.25)).toBe(true);
  });

  it('is the distance to the nearest face of a small molecule', () => {
    const m = mesh([0, 0, 0, 1.4, 0.3, 0.2, 2.1, 1.5, -0.3, 3.4, 1.7, -1.1, -1.2, -0.8, 0.4], [6, 6, 7, 16, 8]);
    const inside = depthsOf(m, 211).filter(({ depth }) => depth > 0);
    const toSurface = rulerOf(m);
    expect(inside.length).toBeGreaterThan(150);
    // A step of the scale is 0.028 Å, and a cell 0.12 Å.
    expect(Math.max(...inside.map(({ p, depth }) => Math.abs(depth - toSurface(p))))).toBeLessThan(0.04);
  });
});

describe('the finer surface around a pocket', () => {
  // A lump of atoms with gaps between them, larger than the ball, so the surface in the ball depends on atoms that lie outside it.
  const wander = (i: number) => 0.9 * (((i * 0.618034) % 1) - 0.5);
  const lump = Array.from({ length: 60 }, (_, i): Vec3 => [3.1 * (i % 5) + wander(i), 3.1 * (Math.floor(i / 5) % 4) + wander(7 * i + 3), 3.1 * Math.floor(i / 20) + wander(13 * i + 5)]);
  const xyz = lump.flat();
  const z = lump.map((_, i) => [6, 7, 6, 8][i % 4]!);
  const ball: Region = { center: [3, 4, 7.5], radius: 4 };
  const margin = (p: Vec3) => ball.radius - vdistance(p, ball.center);
  const whole = mesh(xyz, z);
  const fine = mesh(xyz, z, ball);

  it('is drawn on a finer grid, and says which ball it is good for', () => {
    expect(fine.spacing).toBeLessThan(whole.spacing);
    expect(fine.region).toEqual(ball);
    expect(whole.region).toBeUndefined();
  });

  it('is fine enough in a ball of the size the viewer asks for', () => {
    expect(mesh([0, 0, 0], [6], { center: [0, 0, 0], radius: 16 }).spacing).toBeLessThan(0.35);
  });

  it('is the same surface as the whole one everywhere in the ball', () => {
    for (const [part, other] of [[fine, whole], [whole, fine]] as const) {
      const within = verticesOf(part).filter((p) => margin(p) > 0).filter((_, i) => i % 29 === 0);
      const toOther = rulerOf(other, (p) => margin(p) > -1);
      expect(within.length).toBeGreaterThan(50);
      expect(Math.max(...within.map((p) => toOther(p)))).toBeLessThan(0.1 * whole.spacing);
    }
  });

  it('knows the depth of a point whose nearest surface is in the ball too', () => {
    // A face farther from the centre than twice the radius is farther from each of these points than the edge of the ball is.
    const toSurface = rulerOf(whole, (p) => margin(p) > -ball.radius);
    const inside = depthsOf(fine, 401).filter(({ p, depth }) => depth > 0 && margin(p) > 0);
    const errors = inside.map(({ p, depth }) => ({ far: toSurface(p), depth, margin: margin(p) })).filter(({ far, margin: m }) => far < m).map(({ far, depth }) => Math.abs(depth - far));
    expect(errors.length).toBeGreaterThan(50);
    expect(Math.max(...errors)).toBeLessThan(0.05);
  });

  it('is none where the ball holds no surface', () => {
    expect(probeSurface({ xyz: Float32Array.from(xyz), z: Uint8Array.from(z), region: { center: [60, 0, 0], radius: 4 } })).toBeNull();
  });
});

describe('sharp edges', () => {
  // Three carbons around a hole. The probe rolls in from both sides, and its two hollows meet in a circle as sharp as a razor.
  // The ring is tilted, so that the circle lies along no plane of the grid.
  const axis = vnormalize([0.37, 0.52, 0.77]);
  const across = vnormalize(vcross(axis, [0, 0, 1]));
  const reach = 4.9 / Math.sqrt(3);
  const height = Math.sqrt((1.7 + PROBE_RADIUS) ** 2 - reach ** 2);
  const rim = Math.sqrt(PROBE_RADIUS ** 2 - height ** 2);
  const ring = [0, 1, 2].map((k) => vadd(vscale(across, reach * Math.cos((k * 2 * Math.PI) / 3)), vscale(vcross(axis, across), reach * Math.sin((k * 2 * Math.PI) / 3))));
  const m = mesh(ring.flat(), [6, 6, 6]);
  const toRim = (p: Vec3) => Math.hypot(vlength(vcross(p, axis)) - rim, vdot(p, axis));

  it('have their teeth rounded off', () => {
    // The sides at which two faces meet at more than 60 degrees. Left as the grid has it, the rim has 1.3 times its own length of them.
    const met = new Map<string, Vec3>();
    let sharp = 0;
    for (const face of facesOf(m).filter((corners) => corners.every((p) => toRim(p) < 0.3))) {
      const n = vnormalize(vcross(vsub(face[1], face[0]), vsub(face[2], face[0])));
      for (const [a, b] of [[face[0], face[1]], [face[1], face[2]], [face[2], face[0]]] as const) {
        const other = met.get(`${b}/${a}`);
        if (other && vdot(other, n) < 0.5) sharp += vdistance(a, b);
        met.set(`${a}/${b}`, n);
      }
    }
    expect(sharp / (2 * Math.PI * rim)).toBeLessThan(0.8);
  });

  it('stay within a cell of where they are, and the surface stays closed', () => {
    const near = verticesOf(m).filter((p) => toRim(p) < 0.3);
    expect(near.length).toBeGreaterThan(50);
    for (const p of near) {
      const probe = Math.min(...[height, -height].map((h) => vdistance(p, vscale(axis, h))));
      expect(Math.abs(probe - PROBE_RADIUS)).toBeLessThan(m.spacing);
    }
    // A ring with a hole through it.
    expect(checkClosed(m)).toBe(0);
  });

  it('are nowhere on a smooth ball, which keeps every vertex where the grid has it', () => {
    const smooth = mesh([0, 0, 0], [6]);
    // On a line of the grid two coordinates are whole. The other vertices are the middles of cells with more than four crossings.
    const whole = verticesOf(smooth).map((p) => p.map((x, k) => (x - smooth.depth.origin[k]!) / smooth.spacing).filter((g) => Math.abs(g - Math.round(g)) < 1e-3).length);
    expect(whole.filter((n) => n >= 2).length / whole.length).toBeGreaterThan(0.75);
  });

  it('do not leave the bounds that tell a pointer which faces to try', () => {
    const at = verticesOf(m);
    const starts = Array.from({ length: m.rows.length / 7 }, (_, r) => m.rows[7 * r]!);
    let out = 0;
    starts.forEach((start, r) => {
      for (const id of m.indices.subarray(start, starts[r + 1] ?? m.indices.length)) {
        if (at[id]!.some((x, k) => x < m.rows[7 * r + 1 + k]! - 1e-5 || x > m.rows[7 * r + 4 + k]! + 1e-5)) out += 1;
      }
    });
    expect(out).toBe(0);
  });
});
