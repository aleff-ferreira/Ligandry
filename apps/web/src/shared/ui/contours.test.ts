import { describe, expect, it } from 'vitest';
import { contourPaths, isoLines, prng } from './contours';

describe('prng', () => {
  it('is deterministic for a seed and stays in [0, 1)', () => {
    const a = prng(7);
    const b = prng(7);
    for (let i = 0; i < 50; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
    expect(prng(7)()).not.toBe(prng(8)());
  });
});

describe('isoLines', () => {
  it('draws a closed loop at the right radius around a single well', () => {
    const cx = 100;
    const cy = 100;
    const field = (x: number, y: number) => Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * 30 ** 2));
    const level = 0.5;
    const lines = isoLines(field, 200, 200, 4, level);
    expect(lines.length).toBe(1);
    const line = lines[0]!;
    // The 0.5 iso-line of a Gaussian with sigma 30 is at r = sigma * sqrt(2 ln 2) = 35.3.
    const expected = 30 * Math.sqrt(2 * Math.LN2);
    for (const [x, y] of line) expect(Math.hypot(x - cx, y - cy)).toBeCloseTo(expected, 0);
    expect(line.length).toBeGreaterThan(30);
    const first = line[0]!;
    const last = line[line.length - 1]!;
    expect(Math.hypot(first[0] - last[0], first[1] - last[1])).toBeLessThan(6);
  });
  it('draws nothing when the level is outside the field', () => {
    expect(isoLines(() => 0.2, 100, 100, 5, 0.9)).toEqual([]);
  });
});

describe('contourPaths', () => {
  it('is deterministic and produces valid path data', () => {
    const a = contourPaths({ width: 480, height: 180, seed: 3, levels: 6 });
    const b = contourPaths({ width: 480, height: 180, seed: 3, levels: 6 });
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(2);
    for (const level of a) {
      expect(level.d.startsWith('M')).toBe(true);
      expect(level.d).not.toMatch(/NaN|undefined/);
    }
    expect(contourPaths({ width: 480, height: 180, seed: 4, levels: 6 })).not.toEqual(a);
  });
});
