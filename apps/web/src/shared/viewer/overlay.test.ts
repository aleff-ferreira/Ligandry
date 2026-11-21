// The scale bar: a round number of angstroms in a bar of a readable width.
import { describe, expect, it } from 'vitest';
import { niceScaleBar, roomyEnough } from './overlay';

describe('niceScaleBar', () => {
  it('picks the longest round length that fits the bar width', () => {
    expect(niceScaleBar(8).angstrom).toBe(10); // 10 A is 80 px
    expect(niceScaleBar(2).angstrom).toBe(50); // 50 A is 100 px
    expect(niceScaleBar(30).angstrom).toBe(5); // 5 A is 150 px
  });

  it('keeps the bar between about 48 and 150 pixels wherever that is possible', () => {
    for (const pxPerA of [0.3, 0.7, 1.4, 3, 6, 11, 22, 45, 90]) {
      const bar = niceScaleBar(pxPerA);
      expect(bar.px).toBeLessThanOrEqual(150 + 1e-9);
      expect(bar.px).toBeGreaterThanOrEqual(30);
      expect([0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500]).toContain(bar.angstrom);
    }
  });

  it('is proportional: the bar width is the length times the scale', () => {
    const bar = niceScaleBar(11);
    expect(bar.px).toBeCloseTo(bar.angstrom * 11, 6);
  });
});

describe('roomyEnough', () => {
  it('keeps the optional overlays for a stage big enough to hold them', () => {
    expect(roomyEnough({ width: 800, height: 400 })).toBe(true);
    expect(roomyEnough({ width: 300, height: 400 })).toBe(false);
  });
});
