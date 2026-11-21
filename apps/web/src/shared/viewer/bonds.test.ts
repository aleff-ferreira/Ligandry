// Bond perception from distances.
import { describe, expect, it } from 'vitest';
import { perceiveBonds } from './bonds';

const pairs = (b: Int32Array): string[] => {
  const out: string[] = [];
  for (let i = 0; i < b.length; i += 2) out.push(`${b[i]}-${b[i + 1]}`);
  return out.sort();
};

describe('perceiveBonds', () => {
  it('bonds a benzene ring and its hydrogens, and nothing across the ring', () => {
    const xyz: number[] = [];
    const z: number[] = [];
    for (let k = 0; k < 6; k += 1) {
      const a = (k * Math.PI) / 3;
      xyz.push(1.39 * Math.cos(a), 1.39 * Math.sin(a), 0);
      z.push(6);
    }
    for (let k = 0; k < 6; k += 1) {
      const a = (k * Math.PI) / 3;
      xyz.push(2.47 * Math.cos(a), 2.47 * Math.sin(a), 0);
      z.push(1);
    }
    const ids = Array.from({ length: 12 }, (_, i) => i);
    const bonds = perceiveBonds(Float32Array.from(xyz), Uint8Array.from(z), ids);
    expect(bonds.length / 2).toBe(12);
    expect(pairs(bonds)).toContain('0-1');
    expect(pairs(bonds)).toContain('0-6');
    expect(pairs(bonds)).not.toContain('0-3');
    // No hydrogen is bonded to a hydrogen.
    for (let i = 0; i < bonds.length; i += 2) expect(bonds[i]! < 6 || bonds[i + 1]! < 6).toBe(true);
  });

  it('never bonds a metal, and gives a hydrogen one bond only', () => {
    // Zn at the origin with an O at 2.0 A, an H 0.96 A beyond it (a water on a zinc), and a second O 1.14 A from the H.
    const xyz = Float32Array.from([0, 0, 0, 2, 0, 0, 2.96, 0, 0, 4.1, 0, 0]);
    const z = Uint8Array.from([30, 8, 1, 8]);
    const bonds = perceiveBonds(xyz, z, [0, 1, 2, 3]);
    expect(pairs(bonds)).toEqual(['1-2']);
  });

  it('only considers the atoms it is given', () => {
    const xyz = Float32Array.from([0, 0, 0, 1.5, 0, 0, 3, 0, 0]);
    const z = Uint8Array.from([6, 6, 6]);
    expect(pairs(perceiveBonds(xyz, z, [0, 1]))).toEqual(['0-1']);
    expect(pairs(perceiveBonds(xyz, z, [0, 2]))).toEqual([]);
  });

  it('agrees with a brute force search on a random cloud', () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const n = 160;
    const xyz = new Float32Array(n * 3).map(() => rand() * 12);
    const z = new Uint8Array(n).map(() => [6, 7, 8][Math.floor(rand() * 3)]!);
    const ids = Array.from({ length: n }, (_, i) => i);
    const fast = pairs(perceiveBonds(xyz, z, ids));
    const radius: Record<number, number> = { 6: 0.76, 7: 0.71, 8: 0.66 };
    const slow: string[] = [];
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const d = Math.hypot(xyz[3 * i]! - xyz[3 * j]!, xyz[3 * i + 1]! - xyz[3 * j + 1]!, xyz[3 * i + 2]! - xyz[3 * j + 2]!);
        if (d >= 0.4 && d <= radius[z[i]!]! + radius[z[j]!]! + 0.4) slow.push(`${i}-${j}`);
      }
    }
    expect(fast).toEqual(slow.sort());
  });
});
