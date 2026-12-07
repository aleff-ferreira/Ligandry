// Unit tests for the campaign pages (F207): what a campaign that was stopped or is still running looks like, and that the pages follow it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { CampaignDetailPage } from './CampaignDetailPage';
import { CampaignsListPage } from './CampaignsListPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const cell = (cellId: string, status: string, runs: string[] = ['r1', 'r2']) => ({
  cell_id: cellId,
  treatment_label: 'Treatment A',
  engine_id: 'autodock-gpu',
  active: true,
  deduplicated_to: null,
  rationale: 'the maps differ',
  status,
  run_ids: runs,
});

/** `GET /api/campaigns/{id}` (ligandry/campaigns.py `campaign_detail`): the overall status is done, failed, running or partial. */
const detail = (status: string, cells: unknown[] = [cell('c1', 'done'), cell('c2', 'stopped')]) => ({
  id: 'camp1',
  name: 'Waters matrix',
  status,
  replicates: 3,
  created_at: '2026-12-01T10:00:00Z',
  treatments: [],
  engines: [{ engine: 'autodock-gpu', unit: 'kcal/mol', direction: 'lower_better' }],
  cells,
  matrix_rows: [
    {
      treatment_id: 't1',
      treatment_label: 'Treatment A',
      ligand: 'lig-1',
      engines: { 'autodock-gpu': { cell_id: 'c2', active: true, status: 'interrupted', stats: null } },
    },
  ],
});

const summary = (id: string, status: string) => ({
  id,
  name: `Campaign ${id}`,
  status,
  n_treatments: 2,
  n_engines: 1,
  replicates: 3,
  n_active_cells: 2,
  n_deduplicated_cells: 0,
  n_runs: 6,
  created_at: '2026-12-01T10:00:00Z',
});

async function mount(component: () => React.JSX.Element, path: string, routePath: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } } });
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: routePath, component });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: [path] }) });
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
  return rendered;
}

describe('CampaignDetailPage', () => {
  it('F207: a campaign with stopped or interrupted cells is partly finished, not running, and its cells say what they are', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue({ data: detail('partial') } as never);
    const { container } = await mount(CampaignDetailPage, '/campaigns/camp1', '/campaigns/$id');
    await screen.findByRole('heading', { name: 'Waters matrix' });
    expect(container.querySelector('h1 + [data-status]')!.getAttribute('data-status')).not.toBe('running');
    expect(container.querySelector('h1 + [data-status]')!.textContent).toBe('Partly finished');
    // The status words of the cells are the interface's own, not the server's strings.
    expect(container.querySelector('[data-campaign-cell="c2"]')!.textContent).toContain('Stopped');
    expect(container.querySelector('[data-campaign-matrix]')!.textContent).toContain('Interrupted');
    expect(container.textContent).not.toMatch(/\b(stopped|interrupted)\b/);
  });

  it('F207: says a campaign is running, and queued, in the pill', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue({ data: detail('running', [cell('c1', 'running'), cell('c2', 'queued')]) } as never);
    const { container } = await mount(CampaignDetailPage, '/campaigns/camp1', '/campaigns/$id');
    await screen.findByRole('heading', { name: 'Waters matrix' });
    expect(container.querySelector('h1 + [data-status]')!.getAttribute('data-status')).toBe('running');
    expect(container.querySelector('[data-campaign-cell="c2"]')!.textContent).toContain('Queued');
  });

  it('F207: follows a running campaign every 5 s and stops asking when it is over', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let status = 'running';
    const get = vi.spyOn(api, 'GET').mockImplementation((async () => ({ data: detail(status, [cell('c1', status)]) })) as never);
    await mount(CampaignDetailPage, '/campaigns/camp1', '/campaigns/$id');
    await screen.findByRole('heading', { name: 'Waters matrix' });
    const first = get.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5100);
    });
    expect(get.mock.calls.length).toBeGreaterThan(first);
    status = 'done';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5100);
    });
    await waitFor(() => expect(document.querySelector('h1 + [data-status]')!.getAttribute('data-status')).toBe('done'));
    const settled = get.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(get.mock.calls.length).toBe(settled);
  });
});

describe('CampaignsListPage', () => {
  it('F207: draws each campaign with the pill its status deserves', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue({ data: { rows: [summary('a', 'partial'), summary('b', 'done'), summary('c', 'failed'), summary('d', 'running')] } } as never);
    const { container } = await mount(CampaignsListPage, '/campaigns', '/campaigns');
    await screen.findByText('Campaign a');
    const pill = (id: string) => container.querySelector(`[data-campaign-row="${id}"] [data-status]`)!;
    expect(pill('a').textContent).toBe('Partly finished');
    expect(pill('b').getAttribute('data-status')).toBe('done');
    expect(pill('c').getAttribute('data-status')).toBe('failure');
    expect(pill('d').getAttribute('data-status')).toBe('running');
  });

  it('F207: follows the list while a campaign runs, and not otherwise', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const get = vi.spyOn(api, 'GET').mockResolvedValue({ data: { rows: [summary('d', 'running')] } } as never);
    await mount(CampaignsListPage, '/campaigns', '/campaigns');
    await screen.findByText('Campaign d');
    const first = get.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5100);
    });
    expect(get.mock.calls.length).toBeGreaterThan(first);
    cleanup();
    get.mockClear();
    get.mockResolvedValue({ data: { rows: [summary('e', 'done')] } } as never);
    await mount(CampaignsListPage, '/campaigns', '/campaigns');
    await screen.findByText('Campaign e');
    const settled = get.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(get.mock.calls.length).toBe(settled);
  });
});
