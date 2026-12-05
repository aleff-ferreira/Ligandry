// @copy-domains: engines install
// H6 (a) and (b): a failure that nothing showed. A self-test (or a limits check) that failed ON THE SERVER ended as a job document with `status: 'failed'` and the error the server
// wrote on it; the page showed only the title of an error that could not be started or followed, so a failed self-test showed nothing at all. The See the plan dialog printed the
// title of its error alone. Both now show the error of four parts (what happened, why, what it affects, what to do) in the panel every other failure uses.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, type ComponentDoc } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { PlanDialog } from './dialogs';
import { EnginesPage } from './EnginesPage';

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const part = (over: Partial<ComponentDoc> = {}): ComponentDoc =>
  ({ id: 'gnina', name: 'GNINA', title: 'GNINA', description: 'Docking with a neural network.', group: 'engine', engine_id: 'gnina', installed: true, state: 'installed', reasons: [], remote_possible: false, requires: [], size_mb: 1, status: 'ok', ...over }) as ComponentDoc;

/** The error the server writes on a job that failed (API_CONTRACT 4.15), as the one error object of four parts. */
const selftestError = {
  code: 'E_SELFTEST_FAILED',
  severity: 'failure',
  title: 'The GNINA self-test did not dock the test molecule',
  cause: 'GNINA started, then stopped with: CUDA error: no kernel image is available for execution on the device.',
  effect: 'GNINA is marked as needing repair until a self-test passes.',
  fixes: [{ id: 'repair', label: 'Repair GNINA', kind: 'navigate', to: '/engines/gnina' }],
  raw: null,
  subject: { kind: 'engine', id: 'gnina' },
  request_id: 'ab12cd34',
};

const panel = (code: string) => document.querySelector<HTMLElement>(`[data-error-code="${code}"]`);

describe('Engines and tools: a job that failed on the server', () => {
  beforeEach(() => {
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
      if (path === '/api/components') return ok([part()]);
      if (path === '/api/engines') return ok([]);
      if (path === '/api/system' || path === '/api/status') return ok({});
      if (path === '/api/jobs/{id}') return ok({ job_id: 'job-9', kind: 'engine.selftest', status: 'failed', error: selftestError });
      throw new AppError({ code: 'SERVER', status: 500, title: 'not needed here' });
    }) as never);
    vi.spyOn(api, 'POST').mockResolvedValue(ok({ job_id: 'job-9', events_url: '/api/jobs/job-9/events', kind: 'engine.selftest', status: 'running', result_url: null }));
  });
  afterEach(() => vi.restoreAllMocks());

  async function open() {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const root = createRootRoute({ component: Outlet });
    const page = createRoute({ getParentRoute: () => root, path: '/engines', component: EnginesPage });
    const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ['/engines'] }) });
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
    return screen.findByRole('button', { name: 'Run self-test' });
  }

  it('shows the four parts of the error the server wrote on a self-test that failed, with its fix, and not a bare title', async () => {
    await userEvent.click(await open());
    await waitFor(() => expect(panel('E_SELFTEST_FAILED')).not.toBeNull());
    const shown = within(panel('E_SELFTEST_FAILED') as HTMLElement);
    expect(shown.getByText('The GNINA self-test did not dock the test molecule')).not.toBeNull();
    expect(shown.getByText(/no kernel image is available for execution on the device/)).not.toBeNull();
    expect(shown.getByText('GNINA is marked as needing repair until a self-test passes.')).not.toBeNull();
    expect(shown.getByText(/Repair GNINA/)).not.toBeNull();
  });

  it('says the job did not finish, in words, when the server wrote no error on it', async () => {
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
      if (path === '/api/components') return ok([part()]);
      if (path === '/api/engines') return ok([]);
      if (path === '/api/system' || path === '/api/status') return ok({});
      if (path === '/api/jobs/{id}') return ok({ job_id: 'job-9', kind: 'engine.selftest', status: 'failed', error: null });
      throw new AppError({ code: 'SERVER', status: 500, title: 'not needed here' });
    }) as never);
    await userEvent.click(await open());
    await waitFor(() => expect(panel('E_JOB_FAILED')).not.toBeNull());
    expect(within(panel('E_JOB_FAILED') as HTMLElement).getByText('The self-test of GNINA did not finish')).not.toBeNull();
  });

  it('shows nothing while the self-test runs or when it passed', async () => {
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
      if (path === '/api/components') return ok([part()]);
      if (path === '/api/engines') return ok([]);
      if (path === '/api/system' || path === '/api/status') return ok({});
      if (path === '/api/jobs/{id}') return ok({ job_id: 'job-9', kind: 'engine.selftest', status: 'finished', error: null });
      throw new AppError({ code: 'SERVER', status: 500, title: 'not needed here' });
    }) as never);
    await userEvent.click(await open());
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/jobs/{id}', expect.anything()));
    expect(document.querySelector('[data-error-code]')).toBeNull();
  });
});

describe('the See the plan dialog', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the error of four parts when the plan cannot be previewed, not its title alone', async () => {
    vi.spyOn(api, 'POST').mockRejectedValue(
      new AppError({ code: 'E_LOCKED', status: 409, title: 'An installation is running.', cause: 'Installation inst-3 is still writing the install folder.', effect: 'No plan was made.', todo: 'Wait for it to finish, then ask again.' }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <ToastProvider>
            <PlanDialog component={part({ id: 'autodock-gpu', title: 'AutoDock-GPU' })} onClose={vi.fn()} />
          </ToastProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const shown = await waitFor(() => {
      const found = panel('E_LOCKED');
      expect(found).not.toBeNull();
      return within(found as HTMLElement);
    });
    expect(shown.getByText('An installation is running.')).not.toBeNull();
    expect(shown.getByText('Installation inst-3 is still writing the install folder.')).not.toBeNull();
    expect(shown.getByText('No plan was made.')).not.toBeNull();
    expect(shown.getByText('Wait for it to finish, then ask again.')).not.toBeNull();
  });
});
