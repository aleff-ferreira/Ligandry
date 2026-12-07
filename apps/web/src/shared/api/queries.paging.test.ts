// F202, F188, F185, F262: the list queries read a list to its end (up to a cap) instead of its first page, with the real client and a server that pages as the
// list routes do (`rows`, `next_cursor` from an offset, `total`). `fetchQuery` runs the queryFn of each factory, so what the pages receive is what is tested.
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './client';
import { ROW_CAP } from './paging';
import { compareQuery, draftsPageQuery, draftsQuery, receiptsQuery, receptorsPageQuery, receptorsQuery, resultsQuery, runLedgerQuery } from './queries';

type Query = Record<string, unknown>;
const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

/** A list of `n` rows paged by the offset in `cursor` (`c250`), `size` rows to a page whatever `limit` asks: the routes' own rule is `limit` or less. */
function pager<Row>(rows: Row[], size: number, extra: Record<string, unknown> = {}) {
  return (query: Query | undefined) => {
    const offset = typeof query?.cursor === 'string' ? Number(query.cursor.slice(1)) : 0;
    const take = Math.min(size, Number(query?.limit ?? size));
    const end = offset + take;
    return { rows: rows.slice(offset, end), next_cursor: end < rows.length ? `c${end}` : null, total: rows.length, total_is_estimate: false, applied: { sort: '', filter: '', q: '' }, ...extra };
  };
}

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const queryOf = (call: unknown[]) => ((call[1] as { params?: { query?: Query } }).params?.query ?? {}) as Query;

