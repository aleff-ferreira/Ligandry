// @copy-domains: install
// SETUP.INSTALL (UX_SPEC 3.6 Install, 3.10): the time a bar without a percentage shows is the time the server measured, never this browser's clock
// minus a timestamp the server wrote (the two clocks disagree after a sleep, and on WSL2); and a button that is disabled says why in words that are true.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { SetupInstallPage } from './SetupInstallPage';
import { installWorkedSeconds } from './installLive';

// The page follows a running install with an event stream; this test has no server to stream from.
class QuietEventSource {
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(): void {}
  close(): void {}
}

beforeEach(() => vi.stubGlobal('EventSource', QuietEventSource));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const progress = (over: Record<string, unknown> = {}) => ({ bytes_done: null, bytes_total: null, rate_bps: null, eta_s: null, indeterminate: true, elapsed_s: 0, lines: 0, last_line: null, attempt: 1, ...over });
const step = (over: Record<string, unknown> = {}) => ({ index: 0, title: 'Build AutoDock-GPU for your GPU', status: 'running', phase: 'compiling', started_at: null, finished_at: null, duration_s: null, progress: progress(), ...over });
const part = (id: string, title: string, over: Record<string, unknown> = {}) => ({ id, title, status: 'installed', waiting_for: null, step_index: null, steps: [], error: null, smoke_test: null, duration_s: null, ...over });

/** One part done in 30 s, one compiling for 200 s so far: the server has measured 230 s of work. The timestamp it wrote is years ago, on a clock this browser does not share. */
const compiling = (over: Record<string, unknown> = {}) => ({
  id: 'inst-1',
  plan_hash: 'h',
  status: 'running',
  result: null,
  source: 'browser',
  pid: 1,
  started_at: '2020-01-01T00:00:00.000Z',
  finished_at: null,
  prefix: '~/.ligandry',
  dry_run: false,
  components: [
    part('core', 'Ligandry core', { steps: [step({ status: 'ok', phase: 'unpacking', duration_s: 30, progress: progress({ indeterminate: false, elapsed_s: 30 }) })], duration_s: 30 }),
    part('autodock-gpu', 'AutoDock-GPU', { status: 'running', steps: [step({ progress: progress({ elapsed_s: 200, lines: 412 }) })] }),
    part('sample-data', 'Example data', { status: 'waiting' }),
  ],
  progress: { fraction: null, indeterminate: true, eta_s: null, label: 'Building', weighted_by: 'bytes_and_duration' },
  needs_input: null,
  stall: null,
  can_run_example: false,
  last_event_seq: 9,
  epoch: 1,
  log_path: '~/.ligandry/logs/install-inst-1.log',
  ...over,
});

async function open(snapshot: unknown) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    const answers: Record<string, unknown> = {
      '/api/install/{id}': snapshot,
      '/api/system': { gpus: [] },
      '/api/components': [],
      '/api/profiles': { profiles: [] },
    };
    if (!(path in answers)) throw new Error(`unexpected GET ${path}`);
    return { data: answers[path], error: undefined, response: new Response(null, { status: 200 }) };
  }) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  const install = createRoute({ getParentRoute: () => root, path: '/setup/install/$installId', component: SetupInstallPage });
  const router = createRouter({ routeTree: root.addChildren([install]), history: createMemoryHistory({ initialEntries: ['/setup/install/inst-1'] }) });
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
  await screen.findByRole('progressbar', { name: 'Installing' });
}

it('the elapsed time of a bar with no percentage is the server\'s: the finished steps and the running one, not this clock minus a timestamp', async () => {
  await open(compiling());
  // 30 s + 200 s = 3 min 50 s, though the install says it started in 2020.
  const bar = screen.getByRole('progressbar', { name: 'Installing' });
  expect(bar.getAttribute('aria-valuetext')?.replace(/\s/g, ' ')).toBe('working, 3 min 50 s so far'); // (the units are set off with no-break spaces)
});

it('installWorkedSeconds adds what the finished steps took to what the running one has run, and counts a step that has not started as nothing', () => {
  const doc = compiling() as unknown as Parameters<typeof installWorkedSeconds>[0];
  expect(installWorkedSeconds(doc)).toBe(230);
  const waitingOnly = { ...doc, components: [part('a', 'A', { status: 'waiting', steps: [step({ status: 'waiting', progress: progress({ elapsed_s: 0 }) })] })] } as unknown as typeof doc;
  expect(installWorkedSeconds(waitingOnly)).toBe(0);
  const retrying = { ...doc, components: [part('a', 'A', { status: 'running', steps: [step({ status: 'retrying', progress: progress({ elapsed_s: 12 }) })] })] } as unknown as typeof doc;
  expect(installWorkedSeconds(retrying)).toBe(12);
});

// H7 (c): the page said Pause was "not available while a part waits for the system step", because the server used to report `needs_input` before `paused`. The state document now
// puts `cancelling` first, then `paused`, then `needs_input` (N077): a pause during the wait is accepted (`POST /api/install/{id}/pause` answers 202 for `needs_input`) and the
// install then reads `paused`, which the page answers with Resume while the open system step stays on the page. So Pause is offered while a part waits, and is disabled only while stopping.
it('while a part waits for the system step, Pause is offered with no reason, and pressing it asks the server to pause', async () => {
  const post = vi.spyOn(api, 'POST').mockResolvedValue({ data: { ok: true, at: 'step_boundary', waiting_for: { component: 'autodock-gpu', step: 0 } }, error: undefined, response: new Response(null, { status: 202 }) } as never);
  await open(compiling({ status: 'needs_input' }));
  const pause = screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement;
  expect(pause.disabled).toBe(false);
  expect(screen.queryByText('Not available while a part waits for the system step below.')).toBeNull();
  expect(screen.queryByText('Stopping after this part...')).toBeNull();
  pause.click();
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/install/{id}/pause', expect.objectContaining({ params: { path: { id: 'inst-1' } } })));
});

it('a pause during the wait is a paused install: Resume is offered, not Pause', async () => {
  await open(compiling({ status: 'paused' }));
  expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
});

it('while the install is stopping, Pause says that', async () => {
  await open(compiling({ status: 'cancelling' }));
  expect((screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText('Stopping after this part...').length).toBeGreaterThan(0);
  expect(screen.queryByText('Not available while a part waits for the system step below.')).toBeNull();
});

it('while it runs, Pause is offered with no reason', async () => {
  await open(compiling());
  expect((screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(false);
});
