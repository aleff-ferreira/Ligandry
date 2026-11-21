import { describe, expect, it } from 'vitest';
import { planFixtures as f } from '../plan';
import { normalizeSchema } from './schema';
import { rangeField } from './useCheckedNumber';
import { checkNumber } from './validate';

// The instant checks of 4.8: what the schema itself says about a number, answered at once with the fix beside it.

const field = (key: string) => normalizeSchema(f.engineSchema('autodock-gpu')).fields.find((x) => x.key === key)!;
const text = (s: string) => s.replace(/\s/g, ' ');

describe('checkNumber', () => {
  const nrun = field('nrun'); // integer, 1 to 1000, unit runs

  it('passes a value inside the bounds, an empty field, and a value that is not a number yet', () => {
    expect(checkNumber(nrun, 50)).toBeNull();
    expect(checkNumber(nrun, 1)).toBeNull();
    expect(checkNumber(nrun, 1000)).toBeNull();
    expect(checkNumber(nrun, null)).toBeNull();
    expect(checkNumber(nrun, Number.NaN)).toBeNull();
  });

  it('says in words what is wrong above the maximum and offers the maximum', () => {
    const check = checkNumber(nrun, 5000);
    expect(text(check?.message ?? '')).toBe('Search repetitions (runs) must be at most 1000 runs.');
    expect(check?.fixes.map((x) => x.value)).toEqual([1000]);
    expect(text(check?.fixes[0]?.label ?? '')).toBe('Use 1000 runs');
  });

  it('says it below the minimum and offers the minimum', () => {
    const check = checkNumber(nrun, 0);
    expect(text(check?.message ?? '')).toBe('Search repetitions (runs) must be at least 1 runs.');
    expect(check?.fixes.map((x) => x.value)).toEqual([1]);
  });

  it('asks for a whole number where the schema says integer, and offers the nearest whole number that passes', () => {
    const check = checkNumber(nrun, 12.4);
    expect(check?.message).toBe('Search repetitions (runs) must be a whole number.');
    expect(check?.fixes.map((x) => x.value)).toEqual([12]);
  });

  it('asks for a multiple where the schema gives a step, and offers the nearest one', () => {
    const stepped = rangeField({ label: 'Grid spacing', unit: 'Å', minimum: 0.1, maximum: 2, multipleOf: 0.025 });
    expect(checkNumber(stepped, 0.375)).toBeNull();
    const check = checkNumber(stepped, 0.38);
    expect(text(check?.message ?? '')).toBe('Grid spacing must be a multiple of 0.025 Å.');
    expect(check?.fixes.map((x) => x.value)).toEqual([0.375]);
  });

  it('offers no fix that would itself fail', () => {
    // 0.5 is not whole; the nearest whole number, 1, is above the maximum: no button is better than one that fails again.
    const narrow = rangeField({ label: 'Edge', type: 'integer', minimum: 0.2, maximum: 0.8 });
    const check = checkNumber(narrow, 0.5);
    expect(check?.message).toBe('Edge must be a whole number.');
    expect(check?.fixes).toEqual([]);
  });

  it('checks a range field made for a control that is not generated from a schema', () => {
    const padding = rangeField({ label: 'Padding', unit: 'Å', minimum: 0, maximum: 20 });
    expect(text(checkNumber(padding, 25)?.message ?? '')).toBe('Padding must be at most 20.0 Å.');
    expect(checkNumber(padding, 4)).toBeNull();
  });
});

describe('checkNumber, a minimum that is not allowed itself (the grid spacing: more than 0.05 Å)', () => {
  const spacing = rangeField({ label: 'Grid spacing', unit: 'Å', minimum: 0.05, exclusiveMinimum: true, maximum: 2, multipleOf: 0.025 });

  it('refuses the minimum itself and anything below it, saying more than, and offers the first step above', () => {
    for (const value of [0.05, 0.01, 0, -1]) {
      const check = checkNumber(spacing, value);
      expect(text(check?.message ?? '')).toBe('Grid spacing must be more than 0.050 Å.');
      expect(check?.fixes.map((x) => x.value)).toEqual([0.075]);
    }
  });

  it('passes a value just above it', () => {
    expect(checkNumber(spacing, 0.075)).toBeNull();
    expect(checkNumber(spacing, 0.375)).toBeNull();
  });

  it('offers no fix when the schema gives no step to move by, or when the first step is out of range', () => {
    expect(checkNumber(rangeField({ label: 'Spacing', minimum: 0, exclusiveMinimum: true }), 0)?.fixes).toEqual([]);
    expect(checkNumber(rangeField({ label: 'Spacing', minimum: 0.05, exclusiveMinimum: true, maximum: 0.06, multipleOf: 0.025 }), 0.05)?.fixes).toEqual([]);
  });

  it('keeps the ordinary minimum ordinary: it allows the minimum itself', () => {
    const plain = rangeField({ label: 'Padding', minimum: 0, maximum: 20 });
    expect(checkNumber(plain, 0)).toBeNull();
  });
});
