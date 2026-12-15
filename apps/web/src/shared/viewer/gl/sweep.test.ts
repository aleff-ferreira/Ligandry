import { describe, expect, it } from 'vitest';
import { vdwRadius } from '../elements';
import { demoReceptorPdb } from '../fixtures';
import { buildEnvelope, buildReceptor, SPHERE_FLOATS } from '../scene';
import { parseStructure } from '../structure';
import { FRAME_FLOATS, sweep } from './sweep';

const structure = parseStructure(demoReceptorPdb());

describe('continuous protein trace', () => {
  it('shares the complete end ring across joints without closing gaps or changing the pick set', () => {
    const part = buildReceptor(structure).part;
    const copy = part.spheres.slice();
    const { spheres, segments } = sweep(part);
    expect(part.stretches?.length).toBeGreaterThan(0);
    let offset = 0;
    for (const count of part.stretches!) {
      for (let i = 0; i < count - 1; i += 1) {
        const end = offset + FRAME_FLOATS;
        const tangent = segments.slice(end + 4, end + 7);
        const normal = segments.slice(end + 8, end + 11);
        expect(Math.hypot(...normal)).toBeCloseTo(1, 5);
        expect(tangent.reduce((sum, n, j) => sum + n * normal[j]!, 0)).toBeCloseTo(0, 5);
        offset += 2 * FRAME_FLOATS;
        if (i + 2 < count) expect(segments.slice(end, offset)).toEqual(segments.slice(offset, offset + FRAME_FLOATS));
      }
    }
    expect(offset).toBe(segments.length);
    expect(spheres.length).toBeLessThan(part.spheres.length);
    expect(part.spheres).toEqual(copy);
  });

  it('gives the heavy atom envelope and the ray picker the same radii and centres', () => {
    const part = buildEnvelope(structure);
    let index = 0;
    for (let i = 0; i < structure.count; i += 1) {
      const z = structure.z[i]!;
      if (z === 1) continue;
      const at = index * SPHERE_FLOATS;
      expect(part.spheres.slice(at, at + 3)).toEqual(structure.xyz.slice(i * 3, i * 3 + 3));
      expect(part.spheres[at + 3]).toBeCloseTo(vdwRadius(z), 5);
      expect(part.picks.radii[index]).toBe(part.spheres[at + 3]);
      index += 1;
    }
    expect(index).toBe(part.picks.count);
  });
});
