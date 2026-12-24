// The magnitude ramp of the backbone: which step a value falls in, how the palette fills the steps, and that a receptor coloured by the B-factor column draws
// each residue in the step of its own value and says the number when it is pointed at.
import { describe, expect, it } from 'vitest';
import { contrast, luminance, parseColor, type RGB } from './color';
import { demoReceptorPdb } from './fixtures';
import { buildPalette, SLOT, slotColor } from './palette';
import { RAMP_FIRST_SLOT, RAMP_STEPS, rampSlot, rampStep } from './ramp';
import { RIBBON_FLOATS } from './ribbon';
import { buildReceptor, type PartData } from './scene';
import { parseStructure } from './structure';

const h = (digits: string): string => `${'#'}${digits}`;
const SEQ = ['cde2fb', '9ec5f4', '6da7ec', '3987e5', '256abf', '184f95', '0d366b'];
const tokens = (stage: string[]): Record<string, string> => ({
  '--bg-inset': h(stage[0]!),
  '--bg-1': h(stage[1]!),
  '--ink-1': h(stage[2]!),
  '--ink-2': h(stage[3]!),
  '--ink-3': h(stage[4]!),
  '--line-1': h(stage[5]!),
  '--line-2': h(stage[6]!),
  '--focus': h(stage[2]!),
  ...Object.fromEntries(SEQ.map((c, i) => [`--seq-${i + 1}`, h(c)])),
});
const DARK = tokens(['0a0c0f', '13161a', 'e9ecf1', 'b4bbc7', '8f97a4', '262b33', '3a404a']);
const LIGHT = tokens(['eef0f2', 'fbfbfa', '14171c', '474e5c', '5b6270', 'dcdfe5', 'c3c8d0']);
const reader = (map: Record<string, string>) => (name: string): RGB | null => (map[name] ? (parseColor(map[name]!)?.rgb ?? null) : null);

describe('rampSlot', () => {
  it('puts the quiet end at or below the minimum and the loud end at or above the maximum', () => {
    expect(rampSlot(0, 0, 8)).toBe(RAMP_FIRST_SLOT);
    expect(rampSlot(-3, 0, 8)).toBe(RAMP_FIRST_SLOT);
    expect(rampSlot(8, 0, 8)).toBe(RAMP_FIRST_SLOT + RAMP_STEPS - 1);
    expect(rampSlot(99, 0, 8)).toBe(RAMP_FIRST_SLOT + RAMP_STEPS - 1);
  });

  it('divides the range into equal steps and never leaves the ramp', () => {
    const steps = Array.from({ length: 9 }, (_, i) => rampStep(i, 0, 8));
    expect(steps).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 7]);
    for (const v of [0.01, 3.999, 4, 7.999]) expect(rampSlot(v, 0, 8)).toBeGreaterThanOrEqual(RAMP_FIRST_SLOT);
  });

  it('draws a value that is not a number, or a scale with no width, at the quiet end', () => {
    expect(rampSlot(Number.NaN, 0, 8)).toBe(RAMP_FIRST_SLOT);
    expect(rampSlot(5, 3, 3)).toBe(RAMP_FIRST_SLOT);
    expect(rampSlot(5, 4, 3)).toBe(RAMP_FIRST_SLOT);
  });
});

describe('the ramp in the palette', () => {
  for (const [name, map] of [['dark', DARK] as const, ['light', LIGHT] as const]) {
    describe(name, () => {
      const palette = buildPalette(reader(map), false);
      const steps = Array.from({ length: RAMP_STEPS }, (_, k) => slotColor(palette, SLOT.RAMP0 + k));

      it('clears 3:1 against the stage at every step', () => {
        steps.forEach((c, k) => expect(contrast(c, palette.bg), `step ${k}`).toBeGreaterThanOrEqual(3 - 1e-6));
      });

      it('gets louder against the stage from the quiet end to the loud end', () => {
        const loudness = steps.map((c) => contrast(c, palette.bg));
        for (let k = 1; k < loudness.length; k += 1) expect(loudness[k]!, `step ${k}`).toBeGreaterThanOrEqual(loudness[k - 1]! - 1e-6);
        expect(loudness[RAMP_STEPS - 1]!).toBeGreaterThan(loudness[0]! + 0.4);
      });

      it('is the light blue of the tokens on a dark stage and the dark blue on a light one at its loud end', () => {
        const loud = luminance(steps[RAMP_STEPS - 1]!);
        expect(palette.dark ? loud > luminance(steps[0]!) : loud < luminance(steps[0]!)).toBe(true);
      });
    });
  }

  it('is a ramp of greys under forced colours', () => {
    const palette = buildPalette(reader(DARK), true);
    for (let k = 0; k < RAMP_STEPS; k += 1) {
      const [r, g, b] = slotColor(palette, SLOT.RAMP0 + k);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(0.1);
    }
  });
});

