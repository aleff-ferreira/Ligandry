// The light every frame shares: the samples a settled frame is the mean of add up to the estimate a frame in motion shows, and a lamp's
// depth map holds what the reader sees, where the shaders look for it.
import { describe, expect, it } from 'vitest';
import { lookAt, transform, vadd, vcross, vdistance, vdot, vlength, vnormalize, vscale, type Mat4 } from '../math';
import type { Vec3 } from '../types';
import { SHADING } from '../gl/shaders';
import bench from './bench.wgsl?raw';
import { enough, FIRST, KEY, KEY_RADIUS, lampOf, sampleOf, SET, SETTLED, SKY, SKY_LEAN, type Lamp, type Sphere } from './light';

const EXACT = SETTLED - FIRST;
const samples = Array.from({ length: EXACT }, (_, i) => sampleOf(i));
/** Directions spread evenly over the sphere. */
const spread = (n: number): Vec3[] =>
  Array.from({ length: n }, (_, i) => {
    const z = 1 - (2 * i + 1) / n;
    const turn = i * Math.PI * (3 - Math.sqrt(5));
    return [Math.sqrt(1 - z * z) * Math.cos(turn), Math.sqrt(1 - z * z) * Math.sin(turn), z];
  });
const mean = (values: number[]): number => values.reduce((sum, v) => sum + v, 0) / values.length;

describe('the sky', () => {
  it('is the same in the shader as here', () => {
    const [, x, y, z] = /const SKY = vec3f\(([-\d.]+),([-\d.]+),([-\d.]+)\);/.exec(bench)!;
    [x, y, z].forEach((v, axis) => expect(Number(v)).toBeCloseTo(SKY[axis]!, 6));
    expect(Number(/const LEAN = ([-\d.]+);/.exec(bench)![1])).toBe(SKY_LEAN);
  });

  // What an open surface that faces `n` gets from the whole sky, and what these pictures give it: the shader's own two expressions.
  const whole = 1 + (SKY_LEAN * 2) / 3;
  const open = (n: Vec3): number => (1 + ((SKY_LEAN * 2) / 3) * vdot(n, SKY)) / whole;
  const given = (n: Vec3, from: number, to: number): number => mean(samples.slice(from, to).map(({ sky }) => (4 * Math.max(0, vdot(n, sky))) / whole));

  /** The largest error of any of a hundred surfaces, each facing its own way. */
  const worst = (error: (n: Vec3) => number): number => Math.max(...spread(100).map((n) => Math.abs(error(n))));

  it('gives an open surface the light it has in a frame in motion, whichever way it faces', () => {
    expect(worst((n) => given(n, 0, EXACT) / open(n) - 1)).toBeLessThan(0.035);
  });

  it('is balanced after every set of sixteen directions, and near its end after the two sets a slow GPU stops at', () => {
    for (let from = 0; from < EXACT; from += SET) expect(worst((n) => given(n, from, from + SET) - open(n)), `set at ${from}`).toBeLessThan(0.13);
    expect(worst((n) => given(n, 0, 2 * SET) - open(n))).toBeLessThan(0.06);
  });

  it('is drawn in directions of length one', () => {
    for (const { sky } of samples) expect(vlength(sky)).toBeCloseTo(1, 9);
  });
});

describe('the key light', () => {
  it('is a disc about its own direction, and no sample leaves it', () => {
    const angles = samples.map(({ key }) => Math.acos(vdot(key, KEY)));
    expect(Math.max(...angles)).toBeLessThanOrEqual(KEY_RADIUS + 1e-9);
    // Spread over all of the disc: a quarter of the samples lie within half its radius.
    expect(angles.filter((a) => a < KEY_RADIUS / 2).length / EXACT).toBeCloseTo(0.25, 1);
    const middle = vnormalize(samples.reduce<Vec3>((sum, { key }) => vadd(sum, key), [0, 0, 0]));
    expect(Math.acos(vdot(middle, KEY))).toBeLessThan(0.01);
  });
});

describe('the ray through a pixel', () => {
  it('goes through its middle in the first picture, as it does in a frame in motion', () => {
    expect(sampleOf(0).pixel).toEqual([0, 0]);
  });

  it('is spread about the middle by a little more than the pixel, to no side more than to another', () => {
    for (const axis of [0, 1]) expect(Math.abs(mean(samples.map(({ pixel }) => pixel[axis]!)))).toBeLessThan(0.02);
    const reach = samples.map(({ pixel }) => Math.hypot(...pixel));
    expect(Math.max(...reach)).toBeLessThan(1.2);
    expect(Math.max(...reach)).toBeGreaterThan(0.7);
  });
});

describe('the veil', () => {
  it('lets a layer cast a shadow in as many pictures as it is opaque', () => {
    for (const alpha of [0.1, 0.25, 0.5, 0.9]) expect(samples.filter(({ veil }) => alpha > veil).length / EXACT).toBeCloseTo(alpha, 1);
  });
});

