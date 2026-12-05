// The readers of NEW.POCKET (UX_SPEC 4.2): the groups a box can be fitted around, and which of them can be re-docked (F162).
import { describe, expect, it } from 'vitest';
import type { ReceptorDoc } from '../../../shared/api';
import { extractHeteroOptions, extractRedockableHeteroOptions } from './model';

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
