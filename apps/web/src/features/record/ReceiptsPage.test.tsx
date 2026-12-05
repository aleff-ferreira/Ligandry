// F202: the Receipts page lists the receipts of a screen. The server pages them (200 by default, `next_cursor`), and its summary counts all of them: a page that read
// only the first page listed 200 rows under a summary of 250 claims.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, receiptsQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ReceiptsPage } from './ReceiptsPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
}));

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const receipt = (i: number) => ({ id: `rc${String(i).padStart(4, '0')}`, claim: 'seed', planned: 8415, observed: 8415, verdict: 'confirmed', subject: { engine: 'gnina', ligand: null }, source: { file: 'config.json', line: i } });
const summary = (n: number) => ({ confirmed: n, differs: 0, not_verifiable: 0, not_applicable: 0, pending: 0 });

async function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/receipts', component: ReceiptsPage });
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ['/screens/r1/receipts'] }) });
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
  await screen.findByRole('heading', { name: 'Receipts' });
  return view;
}

afterEach(() => vi.restoreAllMocks());

describe('ReceiptsPage: every receipt of the screen', () => {
  it('lists 250 receipts, read through the cursor, under the summary of all 250', async () => {
    const all = Array.from({ length: 250 }, (_, i) => receipt(i + 1));
    vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { query?: Record<string, unknown> } }) => {
      if (path !== '/api/runs/{id}/receipts') return ok({ id: 'r1', name: 'Test screen' });
      const query = init?.params?.query ?? {};
      const offset = typeof query.cursor === 'string' ? Number(query.cursor.slice(1)) : 0;
      const take = Math.min(Number(query.limit ?? 200), 100);
      return ok({ rows: all.slice(offset, offset + take), next_cursor: offset + take < all.length ? `c${offset + take}` : null, total: 250, total_is_estimate: false, applied: { sort: 'claim', filter: '', q: '' }, summary: summary(250) });
    }) as never);
    const { container } = await mount();
    await waitFor(() => expect(container.querySelectorAll('tr[data-receipt]')).toHaveLength(250));
    expect(screen.getByText(/250 of 250 claims confirmed/)).toBeTruthy();
    expect(container.querySelector('[data-list-capped]')).toBeNull();
  });

  it('says how many of how many it holds when the screen has more receipts than the page reads', async () => {
    vi.spyOn(api, 'GET').mockImplementation((async () => ok({ id: 'r1', name: 'Test screen' })) as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } });
    client.setQueryData(receiptsQuery('r1').queryKey, { rows: [receipt(1), receipt(2)], next_cursor: 'c2', total: 6_400, total_is_estimate: false, applied: { sort: 'claim', filter: '', q: '' }, summary: summary(6_400) } as never);
    const { container } = await mount(client);
    await waitFor(() => expect(container.querySelectorAll('tr[data-receipt]')).toHaveLength(2));
    expect(container.querySelector('[data-list-capped]')?.textContent).toBe('Showing the first 2 of 6,400. Sorting, filters and counts on this page cover only these.');
    expect(screen.getByText(/6,400 of 6,400 claims confirmed/)).toBeTruthy();
  });
});
