// The Doctor's drawing test (WebGPU) lays the palette out in a uniform buffer whose WGSL struct has its own idea of how many colours there are. They have to
// be the same number, or the buffer is written past its end and the test drawing fails on a computer where the viewer itself works.
import { describe, expect, it } from 'vitest';
import { RAMP_STEPS, SLOT, SLOT_COUNT } from '../palette';
import bench from './bench.wgsl?raw';

describe('the palette and the WGSL struct that receives it', () => {
  it('declares as many colours as the palette has slots', () => {
    expect(bench).toMatch(new RegExp(`rgb:\\s*array<vec4f,\\s*${SLOT_COUNT}>`));
  });

  it('keeps the ramp after the last colour that already had a slot, so no old slot moved', () => {
    expect(SLOT.RAMP0).toBe(SLOT.CARBON_PEPTIDE_REFERENCE + 1);
    expect(SLOT_COUNT).toBe(SLOT.RAMP0 + RAMP_STEPS);
  });
});
