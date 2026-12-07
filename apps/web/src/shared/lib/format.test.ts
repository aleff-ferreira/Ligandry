import { describe, expect, it } from 'vitest';
import {
  ANGSTROM,
  MINUS,
  NBSP,
  formatBox,
  formatBytes,
  formatCount,
  formatDecimal,
  formatDistance,
  formatDuration,
  formatDurationRange,
  formatEnergy,
  formatHash,
  formatInteger,
  formatKi,
  formatKiBounds,
  formatKiRange,
  formatPercent,
  formatProbability,
  formatRange,
  formatRelative,
  formatSignificant,
  formatTorsionalTerm,
  kiToNanomolar,
} from './format';

describe('format (UX_SPEC 8.11)', () => {
  it('prints energies with U+2212, one decimal in tables and two in popovers, with a non-breaking unit', () => {
    expect(formatEnergy(-7.14).text).toBe(`${MINUS}7.1${NBSP}kcal/mol`);
    expect(formatEnergy(-7.14, 'popover').number).toBe(`${MINUS}7.14`);
    expect(formatEnergy(0).text).toBe(`0.0${NBSP}kcal/mol`);
  });
  it('groups counts', () => {
    expect(formatCount(1204)).toBe('1,204');
    expect(formatCount(100000)).toBe('100,000');
  });
  it('prints Ki as a range with two significant digits and a unit per number', () => {
    expect(formatKiRange(6200, 210, 180000)).toBe(`about 6.2${NBSP}µM (210${NBSP}nM to 180${NBSP}µM)`);
  });
  it('rounds a docking-derived Ki to two significant digits and lets the rounded number pick the unit', () => {
    expect(formatKi(696.22).text).toBe(`700${NBSP}nM`);
    expect(formatKi(6200).text).toBe(`6.2${NBSP}µM`);
    expect(formatKi(999.6).text).toBe(`1${NBSP}µM`);
    expect(formatKi(999600).text).toBe(`1${NBSP}mM`);
    expect(formatKi(0.35).text).toBe(`0.35${NBSP}nM`);
    expect(formatKi(Number.NaN).unit).toBe('nM');
  });
  it('prints the two ends of a Ki range without the middle', () => {
    expect(formatKiBounds(23.2, 20886)).toBe(`23${NBSP}nM to 21${NBSP}µM`);
  });
  it('reads a Ki in any concentration unit as nanomolar and refuses other units', () => {
    expect(kiToNanomolar(0.7, 'µM')).toBeCloseTo(700, 6);
    expect(kiToNanomolar(700, 'nM')).toBe(700);
    expect(kiToNanomolar(2, 'mM')).toBe(2e6);
    expect(kiToNanomolar(1e-6, 'M')).toBeCloseTo(1000, 6);
    expect(kiToNanomolar(5, 'kcal/mol')).toBeNull();
    expect(kiToNanomolar(Number.POSITIVE_INFINITY, 'nM')).toBeNull();
  });
  it('prints durations and ranges', () => {
    expect(formatDuration(41 * 60)).toBe(`41${NBSP}min`);
    expect(formatDuration(2 * 3600 + 5 * 60)).toBe(`2${NBSP}h 5${NBSP}min`);
    expect(formatDuration(200)).toBe(`3${NBSP}min 20${NBSP}s`);
    expect(formatDurationRange({ low: 28 * 60, high: 41 * 60 })).toBe(`28 to 41${NBSP}min`);
  });
  it('prints an em dash for a value that is no duration, never 0 s (F209)', () => {
    expect(formatDuration(0)).toBe(`0${NBSP}s`);
    for (const invalid of [Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(formatDuration(invalid)).toBe('—');
    }
  });
  it('prints the box in angstrom and points together', () => {
    expect(formatBox([30, 26.25, 26.25], [81, 71, 71], 0.375)).toBe(
      `30.00 × 26.25 × 26.25${NBSP}${ANGSTROM} (80 × 70 × 70 intervals = 81 × 71 × 71 points at 0.375${NBSP}${ANGSTROM})`,
    );
  });
  it('prints the torsional term with its factors', () => {
    expect(formatTorsionalTerm(4.18, 14, 0.2983)).toBe('+4.18 = 14 × 0.2983');
  });
  it('prints probabilities, percentages, bytes and hashes', () => {
    expect(formatProbability(0.8021922)).toBe('0.80');
    expect(formatPercent(0.38)).toBe('38%');
    expect(formatBytes(371 * 1024 ** 2)).toBe(`371${NBSP}MB`);
    expect(formatBytes(444 * 1024 ** 3)).toBe(`444${NBSP}GB`);
    expect(formatHash('a3f9c2e1b7')).toBe('a3f9c2');
    expect(formatHash(null)).toBe('');
    expect(formatHash(undefined)).toBe('');
  });
  it('prints relative times', () => {
    const now = Date.parse('2026-10-14T12:04:00Z');
    expect(formatRelative('2026-10-14T12:02:00Z', now)).toBe(`2${NBSP}min ago`);
    expect(formatRelative('2026-10-13T12:04:00Z', now)).toBe('yesterday');
  });
});

// F246. Intl prints a negative number that rounds to zero as -0.0, so a score of -0.04 kcal/mol read "−0.0 kcal/mol" in a table. A formatter that is
// handed NaN or Infinity printed "NaN%", "NaN" or "∞" on a progress label, in a score column, in a Ki.
describe('format: a number that rounds to zero has no sign', () => {
  it('prints 0.0, not −0.0, for -0.04 at one decimal, and keeps the sign where a digit remains', () => {
    expect(formatDecimal(-0.04, 1)).toBe('0.0');
    expect(formatDecimal(-0.04, 2)).toBe(`${MINUS}0.04`);
    expect(formatDecimal(-0.049, 1)).toBe('0.0');
    expect(formatDecimal(-0.05, 1)).toBe(`${MINUS}0.1`);
    expect(formatDecimal(-0, 1)).toBe('0.0');
    expect(formatDecimal(-0.0004, 3)).toBe('0.000');
    expect(formatDecimal(-0.4, 0)).toBe('0');
    expect(formatDecimal(-1.04, 1)).toBe(`${MINUS}1.0`);
    expect(formatDecimal(-0.04, 1, true)).toBe('0.0');
  });
  it('does the same for counts, integers and the quantities built on them', () => {
    expect(formatCount(-0.4)).toBe('0');
    expect(formatCount(-1204)).toBe(`${MINUS}1,204`);
    expect(formatInteger(-0.4)).toBe('0');
    expect(formatInteger(-12)).toBe(`${MINUS}12`);
    expect(formatEnergy(-0.04).text).toBe(`0.0${NBSP}kcal/mol`);
    expect(formatEnergy(-0.04, 'popover').text).toBe(`${MINUS}0.04${NBSP}kcal/mol`);
    expect(formatDistance(-0.01).number).toBe('0.0');
    expect(formatRange({ low: -0.04, high: 0.04 })).toBe('0 to 0');
  });
  it('leaves significant digits alone: a small number keeps its sign', () => {
    expect(formatSignificant(-0.0001)).toBe(`${MINUS}0.0001`);
    expect(formatSignificant(-0.04)).toBe(`${MINUS}0.04`);
  });
  it('prints the torsional term with a sign only when a digit remains', () => {
    expect(formatTorsionalTerm(-0.001, 14, 0.2983)).toBe('0.00 = 14 × 0.2983');
    expect(formatTorsionalTerm(0.004, 14, 0.2983)).toBe('0.00 = 14 × 0.2983');
    expect(formatTorsionalTerm(0, 14, 0.2983)).toBe('0.00 = 14 × 0.2983');
    expect(formatTorsionalTerm(-4.18, 14, 0.2983)).toBe(`${MINUS}4.18 = 14 × 0.2983`);
    expect(formatTorsionalTerm(0.01, 14, 0.2983)).toBe('+0.01 = 14 × 0.2983');
  });
});

describe('format: a number that is not a number', () => {
  const NONE = '—';
  it('prints a dash, never NaN or an infinity, wherever a number is formatted', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(formatDecimal(bad, 2)).toBe(NONE);
      expect(formatSignificant(bad)).toBe(NONE);
      expect(formatCount(bad)).toBe(NONE);
      expect(formatInteger(bad)).toBe(NONE);
      expect(formatPercent(bad)).toBe(NONE);
      expect(formatEnergy(bad).text).toBe(NONE);
      expect(formatDistance(bad).text).toBe(NONE);
      expect(formatKi(bad).text).toBe(NONE);
      expect(formatTorsionalTerm(bad, 14, 0.2983)).toBe(NONE);
    }
    expect(formatKi(Number.NaN).unit).toBe('nM');
  });
  it('still prints the numbers around the edge', () => {
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(1)).toBe('100%');
    expect(formatPercent(1.7)).toBe('100%');
    expect(formatPercent(-0.2)).toBe('0%');
    expect(formatCount(0)).toBe('0');
    expect(formatKi(0).text).toBe(`0${NBSP}nM`);
  });
});