describe('the list queries follow next_cursor', () => {
  let get: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    get = vi.spyOn(api, 'GET');
  });
  afterEach(() => vi.restoreAllMocks());

  it('results: 1,500 rows in pages of 1,000 are read as 1,500, with the first page\'s columns and counts, and the cursor and filters travel with every request', async () => {
    const all = Array.from({ length: 1_500 }, (_, i) => ({ ligand: `m${i + 1}`, rank: i + 1 }));
    const page = pager(all, 1_000, { columns: [{ id: 'autodock_dg', primary: true }], unfiltered: 1_500, hidden: 0 });
    get.mockImplementation((async (_path: string, init: { params: { query: Query } }) => ok(page(init.params.query))) as never);
    const doc = (await client().fetchQuery(resultsQuery('r1', { q: 'm', sort: 'name' }))) as unknown as { rows: Array<{ rank: number }>; total: number; next_cursor: string | null; columns: unknown[] };
    expect(doc.rows).toHaveLength(1_500);
    expect(doc.rows.map((r) => r.rank)).toEqual(all.map((r) => r.rank));
    expect(doc.total).toBe(1_500);
    expect(doc.next_cursor).toBeNull();
    expect(doc.columns).toEqual([{ id: 'autodock_dg', primary: true }]);
    expect(get).toHaveBeenCalledTimes(2);
    expect(queryOf(get.mock.calls[0]!)).toEqual({ q: 'm', sort: 'name', limit: 1_000 });
    expect(queryOf(get.mock.calls[1]!)).toEqual({ q: 'm', sort: 'name', limit: 1_000, cursor: 'c1000' });
  });

  it('results: a list longer than the cap is cut at the cap and keeps its cursor and its total, so the page can say it holds part of it', async () => {
    const all = Array.from({ length: 7_000 }, (_, i) => ({ ligand: `m${i + 1}` }));
    get.mockImplementation((async (_path: string, init: { params: { query: Query } }) => ok(pager(all, 1_000)(init.params.query))) as never);
    const doc = (await client().fetchQuery(resultsQuery('r1'))) as unknown as { rows: unknown[]; total: number; next_cursor: string | null };
    expect(doc.rows).toHaveLength(ROW_CAP.results);
    expect(doc.total).toBe(7_000);
    expect(doc.next_cursor).toBe(`c${ROW_CAP.results}`);
    expect(get).toHaveBeenCalledTimes(ROW_CAP.results / 1_000);
  });

  it('results: a caller that asks for a page by `limit` or `cursor` gets that page and nothing else', async () => {
    const all = Array.from({ length: 300 }, (_, i) => ({ ligand: `m${i + 1}` }));
    get.mockImplementation((async (_path: string, init: { params: { query: Query } }) => ok(pager(all, 1_000)(init.params.query))) as never);
    const top = (await client().fetchQuery(resultsQuery('r1', { limit: 50 }))) as unknown as { rows: unknown[]; next_cursor: string | null };
    expect(top.rows).toHaveLength(50);
    expect(top.next_cursor).toBe('c50');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('compare: a table of 250 rows is read whole through its cursors, and the summary is the first answer\'s (the server counts all rows)', async () => {
    const all = Array.from({ length: 250 }, (_, i) => ({ ligand: `m${i + 1}`, rank_a: i + 1, rank_b: 250 - i, selectivity_class: i % 5 === 0 ? 'selective_a' : 'none' }));
    const rowsPage = pager(all, 100);
    get.mockImplementation((async (_path: string, init: { params: { query: Query } }) =>
      ok({ a: { id: 'a', name: 'A' }, b: { id: 'b', name: 'B' }, summary: { selective_a_count: 50, selective_b_count: 0, shared_top_count: 0 }, rows: rowsPage(init.params.query) })) as never);
    const doc = (await client().fetchQuery(compareQuery('a', 'b'))) as unknown as { rows: { rows: Array<{ ligand: string }>; total: number; next_cursor: string | null }; summary: { selective_a_count: number } };
    expect(doc.rows.rows).toHaveLength(250);
    expect(doc.rows.rows.at(-1)?.ligand).toBe('m250');
    expect(doc.rows.total).toBe(250);
    expect(doc.rows.next_cursor).toBeNull();
    expect(doc.summary.selective_a_count).toBe(50);
    expect(get).toHaveBeenCalledTimes(3);
    expect(queryOf(get.mock.calls[2]!)).toMatchObject({ a: 'a', b: 'b', mode: 'screens', cursor: 'c200' });
  });

  it('receipts: 250 receipts are 250 rows under the summary of all of them', async () => {
    const all = Array.from({ length: 250 }, (_, i) => ({ id: `rc${i}`, claim: 'seed', verdict: 'confirmed' }));
    const page = pager(all, 100, { summary: { confirmed: 250, differs: 0, not_verifiable: 0 } });
    get.mockImplementation((async (_path: string, init: { params: { query: Query } }) => ok(page(init.params.query))) as never);
    const doc = (await client().fetchQuery(receiptsQuery('r1'))) as unknown as { rows: unknown[]; summary: { confirmed: number } };
    expect(doc.rows).toHaveLength(250);
    expect(doc.summary.confirmed).toBe(250);
  });

  it('the ledger: its rows, a page inside the document, are read whole, and its groups and counts are the first answer\'s', async () => {
    const all = Array.from({ length: 450 }, (_, i) => ({ ligand: `m${i}`, engine: 'gnina', status: 'failed' }));
    const rowsPage = pager(all, 200);
    get.mockImplementation((async (_path: string, init: { params: { query: Query } }) => ok({ counts: { problems: 450 }, groups: [{ code: 'X', count: 450 }], rows: rowsPage(init.params.query), total_rows: 450 })) as never);
    const doc = (await client().fetchQuery(runLedgerQuery('r1'))) as unknown as { rows: { rows: unknown[] }; groups: unknown[]; counts: { problems: number } };
    expect(doc.rows.rows).toHaveLength(450);
    expect(doc.groups).toHaveLength(1);
    expect(doc.counts.problems).toBe(450);
  });

  it('drafts: asks only for the drafts that are not started, reads past the first page, and lists nothing else', async () => {
    const all = Array.from({ length: 1_300 }, (_, i) => ({ id: `d${i}`, name: `draft ${i}`, status: 'draft' }));
    get.mockImplementation((async (_path: string, init: { params: { query: Query } }) => ok(pager(all, 1_000)(init.params.query))) as never);
    const qc = client();
    const rows = (await qc.fetchQuery(draftsPageQuery())) as unknown as { rows: unknown[] };
    expect(rows.rows).toHaveLength(1_300);
    expect(queryOf(get.mock.calls[0]!)).toEqual({ status: 'draft', limit: 1_000 });
    expect(queryOf(get.mock.calls[1]!)).toEqual({ status: 'draft', limit: 1_000, cursor: 'c1000' });
    // The rows a page reads: a started draft in the cache (an older answer, a test) is not one of them.
    const select = draftsQuery().select as (data: unknown) => Array<{ id: string }>;
    expect(select({ rows: [{ id: 'a', status: 'draft' }, { id: 'b', status: 'started' }] }).map((d) => d.id)).toEqual(['a']);
    expect(select([{ id: 'c', status: 'started' }, { id: 'd', status: 'draft' }]).map((d) => d.id)).toEqual(['d']);
  });

  it('targets: more than a page of them are all listed', async () => {
    const all = Array.from({ length: 450 }, (_, i) => ({ id: `t${i}`, name: `target ${i}` }));
    get.mockImplementation((async (_path: string, init: { params: { query: Query } }) => ok(pager(all, 200)(init.params.query))) as never);
    const qc = client();
    await qc.fetchQuery(receptorsPageQuery());
    const doc = qc.getQueryData(receptorsPageQuery().queryKey) as unknown as { rows: unknown[]; total: number };
    expect(doc.rows).toHaveLength(450);
    expect(doc.total).toBe(450);
    const select = receptorsQuery().select as (data: unknown) => unknown[];
    expect(select(doc)).toHaveLength(450);
    expect(select([{ id: 'x' }])).toHaveLength(1); // a bare list, as a test or an older answer leaves it
  });
});
