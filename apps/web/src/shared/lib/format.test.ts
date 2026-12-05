import { describe, expect, it } from 'vitest';
import {
  ANGSTROM,
  MINUS,
  NBSP,
  formatBox,
  formatBytes,
  formatCount,
  formatDuration,
  formatDurationRange,
  formatEnergy,
  formatHash,
  formatKi,
  formatKiBounds,
  formatKiRange,
  formatPercent,
  formatProbability,
  formatRelative,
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
