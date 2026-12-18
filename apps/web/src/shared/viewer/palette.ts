// The scene's colours. Every instance carries a palette slot, never a colour, so a change of theme is one uniform upload
// and no geometry is rebuilt. The slots are filled from the design tokens (UX_SPEC 8.2, 8.3): protein chains get neutral
// tints only (4.1), a pose's carbons take the accent of the engine that made it (6.5), and the hetero atoms take
// hues of a fixed OKLCH lightness per theme so every one of them clears 3:1 against the stage.
import { contrast, luminance, mix, oklch, type CssReader, type RGB } from './color';
import { isMetal } from './elements';
import { RAMP_FIRST_SLOT, RAMP_STEPS } from './ramp';

export { RAMP_STEPS, rampSlot } from './ramp';

export const SLOT = {
  BG: 0,
  INK: 1,
  INK2: 2,
  INK3: 3,
  LINE: 4,
  FOCUS: 5,
  BOX: 6,
  SELECT: 7,
  DOT: 8,
  CHAIN0: 9,
  CHAIN1: 10,
  CHAIN2: 11,
  CHAIN3: 12,
  CARBON_RECEPTOR: 13,
  CARBON_COFACTOR: 14,
  CARBON_POSE: 15, // generic; the five engines follow in the order of ENGINE_SLOT_ORDER
  CARBON_AD: 16,
  CARBON_GN: 17,
  CARBON_VG: 18,
  CARBON_B2: 19,
  CARBON_DB: 20,
  H: 21,
  N: 22,
  O: 23,
  S: 24,
  P: 25,
  F: 26,
  CL: 27,
  BR: 28,
  I: 29,
  METAL: 30,
  OTHER: 31,
  CARBON_POSE_ALT: 32,
  GRID: 33,
  GRID_MAJOR: 34,
  // The audit's bond roles drawn on a pose: the 2D ledger's neutral inks, so shape (not hue) says which is which.
  ROLE_FREE: 35,
  ROLE_FROZEN: 36,
  ROLE_CUT: 37,
  ROLE_USER: 38,
  // A protein that rides on a pose (a model's own, induced-fit): a thin dashed trace in a quiet ink of its own.
  INDUCED: 39,
  CARBON_POSE_REFERENCE: 40,
  CARBON_PEPTIDE_REFERENCE: 41,
  // A magnitude drawn on the backbone (the fluctuation of each residue): RAMP_STEPS slots from the quiet end to the loud end.
  RAMP0: RAMP_FIRST_SLOT,
} as const;

export const SLOT_COUNT = SLOT.RAMP0 + RAMP_STEPS;


export const ENGINE_SLOT: Record<string, number> = {
  ad: SLOT.CARBON_AD,
  gn: SLOT.CARBON_GN,
  vg: SLOT.CARBON_VG,
  b2: SLOT.CARBON_B2,
  db: SLOT.CARBON_DB,
};

const HETERO_HUE: Record<number, [keyof typeof SLOT, number]> = {
  7: ['N', 258],
  8: ['O', 27],
  15: ['P', 58],
  16: ['S', 98],
  9: ['F', 150],
  17: ['CL', 142],
  35: ['BR', 38],
  53: ['I', 322],
};

/** The slot of a non-carbon element. Carbon is chosen by the caller (it depends on whose atom it is). */
export function elementSlot(z: number): number {
  if (z === 1) return SLOT.H;
  const hetero = HETERO_HUE[z];
  if (hetero) return SLOT[hetero[0]];
  if (isMetal(z)) return SLOT.METAL;
  return SLOT.OTHER;
}

export interface Palette {
  /** SLOT_COUNT rgb triples, ready for a `uniform vec3[]`. */
  data: Float32Array;
  bg: RGB;
  ink: RGB;
  dark: boolean;
  forced: boolean;
  /** How much of the far end of the scene fades to the background, 0 to 1. */
  fog: number;
  /** How strongly the silhouettes are edged with ink. */
  rim: number;
  ambient: number;
}

const FALLBACK = {
  bg: [0.04, 0.05, 0.06] as RGB,
  ink: [0.9, 0.92, 0.95] as RGB,
  ink2: [0.7, 0.73, 0.78] as RGB,
  ink3: [0.55, 0.59, 0.64] as RGB,
  line: [0.23, 0.25, 0.29] as RGB,
};

