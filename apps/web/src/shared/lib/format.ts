// The one number-format module (UX_SPEC 8.11). Lint forbids toFixed and Intl elsewhere (HT02).
// Rules: U+2212 minus, grouped counts, units non-breaking, no more precision than the stated uncertainty, Ki as a range.
import type { Range } from '../../entities/units';

export const MINUS = '−';
export const NBSP = ' ';
export const TIMES = '×';
export const ANGSTROM = 'Å';
export const APPROX = '≈';

const LOCALE = 'en-US';
const cache = new Map<string, Intl.NumberFormat>();
function nf(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(options);
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, options);
    cache.set(key, f);
  }
  return f;
}
const minus = (s: string) => s.replace(/-/g, MINUS);

export interface Quantity {
  number: string;
  unit: string;
  text: string;
}

/** A number with a fixed number of decimals; the minus sign is U+2212. */
export function formatDecimal(value: number, decimals: number, grouping = false): string {
  return minus(nf({ minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouping }).format(value));
}

/** A number with `digits` significant digits (Ki ranges). */
export function formatSignificant(value: number, digits = 2): string {
  return minus(nf({ maximumSignificantDigits: digits, useGrouping: false }).format(value));
}

/** Grouped integer count: 1,204. */
export function formatCount(value: number): string {
  return minus(nf({ maximumFractionDigits: 0, useGrouping: true }).format(value));
}

/** Keep a unit next to its quantity unless the label already spells it out. */
export function additionalUnit(label: string, unit?: string | null): string {
  if (!unit) return '';
  const name = label.toLowerCase().trim();
  const suffix = unit.toLowerCase().trim();
  return name === suffix || name.endsWith(' ' + suffix) || name.endsWith('(' + suffix + ')') ? '' : unit;
}

/** A number plus a non-breaking unit; the unit is returned separately so it can wear a lighter weight. */
export function formatQuantity(value: number, unit: string, decimals: number): Quantity {
  const number = formatDecimal(value, decimals);
  return { number, unit, text: unit ? `${number}${NBSP}${unit}` : number };
}

/** Energy and Vina-style scores: 1 decimal in tables, 2 in popovers. */
export function formatEnergy(value: number, where: 'table' | 'popover' = 'table'): Quantity {
  return formatQuantity(value, 'kcal/mol', where === 'table' ? 1 : 2);
}

/** The torsional term with its factors: `+4.18 = 14 × 0.2983`. */
export function formatTorsionalTerm(total: number, freeBonds: number, perBond: number): string {
  const sign = total > 0 ? '+' : total < 0 ? MINUS : '';
  return `${sign}${formatDecimal(Math.abs(total), 2)} = ${formatCount(freeBonds)} ${TIMES} ${formatDecimal(perBond, 4)}`;
}

/** CNNscore and probabilities: 2 decimals in tables, 3 in popovers. */
export function formatProbability(value: number, where: 'table' | 'popover' = 'table'): string {
  return formatDecimal(value, where === 'table' ? 2 : 3);
}

/** CNNaffinity, pKd, log10 IC50: 2 decimals in tables, 3 in popovers. */
export function formatAffinity(value: number, where: 'table' | 'popover' = 'table'): string {
  return formatDecimal(value, where === 'table' ? 2 : 3);
}

/** RMSD and distances: 1 decimal Å in tables, 2 in popovers. */
export function formatDistance(value: number, where: 'table' | 'popover' = 'table'): Quantity {
  return formatQuantity(value, ANGSTROM, where === 'table' ? 1 : 2);
}

/** Box: 2 decimals Å, always with intervals and points (4.2): `30.00 × 26.25 × 26.25 Å (80 × 70 × 70 intervals = 81 × 71 × 71 points at 0.375 Å)`. */
export function formatBox(size: [number, number, number], points: [number, number, number], spacing: number): string {
  const dims = size.map((s) => formatDecimal(s, 2)).join(` ${TIMES} `);
  const intervals = points.map((p) => formatCount(p - 1)).join(` ${TIMES} `);
  const pts = points.map((p) => formatCount(p)).join(` ${TIMES} `);
  return `${dims}${NBSP}${ANGSTROM} (${intervals} intervals = ${pts} points at ${formatDecimal(spacing, 3)}${NBSP}${ANGSTROM})`;
}

export function formatCoordinates(xyz: [number, number, number], decimals = 2): string {
  return xyz.map((v) => formatDecimal(v, decimals)).join(', ');
}

/** Ki in nanomolar as a range (8.11): `about 6.2 µM (0.21 µM to 180 µM)`; unit chosen per number to stay within 1 to 999. */
function kiPart(nM: number): string {
  return formatKi(nM).text;
}

/** A Ki the server may send in nM, µM, mM or M, as nanomolar; null when the unit is not a concentration. */
export function kiToNanomolar(value: number, unit: string | null | undefined): number | null {
  if (!Number.isFinite(value)) return null;
  switch ((unit ?? 'nM').trim()) {
    case 'nM':
      return value;
    case 'µM':
    case 'uM':
      return value * 1e3;
    case 'mM':
      return value * 1e6;
    case 'M':
      return value * 1e9;
    default:
      return null;
  }
}

/**
 * A docking-derived Ki with two significant digits and a unit chosen per number (`700 nM`, `1.2 µM`). A docking score carries a
 * few kcal/mol of error, so a third digit would claim a precision the number does not have (8.11). The rounded number picks the
 * unit, so 999.6 nM reads `1 µM`, never `1000 nM`.
 */