describe('format: Ki above a millimolar', () => {
  it('goes on to molar instead of printing 1000 mM', () => {
    expect(formatKi(1e9).text).toBe(`1${NBSP}M`);
    expect(formatKi(1.5e9).text).toBe(`1.5${NBSP}M`);
    expect(formatKi(1.5e12).text).toBe(`1500${NBSP}M`);
    expect(formatKi(999.6e6).text).toBe(`1${NBSP}M`);
    // Two significant digits: 995 mM is 1000 mM and so 1 M, as 999.6 nM is 1 µM; 994 mM is 990 mM.
    expect(formatKi(995e6).text).toBe(`1${NBSP}M`);
    expect(formatKi(994e6).text).toBe(`990${NBSP}mM`);
    expect(formatKi(994e6).unit).toBe('mM');
    expect(formatKi(1e9).unit).toBe('M');
  });
  it('keeps the units below it, with the rounded number picking the unit', () => {
    expect(formatKi(999.4).text).toBe(`1${NBSP}µM`);
    expect(formatKi(949).text).toBe(`950${NBSP}nM`);
    expect(formatKi(999.4e3).text).toBe(`1${NBSP}mM`);
    expect(formatKi(1e6).text).toBe(`1${NBSP}mM`);
  });
  it('reads and writes a Ki in molar', () => {
    expect(kiToNanomolar(1, 'M')).toBe(1e9);
    expect(formatKiBounds(1e3, 2e9)).toBe(`1${NBSP}µM to 2${NBSP}M`);
  });
});

