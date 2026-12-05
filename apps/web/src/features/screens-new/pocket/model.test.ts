// The grid readout the pocket page makes itself while the server has not answered (F221): the grid the run will build.
// The readers of NEW.POCKET (UX_SPEC 4.2): the groups a box can be fitted around, and which of them can be re-docked (F162).
import { describe, expect, it } from 'vitest';
import type { ReceptorDoc } from '../../../shared/api';
import { computeGridReadout, extractHeteroOptions, extractRedockableHeteroOptions } from './model';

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

const doc = (hetero: Record<string, unknown>[]) => ({ hetero }) as unknown as ReceptorDoc;

describe('the groups a box can be fitted around', () => {
  it('lists a group once, under its own name, when it is found in one chain', () => {
    const options = extractHeteroOptions(doc([{ key: 'FAD', resname: 'FAD', chain: 'A', category: 'cofactor', role_label: 'flavin' }]));
    expect(options).toEqual([{ key: 'FAD', label: 'FAD (chain A) — flavin', category: 'cofactor' }]);
  });

  it('gives a group found in several chains one option for each, with a value of its own: the server reads FAD:B as that group in chain B', () => {
    const options = extractHeteroOptions(
      doc([
        { key: 'ZN', resname: 'ZN', chain: 'A', category: 'metal' },
        { key: 'ZN', resname: 'ZN', chain: 'B', category: 'metal' },
        { key: 'FAD', resname: 'FAD', chain: 'A', category: 'cofactor' },
      ]),
    );
    expect(options.map((o) => [o.key, o.label])).toEqual([
      ['ZN:A', 'ZN (chain A)'],
      ['ZN:B', 'ZN (chain B)'],
      ['FAD', 'FAD (chain A)'],
    ]);
    expect(new Set(options.map((o) => o.key)).size).toBe(options.length);
  });

  it('keeps the same values for the groups that can be re-docked, and leaves out metals, ions and additives', () => {
    const options = extractRedockableHeteroOptions(
      doc([
        { key: 'LIG', resname: 'LIG', chain: 'A', category: 'ligand' },
        { key: 'LIG', resname: 'LIG', chain: 'B', category: 'ligand' },
        { key: 'ZN', resname: 'ZN', chain: 'A', category: 'metal' },
        { key: 'GOL', resname: 'GOL', chain: 'A', category: 'additive' },
      ]),
    );
    expect(options.map((o) => o.key)).toEqual(['LIG:A', 'LIG:B']);
  });

  it('is empty without a receptor', () => {
    expect(extractHeteroOptions(null)).toEqual([]);
  });
});
