// F185, F262: the Screens list. Starting a screen keeps its draft (status `started`, read-only, with `run_id`), and `GET /api/drafts` answers every status; a list
// that turned each of them into a `Draft` row showed every started screen twice, the second time as an unsealed draft that links into a read-only page.
// The stubs below answer as the real routes do (`status` narrows the drafts, `cursor` and `limit` page them, `/api/runs` is the bare list).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, draftsPageQuery, type Draft } from '../../shared/api';
import { planFixtures as f } from '../../shared/plan';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ScreensPage } from './ScreensPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  useSearchFocus: () => undefined,
}));

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const applied = { sort: '', filter: '', q: '' };

const draft = (id: string, name: string, status: 'draft' | 'started', run_id: string | null = null): Draft => f.draftDoc({ id, name, status, run_id, needs_you: 0 });
const run = (id: string, name: string, status = 'done') => ({
  id, name, status, created_at: '2026-12-01T10:00:00.000Z', finished_at: '2026-12-01T10:05:00.000Z', target: { id: 't1', name: 'tr.pdb' }, molecules: 12,
  engines: ['gnina'], duration_s: 300, flags: 0, record_hash: 'ab12cd34ef56ab12', is_example: false, tags: [], starred: false, plan_id: null, counts: {}, total: 12,
});

/** Serves `/api/drafts` as the route does, at most `pageSize` rows to a page, and `/api/runs` as the bare list. */
function serve(drafts: Draft[], runs: unknown[], pageSize = 200) {
  return vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { query?: Record<string, unknown> } }) => {
    const query = init?.params?.query ?? {};
    if (path === '/api/runs') return ok(runs);
    if (path === '/api/drafts') {
      const rows = drafts.filter((d) => !query.status || d.status === query.status);
      const offset = typeof query.cursor === 'string' ? Number(query.cursor.slice(1)) : 0;
      const take = Math.min(Number(query.limit ?? 200), pageSize);
      return ok({ rows: rows.slice(offset, offset + take), next_cursor: offset + take < rows.length ? `c${offset + take}` : null, total: rows.length, total_is_estimate: false, applied });
    }
    return ok({});
  }) as never);
}

async function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens', component: ScreensPage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: ['/screens'] }) });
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
  await screen.findByRole('heading', { name: 'Screens' });
  return { ...view, client };
}

