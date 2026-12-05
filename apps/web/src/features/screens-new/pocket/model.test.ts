// The grid readout the pocket page makes itself while the server has not answered (F221): the grid the run will build.
import { describe, expect, it } from 'vitest';
import { computeGridReadout } from './model';

describe('computeGridReadout without the server\'s own readout', () => {
  it('counts the intervals the way the run builds the grid: an even number, up to the next even one', () => {
    // At 0.375 A: 31.0 A is 82.7 spacings, so 84 intervals (85 points); a rounded 83 would be odd, and AutoGrid wants even counts.
    const readout = computeGridReadout({ center: [0, 0, 0], size: [31, 26.3, 20] }, 0.375, null)!;
    expect(readout.intervals).toEqual([84, 72, 54]);
    expect(readout.gridPoints).toEqual([85, 73, 55]);
    expect(readout.snappedSize[0]).toBeCloseTo(31.5, 6);
    expect(readout.snappedSize[1]).toBeCloseTo(27, 6);
    expect(readout.snappedSize[2]).toBeCloseTo(20.25, 6);
    expect(readout.volumeA3).toBeCloseTo(31.5 * 27 * 20.25, 4);
  });

  it('is the box the server already agreed to when the edges are whole numbers of intervals', () => {
    const readout = computeGridReadout({ center: [0, 0, 0], size: [30, 26.25, 26.25] }, 0.375, null)!;
    expect(readout.intervals).toEqual([80, 70, 70]);
    expect(readout.gridPoints).toEqual([81, 71, 71]);
  });

  it('makes nothing up without a spacing', () => {
    expect(computeGridReadout({ center: [0, 0, 0], size: [30, 30, 30] }, null, null)).toBeNull();
  });
});