/** Hex-free: the tokens are read by name; a missing one falls back to a neutral so the scene still draws. */
export function buildPalette(read: CssReader['read'], forced: boolean, readAlpha: CssReader['readAlpha'] = () => null): Palette {
  const bg = read('--bg-inset') ?? read('--bg-1') ?? FALLBACK.bg;
  const ink = read('--ink-1') ?? FALLBACK.ink;
  const ink2 = read('--ink-2') ?? FALLBACK.ink2;
  const ink3 = read('--ink-3') ?? FALLBACK.ink3;
  const line = read('--line-2') ?? FALLBACK.line;
  const focus = read('--focus') ?? ink;
  const dark = luminance(bg) < 0.25;
  const data = new Float32Array(SLOT_COUNT * 3);
  const put = (slot: number, c: RGB) => {
    data[3 * slot] = c[0];
    data[3 * slot + 1] = c[1];
    data[3 * slot + 2] = c[2];
  };

  // Hetero atoms: hues at one lightness per theme, so they read as a set and each clears 3:1 on the stage.
  const lightness = dark ? 0.78 : 0.5;
  const chroma = dark ? 0.14 : 0.16;
  const tint = (hue: number, c = chroma): RGB => (forced ? ink : oklch(lightness, c, hue));

  put(SLOT.BG, bg);
  put(SLOT.INK, ink);
  put(SLOT.INK2, ink2);
  put(SLOT.INK3, ink3);
  put(SLOT.LINE, line);
  put(SLOT.FOCUS, focus);
  // The graticule: the hairline tokens of the stage, blended over the background (they are translucent), else the line colour.
  const hairline = (name: string, fallback: number): RGB => {
    const token = readAlpha(name);
    return token ? mix(bg, token.rgb, token.alpha) : mix(bg, read('--line-1') ?? line, fallback);
  };
  put(SLOT.GRID, hairline('--grid-minor', 0.5));
  put(SLOT.GRID_MAJOR, hairline('--grid-major', 0.8));
  put(SLOT.BOX, forced ? focus : mix(ink, bg, dark ? 0.18 : 0.12));
  put(SLOT.SELECT, forced ? focus : tint(85, 0.16));
  put(SLOT.DOT, forced ? ink3 : mix(ink3, bg, 0.25));
  // The backbone recedes: dimmer than the sticks and the ligand, which are what the person is looking at.
  put(SLOT.CHAIN0, forced ? ink2 : mix(ink2, bg, dark ? 0.4 : 0.3));
  put(SLOT.CHAIN1, forced ? ink3 : mix(ink3, bg, dark ? 0.2 : 0.15));
  put(SLOT.CHAIN2, forced ? ink2 : oklch(dark ? 0.62 : 0.6, 0.03, 245));
  put(SLOT.CHAIN3, forced ? ink3 : oklch(dark ? 0.6 : 0.62, 0.03, 55));
  put(SLOT.CARBON_RECEPTOR, forced ? ink2 : mix(ink2, bg, 0.08));
  put(SLOT.CARBON_COFACTOR, forced ? ink2 : oklch(dark ? 0.76 : 0.52, 0.075, 78));
  put(SLOT.CARBON_POSE, ink);
  put(SLOT.CARBON_POSE_ALT, forced ? ink2 : oklch(lightness, 0.11, 195));
  put(SLOT.CARBON_POSE_REFERENCE, forced ? ink2 : oklch(lightness, 0.14, 58));
  put(SLOT.CARBON_PEPTIDE_REFERENCE, forced ? ink2 : oklch(lightness, 0.13, 320));

  // Engine accents come from the engine tokens. Where one is too dark to read on the stage it is lifted toward ink.
  for (const [key, slot] of Object.entries(ENGINE_SLOT)) {
    const accent = read(`--eng-${key}`);
    if (!accent || forced) {
      put(slot, ink);
      continue;
    }
    let colour = accent;
    for (let i = 0; i < 6 && contrast(colour, bg) < 4.2; i += 1) colour = mix(colour, ink, 0.18);
    put(slot, colour);
  }

  // Bond roles: the ledger's own tokens (neutral inks), lifted toward ink where one would not clear 3:1 against the stage. Under
  // forced colours every role takes the focus colour and the shapes alone carry the meaning.
  const roleInk = (token: string, fallback: RGB): RGB => {
    let colour = read(token) ?? fallback;
    for (let i = 0; i < 6 && contrast(colour, bg) < 3.2; i += 1) colour = mix(colour, ink, 0.18);
    return forced ? focus : colour;
  };
  put(SLOT.ROLE_FREE, roleInk('--bond-free', ink));
  put(SLOT.ROLE_FROZEN, roleInk('--bond-frozen', ink3));
  put(SLOT.ROLE_CUT, roleInk('--bond-cut', ink2));
  put(SLOT.ROLE_USER, roleInk('--bond-user', ink3));

  put(SLOT.INDUCED, forced ? ink2 : oklch(dark ? 0.7 : 0.55, 0.05, 330));
  // The magnitude ramp is the tokens' sequential blues, ordered so the loud end is always the one that stands out from the stage: the lightest on a dark stage,
  // the darkest on a light one. Where a step would not clear 3:1 against the stage it is lifted toward ink. Under forced colours it is a ramp of greys.
  const light = [1, 2, 3, 4, 5, 6, 7].map((n) => read(`--seq-${n}`) ?? mix(ink3, bg, n / 8));
  const quietToLoud = dark ? [...light].reverse() : light;
  let quieter = 0;
  for (let k = 0; k < RAMP_STEPS; k += 1) {
    const at = (k / (RAMP_STEPS - 1)) * (quietToLoud.length - 1);
    const lo = Math.floor(at);
    const hi = Math.min(quietToLoud.length - 1, lo + 1);
    let colour = forced ? mix(ink3, ink, k / (RAMP_STEPS - 1)) : mix(quietToLoud[lo]!, quietToLoud[hi]!, at - lo);
    // Lifted in small steps, and never to less than the step before it, so the ramp keeps getting louder from end to end.
    const floor = Math.max(3.1, quieter);
    for (let i = 0; i < 40 && !forced && contrast(colour, bg) < floor; i += 1) colour = mix(colour, ink, 0.05);
    quieter = contrast(colour, bg);
    put(SLOT.RAMP0 + k, colour);
  }
  put(SLOT.H, forced ? ink2 : mix(ink2, bg, 0.05));
  for (const [name, hue] of Object.values(HETERO_HUE)) put(SLOT[name], tint(hue));
  put(SLOT.METAL, forced ? ink : oklch(dark ? 0.8 : 0.48, 0.035, 225));
  put(SLOT.OTHER, forced ? ink : oklch(dark ? 0.76 : 0.5, 0.06, 300));

  return { data, bg, ink, dark, forced, fog: forced ? 0.35 : dark ? 0.62 : 0.5, rim: dark ? 0.2 : 0.32, ambient: dark ? 0.42 : 0.5 };
}

export function slotColor(palette: Palette, slot: number): RGB {
  return [palette.data[3 * slot]!, palette.data[3 * slot + 1]!, palette.data[3 * slot + 2]!];
}