describe('ScreensPage: drafts and screens (UX_SPEC 7.5)', () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.restoreAllMocks());

  const drafts = [draft('d1', 'Unfinished idea', 'draft'), draft('d2', 'F8 Lu SAR panel', 'started', 'r1'), draft('d3', 'Second screen', 'started', 'r2')];
  const runs = [run('r1', 'F8 Lu SAR panel'), run('r2', 'Second screen')];

  it('lists a started draft once, as its screen, and only the draft that can still be edited as a Draft', async () => {
    const get = serve(drafts, runs);
    const { container } = await mount();
    await waitFor(() => expect(container.querySelectorAll('tr[data-run]')).toHaveLength(2));
    expect(container.querySelectorAll('tr[data-draft]')).toHaveLength(1);
    expect(container.querySelector('tr[data-draft]')?.getAttribute('data-draft')).toBe('d1');
    expect(screen.getAllByText('F8 Lu SAR panel')).toHaveLength(1); // not once as a screen and again as an unsealed draft
    expect(screen.getByText('Showing 3 of 3')).toBeTruthy();
    // It asked the server for the drafts that are not started.
    const draftCall = get.mock.calls.find((c) => c[0] === '/api/drafts');
    expect((draftCall?.[1] as unknown as { params: { query: Record<string, unknown> } }).params.query).toMatchObject({ status: 'draft' });
  });

  it('the Drafts filter shows the one draft; counts follow what is listed', async () => {
    serve(drafts, runs);
    const { container } = await mount();
    await waitFor(() => expect(container.querySelectorAll('tr[data-run]')).toHaveLength(2));
    fireEvent.click(screen.getByRole('radio', { name: 'Drafts' }));
    expect(container.querySelectorAll('tr[data-draft]')).toHaveLength(1);
    expect(container.querySelectorAll('tr[data-run]')).toHaveLength(0);
    expect(screen.getByText('Showing 1 of 3')).toBeTruthy();
  });

  it('does not list a started draft that an older answer left in the cache', async () => {
    serve([], runs);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } });
    client.setQueryData(draftsPageQuery().queryKey, { rows: drafts, next_cursor: null, total: 3, total_is_estimate: false, applied });
    const { container } = await mount(client);
    await waitFor(() => expect(container.querySelectorAll('tr[data-run]')).toHaveLength(2));
    expect(container.querySelectorAll('tr[data-draft]')).toHaveLength(1);
    expect(screen.getByText('Showing 3 of 3')).toBeTruthy();
  });

  it('reads past the first page of drafts: all of them are listed, and nothing says the list was cut', async () => {
    const many = Array.from({ length: 10 }, (_, i) => draft(`m${i}`.padEnd(12, '0'), `Idea ${i}`, 'draft'));
    const get = serve(many, [], 4); // the server hands out 4 at a time
    const { container } = await mount();
    await waitFor(() => expect(container.querySelectorAll('tr[data-draft]')).toHaveLength(10));
    expect(get.mock.calls.filter((c) => c[0] === '/api/drafts')).toHaveLength(3);
    expect(screen.getByText('Showing 10 of 10')).toBeTruthy();
    expect(container.querySelector('[data-list-capped]')).toBeNull();
  });

  // N079: a draft is not queued: nothing is waiting for an engine. Its row drew the pill of a screen that is waiting its turn.
  it('says Draft in the status column of a draft and never Queued, and keeps the open Decisions it has', async () => {
    serve([{ ...draft('d1', 'Unfinished idea', 'draft'), needs_you: 0 } as Draft, { ...draft('d4', 'Waiting on you', 'draft'), needs_you: 2 } as Draft], [run('r9', 'In the queue', 'queued')]);
    const { container } = await mount();
    await waitFor(() => expect(container.querySelectorAll('tr[data-draft]')).toHaveLength(2));
    const plain = container.querySelector('tr[data-draft="d1"]') as HTMLElement;
    const status = plain.querySelector('td [data-status]') as HTMLElement;
    expect(status.textContent?.trim()).toBe('Draft');
    expect(status.getAttribute('data-status')).not.toBe('queued');
    expect(plain.textContent).not.toMatch(/Queued/);
    const waiting = container.querySelector('tr[data-draft="d4"]') as HTMLElement;
    expect(waiting.querySelector('td [data-status="decision"]')?.textContent).toContain('2');
    expect(waiting.textContent).not.toMatch(/Queued/);
    // A screen that is waiting its turn is still Queued.
    expect(container.querySelector('tr[data-run="r9"] [data-status="queued"]')?.textContent?.trim()).toBe('Queued');
  });

  // H7 (a): the row of a draft said Draft twice, as a tag beside the name and as the status pill. It is said once, in the status column, whether or not Decisions wait.
  it('says Draft once in the row of a draft, in the status column and not also beside the name, with its Decisions beside it', async () => {
    serve([{ ...draft('d1', 'Unfinished idea', 'draft'), needs_you: 0 } as Draft, { ...draft('d4', 'Waiting on you', 'draft'), needs_you: 2 } as Draft], []);
    const { container } = await mount();
    await waitFor(() => expect(container.querySelectorAll('tr[data-draft]')).toHaveLength(2));
    for (const id of ['d1', 'd4']) {
      const row = container.querySelector(`tr[data-draft="${id}"]`) as HTMLElement;
      const said = Array.from(row.querySelectorAll('*')).filter((el) => el.children.length === 0 && el.textContent?.trim() === 'Draft');
      expect(said, id).toHaveLength(1);
      expect(said[0]?.closest('th'), `${id}: not beside the name`).toBeNull();
      expect(row.querySelector('td [data-status]')?.textContent?.trim(), id).toBe('Draft');
    }
    expect(container.querySelector('tr[data-draft="d4"] td [data-status="decision"]')?.textContent).toContain('2');
  });

  it('says it holds part of the drafts when the server has more than the page holds', async () => {
    serve([], []);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } });
    // What the reading leaves when the cap stops it: some rows, the server's count, and the cursor that is left.
    client.setQueryData(draftsPageQuery().queryKey, { rows: [draft('c0'.padEnd(12, '0'), 'Idea 0', 'draft'), draft('c1'.padEnd(12, '0'), 'Idea 1', 'draft')], next_cursor: 'c2', total: 9_000, total_is_estimate: false, applied });
    const { container } = await mount(client);
    await waitFor(() => expect(container.querySelector('[data-list-capped]')).not.toBeNull());
    expect(container.querySelector('[data-list-capped]')?.textContent).toBe('Showing the first 2 of 9,000. The rest is not loaded here, and a search looks only at these.');
  });
});
