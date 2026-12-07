// F202: Compare shows the table of two screens. The server pages it (`rows.next_cursor`) and counts the selective and shared-top classes over ALL rows in its
// summary; a page that read the first page and counted from it showed filter buttons that disagreed with the server and dropped the rows after the first page.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, compareQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ComparePage } from './ComparePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  useSearchFocus: () => undefined,
}));

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const applied = { sort: 'rank_a', filter: '', q: '' };
/** The two screens a link names: Compare needs two screens in the list before it asks the server about a pair (F214). */
const screensAB = [{ id: 'r1', name: 'Screen A', status: 'done', engines: ['gnina'] }, { id: 'r2', name: 'Screen B', status: 'done', engines: ['gnina'] }];
const row = (i: number, cls: string) => ({ ligand: `m${String(i).padStart(3, '0')}`, rank_a: i, rank_b: 251 - i, rank_change: i - (251 - i), selectivity_class: cls, score_a: { state: 'value', value: -7, unit: 'kcal/mol', basis: 'x' }, score_b: { state: 'value', value: -6, unit: 'kcal/mol', basis: 'x' }, delta: null });
/** 250 molecules: 50 selective for A, 20 for B, 10 shared top leads, the rest neutral: the counts the server's summary carries. */
const rows250 = Array.from({ length: 250 }, (_, i) => row(i + 1, i < 50 ? 'selective_a' : i < 70 ? 'selective_b' : i < 80 ? 'shared_top' : 'neutral'));
const summary = { spearman: 0.1, kendall_tau: 0.05, n: 250, only_a: 0, only_b: 0, top20_overlap: 3, top20_jaccard: 0.1, selective_a_count: 50, selective_b_count: 20, shared_top_count: 10, control: null };
const compareDoc = (page: unknown) => ({
  a: { id: 'r1', name: 'Screen A', engine: 'gnina' }, b: { id: 'r2', name: 'Screen B', engine: 'gnina' }, mode: 'screens', available_engines: { a: ['gnina'], b: ['gnina'] },
  plan_diff: { changes: [] }, comparable: { protein: true, box: true, flexibility: true, engine_versions: true, seeds: true, verdict: 'scores', banner: null }, replicates: false, rows: page, summary, movers: [],
});

async function mount(client: QueryClient) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  window.history.replaceState(null, '', '/compare?a=r1&b=r2');
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/compare', component: ComparePage });
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ['/compare?a=r1&b=r2'] }) });
  const view = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  await waitFor(() => expect(view.container.querySelector('[data-compare-page]')).not.toBeNull());
  return view;
}

afterEach(() => vi.restoreAllMocks());

describe('ComparePage: every row, and the counts of the whole comparison', () => {
  it('shows all 250 rows read through the cursor, and the filter buttons carry the server\'s counts', async () => {
    const get = vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { query?: Record<string, unknown> } }) => {
      if (path === '/api/runs') return ok(screensAB);
      const query = init?.params?.query ?? {};
      const offset = typeof query.cursor === 'string' ? Number(query.cursor.slice(1)) : 0;
      const take = Math.min(Number(query.limit ?? 200), 100);
      return ok(compareDoc({ rows: rows250.slice(offset, offset + take), next_cursor: offset + take < 250 ? `c${offset + take}` : null, total: 250, total_is_estimate: false, applied }));
    }) as never);
    const { container } = await mount(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    await waitFor(() => expect(container.querySelectorAll('tr[data-compare-row]')).toHaveLength(250));
    expect(get.mock.calls.filter((c) => c[0] === '/api/compare')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'All (250)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Selective for A (50)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Selective for B (20)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Shared top leads (10)' })).toBeTruthy();
    expect(container.querySelector('[data-list-capped]')).toBeNull();
  }, 30_000);                                                   // 250 rows through three pages: 2 s alone, 9 s on a loaded machine

  it('when the table holds only part of the rows, the buttons still carry the counts of all of them, and the page says how many it holds', async () => {
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => (path === '/api/runs' ? ok(screensAB) : ok({}))) as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } });
    // What the reading leaves at the cap: the first rows, the cursor that is left and the server's count and summary over all 250.
    client.setQueryData(compareQuery('r1', 'r2').queryKey, compareDoc({ rows: rows250.slice(0, 40), next_cursor: 'c40', total: 250, total_is_estimate: false, applied }) as never);
    const { container } = await mount(client);
    await waitFor(() => expect(container.querySelectorAll('tr[data-compare-row]')).toHaveLength(40));
    // Only 40 rows are held, 40 of them selective for A in this slice; the server counted 50 over all 250.
    expect(screen.getByRole('button', { name: 'Selective for A (50)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All (250)' })).toBeTruthy();
    expect(container.querySelector('[data-list-capped]')?.textContent).toBe('Showing the first 40 of 250. Sorting, filters and counts on this page cover only these.');
  });
});
