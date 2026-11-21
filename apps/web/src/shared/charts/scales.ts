// Pure scale and tick helpers for the token-styled SVG charts (UX_SPEC 8.10). No React, no DOM: everything here is
// testable with plain numbers.

export interface LinearScale {
  (value: number): number;
  domain: readonly [number, number];
  range: readonly [number, number];
  /** The data value under a pixel coordinate (unclamped). */
  invert: (pixel: number) => number;
}

export const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

/** A linear map from a data domain to a pixel range. A zero-width domain maps everything to the middle of the range. */
export function linearScale(domain: readonly [number, number], range: readonly [number, number]): LinearScale {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  const scale = ((value: number) => (span === 0 ? (r0 + r1) / 2 : r0 + ((value - d0) / span) * (r1 - r0))) as LinearScale;
  scale.domain = domain;
  scale.range = range;
  scale.invert = (pixel: number) => (r1 === r0 ? d0 : d0 + ((pixel - r0) / (r1 - r0)) * span);
  return scale;
}

/** The step of a "nice" axis (1, 2, 2.5 or 5 times a power of ten) that gives about `count` intervals over `span`. */
export function niceStep(span: number, count: number): number {
  if (!(span > 0) || count < 1) return 1;
  const raw = span / count;
  const power = Math.floor(Math.log10(raw));
  const base = raw / 10 ** power;
  const mult = base < 1.5 ? 1 : base < 2.25 ? 2 : base < 3.5 ? 2.5 : base < 7.5 ? 5 : 10;
  return mult * 10 ** power;
}

/** Number of decimals needed to print multiples of `step` exactly (0.25 needs 2, 5 needs 0). */
export function stepDecimals(step: number): number {
  if (!(step > 0)) return 0;
  for (let d = 0; d <= 6; d++) {
    const scaled = step * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return d;
  }
  return 6;
}

/** Tick values inside [lo, hi] at a nice step, about `count` of them. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) return Number.isFinite(lo) ? [lo] : [];
  const step = niceStep(hi - lo, count);
  const first = Math.ceil(lo / step - 1e-9) * step;
  const out: number[] = [];
  const d = stepDecimals(step);
  const unit = 10 ** d;
  for (let v = first; v <= hi + step * 1e-9; v += step) out.push(Math.round(v * unit) / unit + 0);
  return out;
}

/** Whole-number ticks for a count axis from 0 to `max`: never 0.5 of a molecule. */
export function countTicks(max: number, count = 4): number[] {
  const top = Math.max(1, Math.round(max));
  const step = Math.max(1, Math.ceil(niceStep(top, count)));
  const out: number[] = [];
  for (let v = 0; v <= top; v += step) out.push(v);
  if (out[out.length - 1] !== top && top - (out[out.length - 1] as number) >= step * 0.6) out.push(top);
  return out;
}

/** Whole-number ticks inside [lo, hi] (ranks, counts): never 1.5 of a rank. */
export function integerTicks(lo: number, hi: number, count = 5): number[] {
  const first = Math.ceil(lo - 1e-9);
  const last = Math.floor(hi + 1e-9);
  if (last < first) return [Math.round((lo + hi) / 2)];
  const step = Math.max(1, Math.ceil(niceStep(last - first || 1, count)));
  const out: number[] = [];
  for (let v = Math.ceil(first / step) * step; v <= last; v += step) out.push(v + 0);
  return out.length > 0 ? out : [first];
}

/** A round upper bound for a count axis: 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100 and so on. */
export function niceCeil(value: number): number {
  if (!(value > 0)) return 1;
  if (value <= 6) return Math.ceil(value);
  const power = Math.floor(Math.log10(value));
  const base = value / 10 ** power;
  const mult = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => base <= m + 1e-9) ?? 10;
  return mult * 10 ** power;
}

/** Evenly thinned subset of `items` that has at most `max` entries and always keeps the first and the last. */
export function thin<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max || max < 2) return items.length <= max ? [...items] : items.slice(0, Math.max(1, max));
  const out: T[] = [];
  const stride = (items.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(items[Math.round(i * stride)] as T);
  return out;
}

/** A rectangle with only its top corners rounded (a bar standing on a baseline). */
export function roundedTopRect(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  if (rr === 0) return `M${x} ${y}h${w}v${h}h${-w}Z`;
  return `M${x} ${y + h}V${y + rr}a${rr} ${rr} 0 0 1 ${rr} ${-rr}h${w - 2 * rr}a${rr} ${rr} 0 0 1 ${rr} ${rr}V${y + h}Z`;
}
