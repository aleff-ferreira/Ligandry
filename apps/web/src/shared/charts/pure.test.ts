// The arithmetic of the charts: scales and ticks, the histogram model and a brush over it, label placement.
import { describe, expect, it } from 'vitest';
import { binIndexAt, binsFromEdges, binsFromStarts, nearestEdge, nudgeEdge, rangeBetweenEdges, rangeCount, totalCount } from './histogram';
import { placeLabels, tooltipPosition } from './layout';
import { clamp, countTicks, linearScale, niceCeil, niceStep, niceTicks, roundedTopRect, stepDecimals, thin } from './scales';

describe('scales', () => {
  it('maps a domain to a range and back, and centres a zero-width domain', () => {
    const s = linearScale([-9, -3], [0, 600]);
    expect(s(-9)).toBe(0);
    expect(s(-6)).toBe(300);
    expect(s.invert(450)).toBeCloseTo(-4.5);
    expect(linearScale([2, 2], [0, 100])(2)).toBe(50);
  });

  it('picks nice steps and decimals', () => {
    expect(niceStep(6, 5)).toBe(1);
    expect(niceStep(0.9, 5)).toBeCloseTo(0.2);
    expect(niceStep(240, 6)).toBe(50);
    expect(stepDecimals(0.25)).toBe(2);
    expect(stepDecimals(5)).toBe(0);
  });

  it('gives ticks inside the domain without float noise', () => {
    expect(niceTicks(-9, -3, 6)).toEqual([-9, -8, -7, -6, -5, -4, -3]);
    expect(niceTicks(0, 1, 5)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(niceTicks(3, 3)).toEqual([3]);
  });

  it('rounds count axes up to round numbers', () => {
    expect(niceCeil(0)).toBe(1);
    expect(niceCeil(4)).toBe(4);
    expect(niceCeil(7)).toBe(8);
    expect(niceCeil(33)).toBe(40);
    expect(niceCeil(101)).toBe(120);
  });

  it('gives whole-molecule ticks on a count axis', () => {
    expect(countTicks(3, 4)).toEqual([0, 1, 2, 3]);
    expect(countTicks(40, 4)).toEqual([0, 10, 20, 30, 40]);
    expect(countTicks(1, 4)).toEqual([0, 1]);
    for (const max of [3, 7, 12, 55, 120]) expect(countTicks(max, 4).every(Number.isInteger)).toBe(true);
  });

  it('thins a list and keeps both ends', () => {
    expect(thin([1, 2, 3, 4, 5, 6, 7, 8, 9], 3)).toEqual([1, 5, 9]);
    expect(thin([1, 2], 5)).toEqual([1, 2]);
  });

  it('clamps and draws a top-rounded bar', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(roundedTopRect(0, 0, 10, 20, 0)).toBe('M0 0h10v20h-10Z');
    expect(roundedTopRect(0, 0, 10, 20, 3)).toContain('a3 3');
    // The radius never exceeds half the width.
    expect(roundedTopRect(0, 0, 4, 20, 9)).toContain('a2 2');
  });
});

describe('histogram model', () => {
  const bins = binsFromEdges([-9, -8, -7, -6], [1, 3, 2])!;

  it('accepts only well-formed bins', () => {
    expect(bins.counts).toEqual([1, 3, 2]);
    expect(binsFromEdges([-9, -8], [1, 2])).toBeNull();
    expect(binsFromEdges([-8, -9, -7], [1, 2])).toBeNull();
    expect(binsFromEdges([0, 1, 2], [1, -2])).toBeNull();
    expect(binsFromEdges([0, 1, Number.NaN], [1, 2])).toBeNull();
    expect(binsFromEdges('x', [])).toBeNull();
  });

  it('reads the summary form, whose bins are starts', () => {
    const b = binsFromStarts([-9, -8, -7, -6], [1, 2, 2, 2])!;
    expect(b.edges).toEqual([-9, -8, -7, -6, -5]);
    expect(binsFromStarts([1], [4])!.edges).toEqual([1, 2]);
    expect(binsFromStarts([1, 2], [4])).toBeNull();
  });

  it('finds the bin of a value and the nearest edge', () => {
    expect(binIndexAt(bins, -9)).toBe(0);
    expect(binIndexAt(bins, -7.5)).toBe(1);
    expect(binIndexAt(bins, -6)).toBe(2);
    expect(binIndexAt(bins, -10)).toBe(-1);
    expect(nearestEdge(bins, -7.4)).toBe(-7);
    expect(totalCount(bins)).toBe(6);
  });

  it('counts a brush from whole bins and says when it is not exact', () => {
    expect(rangeCount(bins, -9, -7)).toEqual({ count: 4, exact: true });
    expect(rangeCount(bins, null, null)).toEqual({ count: 6, exact: true });
    expect(rangeCount(bins, -8.4, -6.4).exact).toBe(false);
    // The bins whose middle is inside: -7.5 and -6.5.
    expect(rangeCount(bins, -8.4, -6.4).count).toBe(5);
    expect(rangeCount(bins, -20, -15).count).toBe(0);
  });

  it('builds a range between two edge indexes in either order', () => {
    expect(rangeBetweenEdges(bins, 3, 1)).toEqual([-8, -6]);
    expect(rangeBetweenEdges(bins, -4, 99)).toEqual([-9, -6]);
  });

  it('nudges a handle by bins and never lets the ends cross', () => {
    expect(nudgeEdge(bins, { min: -9, max: -6 }, 'min', 1)).toEqual({ min: -8, max: -6 });
    expect(nudgeEdge(bins, { min: -8, max: -7 }, 'min', 5)).toEqual({ min: -8, max: -7 });
    expect(nudgeEdge(bins, { min: null, max: null }, 'max', -1)).toEqual({ min: -9, max: -7 });
    expect(nudgeEdge(bins, { min: -9, max: -8 }, 'max', 9)).toEqual({ min: -9, max: -6 });
  });
});

