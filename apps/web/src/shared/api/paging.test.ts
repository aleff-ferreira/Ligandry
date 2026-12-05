// F202, F188: reading a list through its cursors, and saying how much of it is held when a cap stopped the reading.
import { describe, expect, it, vi } from 'vitest';
import { PAGE_SIZE, ROW_CAP, capNote, coverage, followCursor, type PageLike } from './paging';

/** A server-side list of `n` rows, answered in pages of `size` rows from a cursor that names the offset, as the real list routes do. */
function server(n: number, size = PAGE_SIZE) {
  const all = Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
  const page = (offset: number): PageLike<{ id: number }> & { total: number; applied: { sort: string } } => {
    const rows = all.slice(offset, offset + size);
    return { rows, next_cursor: offset + size < n ? `c${offset + size}` : null, total: n, applied: { sort: 'rank' } };
  };
  const more = vi.fn(async (cursor: string) => page(Number(cursor.slice(1))));
  return { first: page(0), more };
}

describe('followCursor', () => {
  it('reads every page of a list that fits under the cap, in order, and leaves no cursor', async () => {
    const { first, more } = server(2_500);
    const doc = await followCursor(first, more, ROW_CAP.tables + PAGE_SIZE);
    expect(doc.rows).toHaveLength(2_500);
    expect(doc.rows.map((r) => r.id)).toEqual(Array.from({ length: 2_500 }, (_, i) => i + 1));
    expect(doc.next_cursor).toBeNull();
    expect(more).toHaveBeenCalledTimes(2);
    expect(doc.total).toBe(2_500);
    expect(doc.applied).toEqual({ sort: 'rank' }); // what the first page said about itself stays
  });

  it('stops at the cap and keeps the cursor that is left, so the page can say it holds part of the list', async () => {
    const { first, more } = server(12_000);
    const doc = await followCursor(first, more, ROW_CAP.results);
    expect(doc.rows).toHaveLength(ROW_CAP.results);
    expect(doc.next_cursor).toBe(`c${ROW_CAP.results}`);
    expect(more).toHaveBeenCalledTimes(ROW_CAP.results / PAGE_SIZE - 1);
    expect(doc.total).toBe(12_000);
  });

  it('asks for nothing when the first page is the whole list', async () => {
    const { first, more } = server(40);
    const doc = await followCursor(first, more, ROW_CAP.lists);
    expect(doc.rows).toHaveLength(40);
    expect(more).not.toHaveBeenCalled();
  });

  it('gives up on a server that keeps handing out the same cursor', async () => {
    const first = { rows: [{ id: 1 }], next_cursor: 'again', total: 99 };
    const more = vi.fn(async () => ({ rows: [{ id: 2 }], next_cursor: 'again', total: 99 }));
    const doc = await followCursor(first, more, ROW_CAP.lists);
    expect(more).toHaveBeenCalledTimes(1);
    expect(doc.rows.map((r) => r.id)).toEqual([1, 2]);
  });

  it('goes on past a short page that still has a cursor', async () => {
    const pages: Record<string, PageLike<number>> = { a: { rows: [], next_cursor: 'b' }, b: { rows: [3, 4], next_cursor: null } };
    const doc = await followCursor({ rows: [1, 2], next_cursor: 'a', total: 4 } as PageLike<number>, async (c) => pages[c]!, ROW_CAP.lists);
    expect(doc.rows).toEqual([1, 2, 3, 4]);
    expect(doc.next_cursor).toBeNull();
  });

  it('lets an error of a later page reach the caller: a half-read list is not shown as a whole', async () => {
    const { first } = server(3_000);
    await expect(followCursor(first, async () => Promise.reject(new Error('boom')), ROW_CAP.lists)).rejects.toThrow('boom');
  });
});

describe('coverage and capNote', () => {
  it('say nothing for a list that is held whole', () => {
    expect(coverage({ rows: [1, 2, 3], next_cursor: null, total: 3 })).toEqual({ shown: 3, total: 3, capped: false });
    expect(capNote({ rows: [1, 2, 3], next_cursor: null, total: 3 })).toBeNull();
    expect(capNote(null)).toBeNull();
    expect(capNote(undefined)).toBeNull();
  });

  it('say how many of how many when the cap stopped the reading, in the words of the page that has its own controls or not', () => {
    const rows = Array.from({ length: 5_000 }, (_, i) => i);
    const page = { rows, next_cursor: 'c5000', total: 12_345 };
    expect(coverage(page)).toEqual({ shown: 5_000, total: 12_345, capped: true });
    expect(capNote(page)).toBe('Showing the first 5,000 of 12,345. The rest is not loaded here, and a search looks only at these.');
    expect(capNote(page, 'controls')).toBe('Showing the first 5,000 of 12,345. Sorting, filters and counts on this page cover only these.');
  });

  it('never print a total that is smaller than what is held', () => {
    expect(coverage({ rows: [1, 2, 3], next_cursor: 'x', total: 2 })).toEqual({ shown: 3, total: 3, capped: false });
  });
});
