// The grid AutoGrid builds for a box, as the page says it before the server has (F221).
import { describe, expect, it } from 'vitest';
import { gridIntervals, gridPoints } from './grid';

// [spacing, edge, intervals, points] as the server builds them: ligandry.prep.grid.GridSpec.from_box, the call that
// ligandry.pocket.grid_for (the box check) and the preparation stage both make. Produced by running it, not by this rule.
const SERVER: [number, number, number, number][] = [
  [0.375, 0.1, 2, 3], [0.375, 5.0, 14, 15], [0.375, 12.4, 34, 35], [0.375, 20.0, 54, 55], [0.375, 22.5, 60, 61], [0.375, 26.25, 70, 71], [0.375, 26.3, 72, 73], [0.375, 30.0, 80, 81],
  [0.375, 31.0, 84, 85], [0.375, 31.5, 84, 85], [0.375, 40.0, 108, 109], [0.375, 59.9, 160, 161], [0.375, 60.0, 160, 161], [0.375, 63.0, 168, 169], [0.375, 123.456, 330, 331],
  [0.5, 0.1, 2, 3], [0.5, 5.0, 10, 11], [0.5, 12.4, 26, 27], [0.5, 20.0, 40, 41], [0.5, 22.5, 46, 47], [0.5, 26.25, 54, 55], [0.5, 26.3, 54, 55], [0.5, 30.0, 60, 61],
  [0.5, 31.0, 62, 63], [0.5, 31.5, 64, 65], [0.5, 40.0, 80, 81], [0.5, 59.9, 120, 121], [0.5, 60.0, 120, 121], [0.5, 63.0, 126, 127], [0.5, 123.456, 248, 249],
  [0.4, 0.1, 2, 3], [0.4, 5.0, 14, 15], [0.4, 12.4, 32, 33], [0.4, 20.0, 50, 51], [0.4, 22.5, 58, 59], [0.4, 26.25, 66, 67], [0.4, 26.3, 66, 67], [0.4, 30.0, 76, 77],
  [0.4, 31.0, 78, 79], [0.4, 31.5, 80, 81], [0.4, 40.0, 100, 101], [0.4, 59.9, 150, 151], [0.4, 60.0, 150, 151], [0.4, 63.0, 158, 159], [0.4, 123.456, 310, 311],
  [1.0, 0.1, 2, 3], [1.0, 5.0, 6, 7], [1.0, 12.4, 14, 15], [1.0, 20.0, 20, 21], [1.0, 22.5, 24, 25], [1.0, 26.25, 28, 29], [1.0, 26.3, 28, 29], [1.0, 30.0, 30, 31],
  [1.0, 31.0, 32, 33], [1.0, 31.5, 32, 33], [1.0, 40.0, 40, 41], [1.0, 59.9, 60, 61], [1.0, 60.0, 60, 61], [1.0, 63.0, 64, 65], [1.0, 123.456, 124, 125],
];

describe('gridIntervals and gridPoints', () => {
  it.each(SERVER)('says what the server builds at %f A spacing for an edge of %f A: %i intervals, %i points', (spacing, edge, intervals, points) => {
    expect(gridIntervals(edge, spacing)).toBe(intervals);
    expect(gridPoints(edge, spacing)).toBe(points);
  });

  it('counts an even number of intervals, never fewer than two, and one point more than that', () => {
    for (const edge of [0.01, 3, 11.1, 29.99, 31, 77.7]) {
      expect(gridIntervals(edge, 0.375) % 2).toBe(0);
      expect(gridIntervals(edge, 0.375)).toBeGreaterThanOrEqual(2);
      expect(gridPoints(edge, 0.375)).toBe(gridIntervals(edge, 0.375) + 1);
    }
  });

  it('is not the rounded edge over the spacing, which gave 84 points for a 31 A edge where the grid has 85', () => {
    expect(Math.round(31 / 0.375) + 1).toBe(84);
    expect(gridPoints(31, 0.375)).toBe(85);
  });
});
