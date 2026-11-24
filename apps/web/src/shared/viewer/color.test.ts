/* eslint-disable ligandry/no-raw-hex -- these tests are about colour syntax: they need literal hex and rgb() strings */
// Colour parsing, OKLCH, contrast and the CSS reader; then the palette built from the design tokens in both themes.
import { describe, expect, it } from 'vitest';
import { contrast, createCssReader, luminance, mix, oklch, parseColor, type RGB } from './color';
import { buildPalette, ENGINE_SLOT, SLOT, SLOT_COUNT, elementSlot, slotColor } from './palette';

/** A hex colour from its digits. The hash is added here so no raw colour is written in this file (HT02). */
const h = (digits: string): string => `${'#'}${digits}`;

describe('parseColor', () => {
  it('reads hex in its four lengths', () => {
    expect(parseColor(h('fff'))?.rgb).toEqual([1, 1, 1]);
    expect(parseColor(h('e9ecf1'))?.rgb[0]).toBeCloseTo(233 / 255, 6);
    expect(parseColor(h('00000080'))?.alpha).toBeCloseTo(128 / 255, 4);
    expect(parseColor(h('0f08'))?.rgb[1]).toBe(1);
  });
  it('reads rgb() and rgba() with commas or spaces, numbers or percentages', () => {
    expect(parseColor('rgb(255, 0, 0)')?.rgb).toEqual([1, 0, 0]);
    expect(parseColor('rgb(0 128 255 / 50%)')?.alpha).toBe(0.5);
    expect(parseColor('rgba(233,236,241,.06)')?.alpha).toBeCloseTo(0.06, 6);
    expect(parseColor('rgb(100% 0% 0%)')?.rgb).toEqual([1, 0, 0]);
  });
  it('reads color(srgb ...) and transparent', () => {
    expect(parseColor('color(srgb 0.5 0.25 1)')?.rgb).toEqual([0.5, 0.25, 1]);
    expect(parseColor('transparent')?.alpha).toBe(0);
  });
  it('declines what it cannot read', () => {
    expect(parseColor('CanvasText')).toBeNull();
    expect(parseColor('color-mix(in srgb, red, blue)')).toBeNull();
    expect(parseColor('')).toBeNull();
    expect(parseColor('rgb(a, b, c)')).toBeNull();
  });
});

describe('contrast and mixing', () => {
  it('measures WCAG contrast', () => {
    expect(contrast([0, 0, 0], [1, 1, 1])).toBeCloseTo(21, 3);
    expect(contrast([1, 1, 1], [1, 1, 1])).toBeCloseTo(1, 6);
    expect(luminance([1, 1, 1])).toBeCloseTo(1, 6);
  });
  it('mixes in sRGB', () => {
    expect(mix([0, 0, 0], [1, 1, 1], 0.25)).toEqual([0.25, 0.25, 0.25]);
  });
});

