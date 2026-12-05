// Unit tests for COMPARE (UX_SPEC 6.8): which screens it opens with (F214) and what it says about a screen that is not over (F203).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, runsQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ComparePage } from './ComparePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  useSearchFocus: () => undefined,
}));

const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  status: 'done',
  paused: false,
  counts: { done: 4, failed: 0, skipped: 0 },
  total: 4,
  engines: ['gnina'],
  ...extra,
});

const COMPARE_DOC = {
  a: { id: 'x', name: 'Alpha' },
  b: { id: 'y', name: 'Beta' },
  comparable: true,
  summary: { spearman: 0.5, n: 4 },
  // The table is a page inside the document (API_CONTRACT 1.4): the rows, the cursor that is left and the server's count.
  rows: { rows: [], next_cursor: null, total: 0 },
};

/** Opens /compare with the run list the server would send; GET /api/compare answers COMPARE_DOC and records its calls. */
async function mountCompare(runs: unknown[], search = '') {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  window.history.replaceState(null, '', `/compare${search}`);
  const compareCalls: Array<Record<string, unknown>> = [];
  vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { query?: Record<string, unknown> } }) => {
    if (path === '/api/compare') {
      compareCalls.push(init?.params?.query ?? {});
      return { data: COMPARE_DOC };
    }
    if (path === '/api/runs') return { data: { rows: runs, runs, total: runs.length } };
    return { data: {} };
  }) as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } } });
  qc.setQueryData(runsQuery().queryKey, { rows: runs, runs, total: runs.length } as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/compare', component: ComparePage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({
    routeTree: root.addChildren([page, stub]),
    history: createMemoryHistory({ initialEntries: [`/compare${search}`] }),
  });
  const rendered = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByRole('heading', { name: 'Compare screens' });
  return { ...rendered, compareCalls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ComparePage and which screens it opens with (F214)', () => {
  it('opens on the first two screens of the list, not on demo ids, and asks the server for exactly those', async () => {
    const { container, compareCalls } = await mountCompare([row('real-1', 'First'), row('real-2', 'Second'), row('real-3', 'Third')]);
    await waitFor(() => expect(compareCalls.length).toBeGreaterThan(0));
    expect(compareCalls[0]).toMatchObject({ a: 'real-1', b: 'real-2', mode: 'screens' });
    expect(container.querySelector('[data-error-code]')).toBeNull();
    expect(window.location.search).toContain('a=real-1');
  });

  it('keeps the screens a link names', async () => {
    const { compareCalls } = await mountCompare([row('real-1', 'First'), row('real-2', 'Second'), row('real-3', 'Third')], '?a=real-3&b=real-1');
    await waitFor(() => expect(compareCalls.length).toBeGreaterThan(0));
    expect(compareCalls[0]).toMatchObject({ a: 'real-3', b: 'real-1' });
  });

  it('with one screen, says Compare needs two and asks the server nothing (no 404 for a demo id)', async () => {
    const { container, compareCalls } = await mountCompare([row('only-1', 'Only')]);
    expect(await screen.findByText(/Compare needs two screens, and there is only 1 so far/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New screen' })).toBeTruthy();
    expect(compareCalls).toEqual([]);
    expect(container.querySelector('[data-error-code]')).toBeNull();
  });

  it('with no screen, says so the same way', async () => {
    const { container, compareCalls } = await mountCompare([]);
    expect(await screen.findByText(/Compare needs two screens, and there are 0 so far/)).toBeTruthy();
    expect(compareCalls).toEqual([]);
    expect(container.querySelector('[data-error-code]')).toBeNull();
  });
});

describe('ComparePage and a screen that is not over (F203)', () => {
  it('names each screen of the pair that is running, stopped or interrupted, and says nothing of a finished one', async () => {
    const { container } = await mountCompare(
      [row('a1', 'Alpha', { status: 'running', counts: { done: 2 } }), row('b1', 'Beta'), row('c1', 'Gamma', { status: 'stopped' })],
      '?a=a1&b=b1',
    );
    const notices = Array.from(container.querySelectorAll('[data-run-state]'));
    expect(notices).toHaveLength(1);
    expect(notices[0]!.textContent).toContain('Alpha: This screen is still running: 2 of 4 molecules docked.');
    expect(container.textContent).not.toContain('Gamma: ');
  });

  it('says so for both screens when both are partial', async () => {
    const { container } = await mountCompare([row('a1', 'Alpha', { status: 'stopped' }), row('b1', 'Beta', { status: 'interrupted' })], '?a=a1&b=b1');
    const texts = Array.from(container.querySelectorAll('[data-run-state]')).map((n) => n.textContent ?? '');
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('Alpha: This screen was stopped before it finished');
    expect(texts[1]).toContain('Beta: This screen stopped when Ligandry stopped');
  });
});
