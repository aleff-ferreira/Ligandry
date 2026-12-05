// F202: a screen with more molecules than the Results page reads (the best are held, up to a cap). The page sorts, filters and counts in the browser, so it says how
// many of how many it holds, and that those controls cover only these.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { resultSummaryQuery, resultsQuery, runQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ResultsPage } from './ResultsPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  useRunBanner: () => undefined,
  useSearchFocus: () => undefined,
}));

const RUN_ID = 'run-capped';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 480 });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 960 });
});

async function mount(page: Record<string, unknown>) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  window.history.replaceState(null, '', `/screens/${RUN_ID}/results`);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Big screen', status: 'finished' } as never);
  qc.setQueryData(resultSummaryQuery(RUN_ID).queryKey, { text: 'Summary.', comparable: [], not_comparable: [] } as never);
  qc.setQueryData(resultsQuery(RUN_ID, { q: undefined }).queryKey, page as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const route = createRoute({ getParentRoute: () => root, path: '/screens/$id/results', component: ResultsPage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([route, stub]), history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/results`] }) });
  const view = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByRole('heading', { name: 'Results' });
  return view;
}

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ ligand: `m${i + 1}`, rank: i + 1, status: 'done', engines: { 'autodock-gpu': { status: 'done', score: { state: 'value', value: -9 + i * 0.01, unit: 'kcal/mol', direction: 'lower_better' } } } }));
const columns = [{ id: 'autodock_dg', label: 'AutoDock-GPU dG', engine: 'autodock-gpu', unit: 'kcal/mol', kind: 'energy', primary: true }];

describe('ResultsPage: a screen longer than the page reads', () => {
  it('says how many of how many it holds, and that the sort, the filters and the counts cover only those', async () => {
    const { container } = await mount({ columns, rows: rows(12), total: 12_400, next_cursor: 'c12', total_is_estimate: false });
    expect(screen.getByText('Showing 12 of 12,400')).toBeTruthy();
    expect(container.querySelector('[data-list-capped]')?.textContent).toBe('Showing the first 12 of 12,400. Sorting, filters and counts on this page cover only these.');
  });

  it('says nothing more when it holds every molecule', async () => {
    const { container } = await mount({ columns, rows: rows(12), total: 12, next_cursor: null, total_is_estimate: false });
    expect(screen.getByText('Showing 12 of 12')).toBeTruthy();
    expect(container.querySelector('[data-list-capped]')).toBeNull();
  });
});
