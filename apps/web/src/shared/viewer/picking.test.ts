// CPU picking: rays against spheres.
import { describe, expect, it } from 'vitest';
import { pickNearest, raySphere } from './picking';

const ray = { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, -1] as [number, number, number] };

describe('raySphere', () => {
  it('hits a sphere in front at its near surface', () => {
    expect(raySphere(ray, 0, 0, -10, 2)).toBeCloseTo(8, 6);
  });
  it('misses a sphere to the side, and one behind the origin', () => {
    expect(raySphere(ray, 5, 0, -10, 2)).toBeNull();
    expect(raySphere(ray, 0, 0, 10, 2)).toBeNull();
  });
  it('hits from inside a sphere at the far surface', () => {
    expect(raySphere(ray, 0, 0, 0, 3)).toBeCloseTo(3, 6);
  });
  it('grazes', () => {
    expect(raySphere(ray, 2, 0, -10, 2)).not.toBeNull();
  });
});

describe('pickNearest', () => {
  const centers = Float32Array.from([0, 0, -20, 0, 0, -8, 3, 0, -5]);
  const radii = Float32Array.from([2, 1, 0.5]);

  it('picks the nearest sphere on the ray', () => {
    expect(pickNearest(ray, centers, radii, 3)).toEqual({ index: 1, t: 7 });
  });
  it('widens thin spheres with a minimum radius', () => {
    expect(pickNearest(ray, centers, radii, 3, 3.2)?.index).toBe(2);
  });
  it('ignores hits nearer than minT (faded out parts)', () => {
    expect(pickNearest(ray, centers, radii, 3, 0, 10)?.index).toBe(0);
  });
  it('returns null when nothing is on the ray', () => {
    expect(pickNearest({ origin: [0, 5, 0], dir: [0, 0, -1] }, centers, radii, 3)).toBeNull();
  });
});
