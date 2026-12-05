// F188: the Targets list reads every page of targets (the server answers 200 at a time) and searches them all; it says so when the server has more than the page holds.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, receptorsPageQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { TargetsPage } from './TargetsPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  useSearchFocus: () => undefined,
}));

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const target = (i: number) => ({ id: `t${String(i).padStart(11, '0')}`, name: `Target ${i}`, sha256: 'ab12'.repeat(16), atoms: 3000 + i, chains: [{ id: 'A' }], is_example: false, used_by: [] });
const applied = { sort: '-created_at', filter: '', q: '' };

async function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/targets', component: TargetsPage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: ['/targets'] }) });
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
  await screen.findByRole('heading', { name: 'Targets' });
  return view;
}

afterEach(() => vi.restoreAllMocks());

describe('TargetsPage: all the targets, and a search over all of them', () => {
  it('lists the targets past the first page, and the search finds one that was on a later page', async () => {
    const all = Array.from({ length: 9 }, (_, i) => target(i + 1));
    const get = vi.spyOn(api, 'GET').mockImplementation((async (_path: string, init?: { params?: { query?: Record<string, unknown> } }) => {
      const query = init?.params?.query ?? {};
      const offset = typeof query.cursor === 'string' ? Number(query.cursor.slice(1)) : 0;
      const take = Math.min(Number(query.limit ?? 200), 4); // the server hands out 4 at a time
      return ok({ rows: all.slice(offset, offset + take), next_cursor: offset + take < all.length ? `c${offset + take}` : null, total: all.length, total_is_estimate: false, applied });
    }) as never);
    const { container } = await mount();
    await waitFor(() => expect(container.querySelectorAll('tr[data-target]')).toHaveLength(9));
    expect(get).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[data-list-capped]')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Target 9' } });
    expect(container.querySelectorAll('tr[data-target]')).toHaveLength(1);
  });

  it('says how many of how many it holds when the server has more targets than the page reads', async () => {
    vi.spyOn(api, 'GET').mockImplementation((async () => ok({ rows: [], next_cursor: null, total: 0, applied })) as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } });
    client.setQueryData(receptorsPageQuery().queryKey, { rows: [target(1), target(2)], next_cursor: 'c2', total: 5_400, total_is_estimate: false, applied } as never);
    const { container } = await mount(client);
    await waitFor(() => expect(container.querySelectorAll('tr[data-target]')).toHaveLength(2));
    expect(container.querySelector('[data-list-capped]')?.textContent).toBe('Showing the first 2 of 5,400. The rest is not loaded here, and a search looks only at these.');
  });
});