describe('format: bytes chosen on the rounded number', () => {
  it('does not print 1024 of a unit, nor 10.0 where whole numbers begin', () => {
    expect(formatBytes(1023)).toBe(`1,023${NBSP}bytes`);
    expect(formatBytes(1024)).toBe(`1${NBSP}KB`);
    expect(formatBytes(1024 ** 2 - 1)).toBe(`1.0${NBSP}MB`);
    expect(formatBytes(1024 ** 2)).toBe(`1.0${NBSP}MB`);
    expect(formatBytes(1023.6 * 1024)).toBe(`1.0${NBSP}MB`);
    expect(formatBytes(1023.4 * 1024)).toBe(`1023${NBSP}KB`);
    expect(formatBytes(10 * 1024 ** 2 - 1)).toBe(`10${NBSP}MB`);
    expect(formatBytes(10 * 1024 ** 2)).toBe(`10${NBSP}MB`);
    expect(formatBytes(1024 ** 3 - 1)).toBe(`1.0${NBSP}GB`);
    expect(formatBytes(1023.4 * 1024 ** 2)).toBe(`1023${NBSP}MB`);
    expect(formatBytes(1024 ** 3)).toBe(`1.0${NBSP}GB`);
    expect(formatBytes(10 * 1024 ** 3 - 1)).toBe(`10${NBSP}GB`);
    expect(formatBytes(10 * 1024 ** 3)).toBe(`10${NBSP}GB`);
    expect(formatBytes(444 * 1024 ** 3)).toBe(`444${NBSP}GB`);
    expect(formatBytes(1500 * 1024 ** 3)).toBe(`1500${NBSP}GB`);
  });
  it('guards what it was guarding', () => {
    expect(formatBytes(Number.NaN)).toBe(`0${NBSP}bytes`);
    expect(formatBytes(-5)).toBe(`0${NBSP}bytes`);
    expect(formatDuration(Number.NaN)).toBe('—'); // no duration is not 0 s (F209, above)
  });
});