describe('enough', () => {
  it('asks for every picture as long as the GPU is quick', () => {
    for (const done of [2, FIRST, 40, 120]) expect(enough(done, 5999)).toBe(SETTLED);
  });

  it('stops a slow GPU at the end of the set it is in, after two sets at least', () => {
    expect(enough(2, 6000)).toBe(FIRST + 2 * SET);
    expect(enough(FIRST + 2 * SET, 9000)).toBe(FIRST + 2 * SET);
    expect(enough(FIRST + 2 * SET + 1, 9000)).toBe(FIRST + 3 * SET);
    for (let done = 1; done <= SETTLED; done += 1) {
      const goal = enough(done, 60000);
      expect(goal).toBeGreaterThanOrEqual(done);
      expect(goal).toBeLessThanOrEqual(SETTLED);
      expect((goal - FIRST) % SET).toBe(0);
    }
  });
});

describe('lampOf', () => {
  const eye = lookAt([31, 12, 44], [4, -3, 9], [0, 1, 0]);
  // What the reader looks at is a part of a larger scene, and not in its middle.
  const seen: Sphere = { center: [4, -3, 9], radius: 11 };
  const scene: Sphere = { center: [-6, 2, 3], radius: 34 };
  /** The lamp of a frame in motion, and every one of a settled frame: the points of the key and the directions of the sky. */
  const lamps = [{ dir: KEY, size: 640 }, ...samples.flatMap(({ key, sky }) => [key, sky]).map((dir) => ({ dir, size: 1536 }))].map(({ dir, size }) => ({ dir, size, lamp: lampOf(dir, eye, seen, scene, size) }));
  const at = (m: Mat4, p: Vec3): Vec3 => {
    const [x, y, z, w] = transform(m, p);
    return [x / w, y / w, z / w];
  };
  /** Where a point of the molecule is in the map, found as the shaders find it: from the reader's view. */
  const inMap = ({ toMap }: Lamp, p: Vec3): Vec3 => at(toMap, at(eye, p));
  /** Points of a ball: a third of them on its surface, the rest at every depth. */
  const pointsOf = ({ center, radius }: Sphere): Vec3[] => spread(90).map((d, i) => vadd(center, vscale(d, radius * (i % 3 ? (i % 7) / 7 : 1))));

  it('puts the middle of what is seen in the middle of its map', () => {
    for (const { lamp } of lamps) expect(Math.hypot(inMap(lamp, seen.center)[0] - 0.5, inMap(lamp, seen.center)[1] - 0.5)).toBeLessThan(1e-4);
  });

  it('has all that is seen inside its map', () => {
    for (const { lamp } of lamps) {
      const all = pointsOf(seen).flatMap((p) => inMap(lamp, p));
      expect(Math.min(...all)).toBeGreaterThan(0);
      expect(Math.max(...all)).toBeLessThan(1);
    }
  });

  it('cuts off nothing that can stand in its light, however far outside the view', () => {
    for (const { lamp } of lamps) {
      const depths = pointsOf(scene).map((p) => inMap(lamp, p)).filter(([x, y]) => Math.min(x, y) >= 0 && Math.max(x, y) <= 1).map(([, , z]) => z);
      expect(depths.length).toBeGreaterThan(0);
      expect(Math.min(...depths)).toBeGreaterThan(0);
      expect(Math.max(...depths)).toBeLessThan(1);
    }
  });

  it('is read where it was drawn, so a shadow falls where its body stands', () => {
    for (const { lamp } of lamps) {
      const apart = pointsOf(seen).map((p) => {
        const [x, y, z] = at(lamp.proj, at(lamp.view, p));
        return vdistance(inMap(lamp, p), [(x + 1) / 2, (1 - y) / 2, (z + 1) / 2]);
      });
      expect(Math.max(...apart)).toBeLessThan(2e-4);
    }
  });

  it('sees what is nearer to the light in front of what is behind it', () => {
    const p = at(eye, seen.center);
    for (const { dir, lamp } of lamps) expect(at(lamp.toMap, vadd(p, dir))[2]).toBeLessThan(at(lamp.toMap, p)[2]);
  });

  it('knows how deep a point is for the reader, so that both cut the protein at the same plane', () => {
    for (const { lamp } of lamps) {
      const [a, b, c, d] = lamp.plane;
      for (const p of pointsOf(scene).slice(0, 10)) expect(vdot([a, b, c], at(lamp.view, p)) + d).toBeCloseTo(-at(eye, p)[2], 2);
    }
  });

  it('says how large a texel of its map is where the reader looks', () => {
    for (const { dir, size, lamp } of lamps) {
      const aside = vscale(vnormalize(vcross(dir, [0.6, 0, 0.8])), lamp.texel);
      const [x, y] = inMap(lamp, seen.center);
      const [x2, y2] = at(lamp.toMap, vadd(at(eye, seen.center), aside));
      expect(Math.hypot(x2 - x, y2 - y) * size).toBeCloseTo(1, 1);
    }
  });
});

describe('the highlight of the key', () => {
  // `microfacet` of the WGSL carries the cosine and leaves the 1/pi of the distribution out (a2 over d squared is pi times it); the
  // shade then scales it by pi once more. The GLSL writes the same product in one line, and must end with the same factor: the two
  // renderers show one highlight, and only the one with the pi was ever judged by eye.
  it('is scaled by pi in the WGSL and in the GLSL, as one product', () => {
    expect(bench).toMatch(/gloss = microfacet\(n,v,l,a2,f0\)\*PI\*keyShare\*shadow;/);
    expect(SHADING).toMatch(/vec3 gloss = .*\* \(1\.0 - uAmbient\) \* step\(0\.0, nl\) \* key \* PI;/);
    expect(SHADING).toMatch(/const float PI = 3\.14159265;/);
  });
});
