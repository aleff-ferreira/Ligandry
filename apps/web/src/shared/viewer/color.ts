// Colour mathematics for the viewer: parsing whatever a custom property holds, OKLCH for hues of a chosen lightness,
// WCAG contrast, and a reader that resolves a CSS variable (hex, rgb(), a system colour such as CanvasText) to RGB.
// The scene is coloured from the design tokens at run time, never from literals, so it follows dark, light and forced colours.

/** sRGB, each channel 0 to 1, gamma encoded (what the canvas displays). */
export type RGB = [number, number, number];

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTION = /^(rgba?|color)\(\s*(?:srgb\s+)?([^)]*)\)$/i;

const channel = (token: string, scale: number): number | null => {
  const value = token.endsWith('%') ? (Number.parseFloat(token) / 100) * scale : Number.parseFloat(token);
  return Number.isFinite(value) ? value : null;
};

export interface ParsedColor {
  rgb: RGB;
  alpha: number;
}

/** Parses hex, `rgb()`, `rgba()` and `color(srgb ...)`. Returns null for anything else (a keyword, `color-mix`). */
export function parseColor(text: string): ParsedColor | null {
  const value = text.trim();
  if (/^transparent$/i.test(value)) return { rgb: [0, 0, 0], alpha: 0 };
  const hex = HEX.exec(value);
  if (hex) {
    let digits = hex[1]!;
    if (digits.length <= 4) digits = digits.split('').map((d) => d + d).join('');
    const n = (i: number) => Number.parseInt(digits.slice(i, i + 2), 16) / 255;
    return { rgb: [n(0), n(2), n(4)], alpha: digits.length === 8 ? n(6) : 1 };
  }
  const fn = FUNCTION.exec(value);
  if (!fn) return null;
  const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const scale = fn[1]!.toLowerCase() === 'color' ? 1 : 255;
  const r = channel(parts[0]!, scale);
  const g = channel(parts[1]!, scale);
  const b = channel(parts[2]!, scale);
  if (r === null || g === null || b === null) return null;
  const a = parts[3] === undefined ? 1 : channel(parts[3], 1);
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  return { rgb: [clamp01(r / scale), clamp01(g / scale), clamp01(b / scale)], alpha: a === null ? 1 : clamp01(a) };
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function luminance(c: RGB): number {
  return 0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2]);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

export function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function oklchLinear(l: number, c: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const l3 = l_ ** 3;
  const m3 = m_ ** 3;
  const s3 = s_ ** 3;
  return [4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3, -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3, -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3];
}

const inGamut = (rgb: [number, number, number]): boolean => rgb.every((v) => v >= -0.0005 && v <= 1.0005);

/** A colour of the given OKLCH lightness (0 to 1), chroma and hue (degrees); chroma is reduced until it fits in sRGB. */
export function oklch(l: number, c: number, hDeg: number): RGB {
  let chroma = c;
  let lin = oklchLinear(l, chroma, hDeg);
  for (let i = 0; i < 24 && !inGamut(lin); i += 1) {
    chroma *= 0.92;
    lin = oklchLinear(l, chroma, hDeg);
  }
  return [fromLinear(Math.min(1, Math.max(0, lin[0]))), fromLinear(Math.min(1, Math.max(0, lin[1]))), fromLinear(Math.min(1, Math.max(0, lin[2])))];
}

export interface CssReader {
  /** The colour a custom property (`--ink-1`) resolves to, or null when it is unset or not a colour. */
  read: (name: string) => RGB | null;
  /** The same with its alpha (a hairline token such as a grid line is translucent). */
  readAlpha: (name: string) => ParsedColor | null;
  dispose: () => void;
}

/**
 * Resolves custom properties against an element. A hex or rgb() value is parsed directly; anything else (a system colour
 * under forced colours, `color-mix`) goes through a probe element so the browser does the conversion.
 */
export function createCssReader(host: Element): CssReader {
  const doc = host.ownerDocument;
  const probe = doc.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.position = 'absolute';
  probe.style.width = '0';
  probe.style.height = '0';
  probe.style.visibility = 'hidden';
  probe.style.setProperty('forced-color-adjust', 'none');
  host.appendChild(probe);
  const view = doc.defaultView;
  const resolve = (name: string): ParsedColor | null => {
    if (!view) return null;
    const raw = view.getComputedStyle(host).getPropertyValue(name).trim();
    if (raw === '') return null;
    const direct = parseColor(raw);
    if (direct) return direct;
    probe.style.color = '';
    probe.style.color = raw;
    if (probe.style.color === '') return null;
    return parseColor(view.getComputedStyle(probe).color);
  };
  return {
    read: (name) => resolve(name)?.rgb ?? null,
    readAlpha: resolve,
    dispose() {
      probe.remove();
    },
  };
}