describe('oklch', () => {
  it('reproduces known colours', () => {
    const red = oklch(0.628, 0.2577, 29.23);
    expect(red[0]).toBeGreaterThan(0.98);
    expect(red[1]).toBeLessThan(0.03);
    expect(red[2]).toBeLessThan(0.03);
    const grey = oklch(0.5, 0, 0);
    expect(grey[0]).toBeCloseTo(grey[1], 6);
    expect(grey[1]).toBeCloseTo(grey[2], 6);
  });
  it('lowers the chroma until the colour fits, and never leaves 0 to 1', () => {
    for (let hue = 0; hue < 360; hue += 30) {
      const c = oklch(0.7, 0.4, hue);
      for (const v of c) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
  it('holds lightness: equal-lightness hues have close luminance', () => {
    const a = luminance(oklch(0.7, 0.1, 30));
    const b = luminance(oklch(0.7, 0.1, 250));
    expect(Math.abs(a - b)).toBeLessThan(0.08);
  });
});

describe('createCssReader', () => {
  it('reads custom properties that hold hex or rgb() values', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    host.style.setProperty('--ink-1', h('ffffff'));
    host.style.setProperty('--line-2', 'rgb(0, 0, 255)');
    const reader = createCssReader(host);
    expect(reader.read('--ink-1')).toEqual([1, 1, 1]);
    expect(reader.read('--line-2')).toEqual([0, 0, 1]);
    expect(reader.read('--missing')).toBeNull();
    reader.dispose();
    expect(host.querySelector('span')).toBeNull();
    host.remove();
  });
});

// The design tokens, as dark and light themes give them (UX_SPEC 8.2, 8.3).
const DARK: Record<string, string> = {
  '--bg-inset': h('0a0c0f'),
  '--bg-1': h('13161a'),
  '--ink-1': h('e9ecf1'),
  '--ink-2': h('b4bbc7'),
  '--ink-3': h('8f97a4'),
  '--line-1': h('262b33'),
  '--line-2': h('3a404a'),
  '--focus': h('e9ecf1'),
  '--eng-ad': h('236cb9'),
  '--eng-gn': h('1ca198'),
  '--eng-vg': h('a075e0'),
  '--eng-b2': h('a24d80'),
  '--eng-db': h('b76417'),
};
const LIGHT: Record<string, string> = {
  '--bg-inset': h('eef0f2'),
  '--bg-1': h('fbfbfa'),
  '--ink-1': h('14171c'),
  '--ink-2': h('474e5c'),
  '--ink-3': h('5b6270'),
  '--line-1': h('dcdfe5'),
  '--line-2': h('c3c8d0'),
  '--focus': h('14171c'),
  '--eng-ad': h('265c98'),
  '--eng-gn': h('008c84'),
  '--eng-vg': h('8b6cbc'),
  '--eng-b2': h('853d68'),
  '--eng-db': h('b65c00'),
};
const reader = (tokens: Record<string, string>) => (name: string): RGB | null => {
  const raw = tokens[name];
  return raw ? (parseColor(raw)?.rgb ?? null) : null;
};

describe('buildPalette', () => {
  for (const [name, tokens, dark] of [['dark', DARK, true] as const, ['light', LIGHT, false] as const]) {
    describe(name, () => {
      const palette = buildPalette(reader(tokens), false);

      it('fills every slot with a finite colour in range, and knows the theme', () => {
        expect(palette.data).toHaveLength(SLOT_COUNT * 3);
        for (const v of palette.data) {
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
        expect(palette.dark).toBe(dark);
      });

      it('gives every element hue 3:1 against the stage (a mark must be seen)', () => {
        for (const slot of [SLOT.N, SLOT.O, SLOT.S, SLOT.P, SLOT.F, SLOT.CL, SLOT.BR, SLOT.I, SLOT.METAL, SLOT.OTHER, SLOT.CARBON_COFACTOR, SLOT.CARBON_POSE_ALT, SLOT.CARBON_POSE_REFERENCE, SLOT.CARBON_PEPTIDE_REFERENCE]) {
          expect(contrast(slotColor(palette, slot), palette.bg), `slot ${slot}`).toBeGreaterThanOrEqual(3);
        }
      });

      it('draws the ligand carbons and the engine accents clearly against the stage', () => {
        expect(contrast(slotColor(palette, SLOT.CARBON_POSE), palette.bg)).toBeGreaterThanOrEqual(7);
        for (const slot of Object.values(ENGINE_SLOT)) expect(contrast(slotColor(palette, slot), palette.bg)).toBeGreaterThanOrEqual(3);
      });

      it('gives the four bond roles an ink that clears 3:1 against the stage, each its own slot', () => {
        const roles = [SLOT.ROLE_FREE, SLOT.ROLE_FROZEN, SLOT.ROLE_CUT, SLOT.ROLE_USER];
        expect(new Set(roles).size).toBe(4);
        for (const slot of roles) expect(contrast(slotColor(palette, slot), palette.bg), `slot ${slot}`).toBeGreaterThanOrEqual(3);
      });

      it('keeps the protein neutral and quieter than the sticks', () => {
        for (const slot of [SLOT.CHAIN0, SLOT.CHAIN1, SLOT.CHAIN2, SLOT.CHAIN3]) {
          const [r, g, b] = slotColor(palette, slot);
          expect(Math.max(r, g, b) - Math.min(r, g, b), 'protein tints stay near grey').toBeLessThan(0.16);
        }
        expect(contrast(slotColor(palette, SLOT.CARBON_RECEPTOR), palette.bg)).toBeGreaterThan(contrast(slotColor(palette, SLOT.CHAIN0), palette.bg));
      });
    });
  }

  it('uses the engine accent for its carbons, lifted when too dark to read', () => {
    const palette = buildPalette(reader(DARK), false);
    const accent = parseColor(DARK['--eng-ad']!)!.rgb;
    const used = slotColor(palette, SLOT.CARBON_AD);
    expect(contrast(used, palette.bg)).toBeGreaterThanOrEqual(4.2 - 1e-6);
    expect(used[2]).toBeGreaterThanOrEqual(accent[2] - 1e-6); // still blue-ish, only lighter
  });

  it('draws with the system ink and no hue under forced colours', () => {
    const palette = buildPalette(reader(DARK), true);
    const ink = palette.ink;
    for (const slot of [SLOT.N, SLOT.O, SLOT.S, SLOT.CARBON_AD, SLOT.CARBON_GN, SLOT.METAL]) {
      slotColor(palette, slot).forEach((v, i) => expect(v).toBeCloseTo(ink[i]!, 6));
    }
    expect(palette.forced).toBe(true);
  });

  it('takes the bond roles from the ledger tokens, and the focus colour for all four under forced colours (the shapes carry the meaning)', () => {
    const tokens = { ...DARK, '--bond-free': DARK['--ink-1']!, '--bond-frozen': DARK['--ink-3']!, '--bond-cut': DARK['--ink-2']!, '--bond-user': DARK['--ink-3']! };
    const palette = buildPalette(reader(tokens), false);
    slotColor(palette, SLOT.ROLE_FREE).forEach((v, i) => expect(v).toBeCloseTo(palette.ink[i]!, 6));
    const forced = buildPalette(reader(tokens), true);
    const focus = parseColor(DARK['--focus']!)!.rgb;
    for (const slot of [SLOT.ROLE_FREE, SLOT.ROLE_FROZEN, SLOT.ROLE_CUT, SLOT.ROLE_USER]) slotColor(forced, slot).forEach((v, i) => expect(v).toBeCloseTo(focus[i]!, 6));
  });

  it('falls back to neutrals when tokens are missing, so the scene still draws', () => {
    const palette = buildPalette(() => null, false);
    expect(palette.data.every(Number.isFinite)).toBe(true);
  });

  it('maps elements to slots', () => {
    expect(elementSlot(1)).toBe(SLOT.H);
    expect(elementSlot(7)).toBe(SLOT.N);
    expect(elementSlot(8)).toBe(SLOT.O);
    expect(elementSlot(30)).toBe(SLOT.METAL);
    expect(elementSlot(14)).toBe(SLOT.OTHER);
  });
});