export function formatKi(nM: number): Quantity {
  if (!Number.isFinite(nM) || nM <= 0) {
    const number = formatSignificant(nM);
    return { number, unit: 'nM', text: `${number}${NBSP}nM` };
  }
  let scaled = nM;
  let unit = 'nM';
  if (Number(formatSignificant(scaled)) >= 1000) {
    scaled /= 1000;
    unit = 'µM';
    if (Number(formatSignificant(scaled)) >= 1000) {
      scaled /= 1000;
      unit = 'mM';
    }
  }
  const number = formatSignificant(scaled);
  return { number, unit, text: `${number}${NBSP}${unit}` };
}

export function formatKiRange(mid_nM: number, low_nM: number, high_nM: number): string {
  return `about ${kiPart(mid_nM)} (${kiPart(low_nM)} to ${kiPart(high_nM)})`;
}

/** The two ends of a Ki range, without the middle: `23 nM to 21 µM`. */
export function formatKiBounds(low_nM: number, high_nM: number): string {
  return `${kiPart(low_nM)} to ${kiPart(high_nM)}`;
}

/** Durations: `41 min`, `2 h 5 min`, `12 s`, `3 min 20 s`; sub-minute values keep seconds. A value that is no duration (missing, not a number, negative) is an em dash, never `0 s`. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.round(seconds);
  if (s < 60) return `${s}${NBSP}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  if (h > 0) return m > 0 ? `${h}${NBSP}h ${m}${NBSP}min` : `${h}${NBSP}h`;
  if (s < 600 && rest > 0) return `${m}${NBSP}min ${rest}${NBSP}s`;
  return `${m}${NBSP}min`;
}

/** Elapsed time for working states: `3 min 20 s`, `12 s`, `2 h 5 min`. */
export function formatElapsed(seconds: number): string {
  return formatDuration(seconds);
}

/** A duration range: `28 to 41 min` when both share a unit, else both in full. */
export function formatDurationRange(range: Range): string {
  const a = formatDuration(range.low);
  const b = formatDuration(range.high);
  const unitA = a.slice(a.lastIndexOf(NBSP) + 1);
  const unitB = b.slice(b.lastIndexOf(NBSP) + 1);
  if (unitA === unitB && !a.includes(' ') && !b.includes(' ')) return `${a.slice(0, a.lastIndexOf(NBSP))} to ${b}`;
  return `${a} to ${b}`;
}

/** Sizes in bytes: `371 MB`, `3.1 GB`, `444 GB`, `39 MB`. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) bytes = 0;
  const GB = 1024 ** 3;
  const MB = 1024 ** 2;
  const KB = 1024;
  if (bytes >= 10 * GB) return `${formatDecimal(bytes / GB, 0)}${NBSP}GB`;
  if (bytes >= GB) return `${formatDecimal(bytes / GB, 1)}${NBSP}GB`;
  if (bytes >= 10 * MB) return `${formatDecimal(bytes / MB, 0)}${NBSP}MB`;
  if (bytes >= MB) return `${formatDecimal(bytes / MB, 1)}${NBSP}MB`;
  if (bytes >= KB) return `${formatDecimal(bytes / KB, 0)}${NBSP}KB`;
  return `${formatCount(bytes)}${NBSP}bytes`;
}

export function formatMegabytes(mb: number): string {
  return formatBytes(mb * 1024 ** 2);
}

/** Rates: `5.2 MB/s`, `60 KB/s`. */
export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** Whole percent: `38%`. */
export function formatPercent(fraction: number, maximumDecimals = 0): string {
  const percent = Math.max(0, Math.min(1, fraction)) * 100;
  return nf({ maximumFractionDigits: maximumDecimals, useGrouping: false }).format(percent) + '%';
}

/** Short hashes are 6 hex characters; the full hash belongs in the popover. Never grouped. */
export function formatHash(hash: string | null | undefined, length = 6): string {
  return (hash ?? '').slice(0, length);
}

/** Seeds are printed as written, mono, never grouped. */
export function formatSeed(seed: number | string): string {
  return String(seed);
}

/** A whole-number range: `28 to 41`. */
export function formatRange(range: Range, decimals = 0): string {
  return `${formatDecimal(range.low, decimals)} to ${formatDecimal(range.high, decimals)}`;
}

const dateTime = () => new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });
const timeOnly = () => new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hour12: false });

/** The absolute time for `title` attributes and accessible descriptions (0.6). */
export function formatAbsolute(iso: string | number | Date): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dateTime().format(d);
}

/** `12:04` for status text such as `Draft saved 12:04`. */
export function formatClock(iso: string | number | Date): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : timeOnly().format(d);
}

/** Relative text (0.6): `just now`, `2 min ago`, `3 h ago`, `yesterday`, `4 days ago`; older dates fall back to the absolute form. */
export function formatRelative(iso: string | number | Date, now: number = Date.now()): string {
  const d = new Date(iso).getTime();
  if (Number.isNaN(d)) return '';
  const diff = Math.max(0, now - d);
  const s = Math.round(diff / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}${NBSP}min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}${NBSP}h ago`;
  const days = Math.round(h / 24);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return formatAbsolute(iso);
}

/** A list in words: `a, b and c`. */
export function formatList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Plain integer without grouping for identifiers (line numbers, ranks inside ids). */
export function formatInteger(value: number): string {
  return minus(nf({ maximumFractionDigits: 0, useGrouping: false }).format(value));
}
