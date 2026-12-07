// @copy-domains: install
// DOCTOR (UX_SPEC 7.2): the page offers only what this version can do. The end-to-end test screen is not in this version (the Example runs from the Examples
// page), so its button is disabled with that reason in words and a way to the Examples page, instead of re-running every check to end on a row that says so.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { DoctorPage } from './DoctorPage';

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

const REPORT = {
  job_id: 'job-1',
  at: '2026-12-05T10:00:00.000Z',
  seconds: 2.1,
  worst: 'ok',
  support_report: 'Ligandry doctor report\n',
  raw: {},
  rows: [{ id: 'record:state', group: 'record', status: 'ok', title: 'Install record readable: 4 parts', detail: '~/.ligandry/state.json', fixes: [], smoke_test: null, preflight: null }],
};

beforeEach(() => {
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/doctor/report') return ok(REPORT);
    throw new Error(`unexpected GET ${path}`);
  }) as never);
});
afterEach(() => vi.restoreAllMocks());

async function open() {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({ getParentRoute: () => root, path: '/doctor', component: DoctorPage });
  const examples = createRoute({ getParentRoute: () => root, path: '/examples', component: () => <p>the examples</p> });
  const router = createRouter({ routeTree: root.addChildren([page, examples]), history: createMemoryHistory({ initialEntries: ['/doctor'] }) });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByText('Install record readable: 4 parts');
  return { router };
}

it('Run a test screen is disabled and says why, and nothing is sent when it is pressed', async () => {
  const post = vi.spyOn(api, 'POST');
  await open();
  const button = screen.getByRole('button', { name: 'Run a test screen' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText(/Not available yet in this version: the Example runs from the Examples page\./)).toBeTruthy();
  await userEvent.click(button);
  expect(post).not.toHaveBeenCalled();
});

it('offers the way to the Examples page, where the Example runs', async () => {
  const { router } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Open Examples' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/examples'));
});

it('Check everything still runs every check and asks for no test screen', async () => {
  const post = vi.spyOn(api, 'POST').mockResolvedValue(ok({ job_id: 'job-2', kind: 'doctor', status: 'running', events_url: '/api/jobs/job-2/events', result_url: null }));
  vi.stubGlobal('EventSource', class { addEventListener(): void {} close(): void {} });
  try {
    await open();
    await userEvent.click(screen.getAllByRole('button', { name: 'Check everything' })[0]!);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]?.[0]).toBe('/api/doctor');
    expect(post.mock.calls[0]?.[1]).toEqual({ body: {} });
  } finally {
    vi.unstubAllGlobals();
  }
});