/** The demo receptor with the B-factor column of each atom set to the number of its residue (written by hand: number formatting lives in shared/lib/format). */
function withBfactors(value: (residue: number) => number): string {
  return demoReceptorPdb()
    .split('\n')
    .map((line) => {
      if (!line.startsWith('ATOM')) return line;
      const seq = Number(line.slice(22, 26));
      const text = `${Math.round(value(seq) * 100) / 100}`;
      const padded = (text.includes('.') ? text : `${text}.0`).padStart(6);
      return `${line.slice(0, 60)}${padded}${line.slice(66)}`;
    })
    .join('\n');
}

describe('a receptor coloured by its B-factor column', () => {
  const file = parseStructure(withBfactors((seq) => (seq - 1) / 2));
  /** The colours of the ribbon: a step is drawn in the slot of its first frame. */
  const slotsOf = (part: PartData): Set<number> => new Set(Array.from({ length: part.ribbonCount }, (_, i) => part.ribbon[i * RIBBON_FLOATS + 11]!));

  it('reads the column', () => {
    const first = file.residues.find((r) => r.seq === 1)!;
    const last = file.residues.find((r) => r.seq === 47)!;
    expect(file.bfactor[first.start]).toBeCloseTo(0, 5);
    expect(file.bfactor[last.start]).toBeCloseTo(23, 5);
  });

  it('draws the ribbon in ramp steps, never in the chain tint, and uses the whole ramp when the values span it', () => {
    const slots = slotsOf(buildReceptor(file, { min: 0, max: 23 }).part);
    expect(slots.has(SLOT.CHAIN0)).toBe(false);
    const ramp = [...slots].filter((s) => s >= RAMP_FIRST_SLOT && s < RAMP_FIRST_SLOT + RAMP_STEPS);
    expect(ramp.length).toBeGreaterThanOrEqual(RAMP_STEPS - 1);
  });

  it('draws the same ribbon in the chain tint when no colour is asked for', () => {
    const slots = slotsOf(buildReceptor(file).part);
    expect(slots.has(SLOT.CHAIN0)).toBe(true);
    expect([...slots].some((s) => s >= RAMP_FIRST_SLOT)).toBe(false);
  });

  it('puts the quiet end on a residue at the minimum and the loud end on one at the maximum', () => {
    const quiet = buildReceptor(file, { min: 0, max: 1e6 });
    expect(slotsOf(quiet.part).has(RAMP_FIRST_SLOT)).toBe(true);
    const loud = buildReceptor(file, { min: -1e6, max: 0.001 });
    expect(slotsOf(loud.part).has(RAMP_FIRST_SLOT + RAMP_STEPS - 1)).toBe(true);
  });

  it('draws the ribbon beside a residue in the step of that residue\'s own value', () => {
    const { part } = buildReceptor(file, { min: 0, max: 23 });
    for (let i = 0; i < part.picks.count; i += 1) {
      const { kind, seq, xyz } = part.picks.describe(i);
      if (kind !== 'residue') continue;
      const reach = Array.from({ length: part.ribbonCount }, (_, k) => Math.hypot(...xyz.map((x, axis) => x - part.ribbon[k * RIBBON_FLOATS + axis]!)));
      expect(part.ribbon[reach.indexOf(Math.min(...reach)) * RIBBON_FLOATS + 11], `residue ${seq}`).toBe(rampSlot((seq - 1) / 2, 0, 23));
    }
  });

  it('tells the number of a residue that is pointed at, and none when the receptor is not coloured', () => {
    const coloured = buildReceptor(file, { min: 0, max: 23 }).part.picks;
    const residues = Array.from({ length: coloured.count }, (_, i) => coloured.describe(i)).filter((p) => p.kind === 'residue');
    expect(residues.length).toBe(48);
    expect(residues.some((p) => (p.value ?? 0) > 20)).toBe(true);
    const plain = buildReceptor(file).part.picks;
    expect(plain.describe(0).value ?? null).toBeNull();
  });
});
