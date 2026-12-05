import { describe, expect, it } from 'vitest';
import { normalizeLigandPage } from './ligandPage';

const row = (name: string) => ({ name });

describe('normalizeLigandPage', () => {
  it('reads a page of the cursor mode', () => {
    expect(normalizeLigandPage({ rows: [row('a'), row('b')], next_cursor: 'c2', total: 9 })).toEqual({ rows: [row('a'), row('b')], nextCursor: 'c2', totalRows: 9 });
  });

  it('reads the legacy envelope and the cursor it says to continue with', () => {
    // `?limit=200` alone answers the legacy envelope; its `next_cursor` is what lets a table of more than 200 molecules go on.
    const page = normalizeLigandPage({ id: 'x', offset: 0, limit: 200, total: 250, ligands: [row('a')], next_cursor: 'c200', applied: { sort: 'seq', filter: '', q: '' } });
    expect(page).toEqual({ rows: [row('a')], nextCursor: 'c200', totalRows: 250 });
  });

  it('has no cursor when the envelope reaches the end of the set or comes from a server that says none', () => {
    expect(normalizeLigandPage({ offset: 0, limit: 200, total: 1, ligands: [row('a')], next_cursor: null }).nextCursor).toBeNull();
    expect(normalizeLigandPage({ offset: 0, limit: 200, total: 1, ligands: [row('a')] }).nextCursor).toBeNull();
  });

  it('is empty for anything else', () => {
    expect(normalizeLigandPage(undefined)).toEqual({ rows: [], nextCursor: null, totalRows: 0 });
    expect(normalizeLigandPage({ id: 'x' })).toEqual({ rows: [], nextCursor: null, totalRows: 0 });
  });
});