describe('label and tooltip placement', () => {
  it('keeps labels inside the box and apart', () => {
    const placed = placeLabels(
      [
        { id: 'a', x: 5, width: 60 },
        { id: 'b', x: 40, width: 60 },
        { id: 'c', x: 390, width: 60 },
      ],
      0,
      400,
    );
    const a = placed.get('a')!;
    const b = placed.get('b')!;
    const c = placed.get('c')!;
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(a + 60 + 6);
    expect(c + 60).toBeLessThanOrEqual(400);
  });

  it('pushes a pile-up at the right edge back to the left', () => {
    const placed = placeLabels(
      [
        { id: 'a', x: 380, width: 80 },
        { id: 'b', x: 395, width: 80 },
      ],
      0,
      400,
    );
    expect(placed.get('b')! + 80).toBeLessThanOrEqual(400);
    expect(placed.get('a')! + 80 + 6).toBeLessThanOrEqual(placed.get('b')!);
  });

  it('flips a tooltip at the right and bottom edges', () => {
    expect(tooltipPosition({ x: 10, y: 10 }, { w: 100, h: 40 }, { w: 400, h: 200 })).toEqual({ left: 24, top: 24 });
    const flipped = tooltipPosition({ x: 390, y: 190 }, { w: 100, h: 40 }, { w: 400, h: 200 });
    expect(flipped.left).toBeLessThan(390);
    expect(flipped.top).toBeLessThan(190);
  });
});

describe('integer axes and the agreement ramp', () => {
  it('gives whole-number ticks for ranks', async () => {
    const { integerTicks } = await import('./scales');
    expect(integerTicks(0.7, 5.3, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(integerTicks(1, 100, 5).every(Number.isInteger)).toBe(true);
    expect(integerTicks(2.2, 2.4, 3)).toEqual([2]);
  });

  it('reads agreement as the calm arm of the diverging ramp', async () => {
    const { divergingStep } = await import('./EngineAgreement');
    expect(divergingStep(1)).toBe(1);
    expect(divergingStep(0)).toBe(4);
    expect(divergingStep(-1)).toBe(7);
    expect(divergingStep(5)).toBe(1);
  });
});

describe('edge decimals', () => {
  it('reads round widths exactly and uneven ones with two decimals, three below 0.02', async () => {
    const { edgeDecimals } = await import('./landscapeModel');
    const edges = (w: number, n = 5) => Array.from({ length: n + 1 }, (_, i) => -9 + i * w);
    expect(edgeDecimals({ edges: edges(1), counts: [1, 1, 1, 1, 1] })).toBe(1);
    expect(edgeDecimals({ edges: edges(0.5), counts: [1, 1, 1, 1, 1] })).toBe(1);
    expect(edgeDecimals({ edges: edges(0.25), counts: [1, 1, 1, 1, 1] })).toBe(2);
    expect(edgeDecimals({ edges: edges(4 / 30), counts: [1, 1, 1, 1, 1] })).toBe(2);
    expect(edgeDecimals({ edges: edges(1 / 30), counts: [1, 1, 1, 1, 1] })).toBe(2);
    expect(edgeDecimals({ edges: edges(1 / 60), counts: [1, 1, 1, 1, 1] })).toBe(3);
    expect(edgeDecimals({ edges: edges(2.9 / 30), counts: [1, 1, 1, 1, 1] })).toBe(2);
    expect(edgeDecimals({ edges: edges(2), counts: [1, 1, 1, 1, 1] })).toBe(1);
  });
});
