import { describe, expect, it } from 'vitest';
import { planFixtures as f } from './index';
import { compareEstimates } from './WhatIf';

// Compare (UX_SPEC 4.4): two Plans' estimates side by side, on the rows both carry, in words and units a person reads.

const base = f.planDoc().estimates;
const text = (s: string) => s.replace(/\s/g, ' ');

describe('compareEstimates', () => {
  it('compares time, GPU memory and disk when both Plans carry them, and says which rows differ', () => {
    const other = { ...base, seconds: { low: 6000, high: 7000 }, vram_bytes: 1073741824, disk_bytes: base.disk_bytes };
    const rows = compareEstimates(base, other);
    expect(rows.map((r) => r.key)).toEqual(['time', 'vram', 'disk']);
    expect(rows.map((r) => r.same)).toEqual([false, false, true]);
    const time = rows[0];
    expect(text(time?.current ?? '')).toBe('about 3 h 20 min to 3 h 53 min');
    expect(text(time?.other ?? '')).toBe('about 1 h 40 min to 1 h 56 min');
    expect(text(rows[1]?.other ?? '')).toBe('1.0 GB');
  });

  it('leaves out a row one of the Plans has no figure for, rather than inventing one', () => {
    const rows = compareEstimates(base, { ...base, seconds: null, vram_bytes: null });
    expect(rows.map((r) => r.key)).toEqual(['disk']);
  });

  it('gives nothing without both Plans', () => {
    expect(compareEstimates(base, null)).toEqual([]);
    expect(compareEstimates(undefined, base)).toEqual([]);
  });

  it('calls two ranges the same when they round to the same whole seconds', () => {
    const rows = compareEstimates(base, { ...base, seconds: { low: base.seconds!.low + 0.2, high: base.seconds!.high - 0.2 } });
    expect(rows.find((r) => r.key === 'time')?.same).toBe(true);
  });
});
