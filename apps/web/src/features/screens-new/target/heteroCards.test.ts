import { describe, expect, it } from 'vitest';
import { heteroCards } from './heteroCards';
import type { NormalizedHetero } from './model';

const group = (key: string, chain: string | null, extra: Partial<NormalizedHetero> = {}): NormalizedHetero => ({
  key,
  resname: key,
  chain,
  count: 1,
  atoms: 1,
  category: 'metal',
  roleLabel: null,
  roleGuess: false,
  defaultChoice: null,
  choice: null,
  decisionId: null,
  perEngineText: null,
  ...extra,
});

describe('the cards of the other non-protein groups (F162)', () => {
  it('makes one card of a name found in several chains, with the chains in the receptor order and the count of all of them', () => {
    const cards = heteroCards([group('ZN', 'A'), group('FAD', 'A', { category: 'cofactor', count: 2 }), group('ZN', 'B'), group('ZN', 'A')]);
    expect(cards.map((c) => [c.key, c.chains, c.count])).toEqual([
      ['ZN', ['A', 'B'], 3],
      ['FAD', ['A'], 2],
    ]);
  });

  it('keeps a name that names no chain, and takes the answer and the open Decision from the entries that have them', () => {
    const cards = heteroCards([group('NA', null), group('K', 'A', { decisionId: 'hetero_group:K' }), group('K', 'B', { choice: 'keep' })]);
    expect(cards.find((c) => c.key === 'NA')).toMatchObject({ chains: [], count: 1, choice: null, decisionId: null });
    expect(cards.find((c) => c.key === 'K')).toMatchObject({ chains: ['A', 'B'], choice: 'keep', decisionId: 'hetero_group:K' });
  });
});
