// HOME (UX_SPEC 2.5): the page renders what GET /api/home says and decides nothing (AC-HOME-03). These tests pin the parts that were
// stubs: the Needs-attention strip (what it lists, that Snooze reaches the server and says when it fails, that a snoozed item is gone),
// the Workbench Bridge panels (they read the server's `bridge`, not a hard-coded "nothing is running"), and the link of a draft.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, computePoolQuery, homeQuery, type ComputePool, type HomeDoc } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { DEFAULT_APPEARANCE, useUiStore } from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { HomePage } from './HomePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
}));

type Fix = HomeDoc['attention'][number]['fix'];
const fix = (id: string, label: string, to: string): Fix => ({ id, label, kind: 'navigate', to });
const item = (id: string, code: string, text: string, over: Partial<HomeDoc['attention'][number]> = {}): HomeDoc['attention'][number] => ({
  id,
  code,
  text,
  blocking: false,
  snoozed_until: null,
  fix: fix('open', `Open ${code}`, '/engines'),
  ...over,
});

const home = (over: Partial<HomeDoc> = {}): HomeDoc => ({
  rule_id: 8,
  card: { title: 'Start a new screen', body: '', primary: fix('new', 'New screen', '/screens/new'), secondary: null, values: {} },
  attention: [],
  attention_more: 0,
  computer: { line: 'Ubuntu 24.04 (WSL2) – NVIDIA RTX 5070 Laptop, 8 GB – 444 GB free – 24 threads', details_url: '/api/system' },
  recent: [],
  drafts: [],
  engines: [{ id: 'gnina', state: 'ready' }],
  bridge: null,
  ...over,
});

async function renderHome(doc: HomeDoc, pool?: ComputePool) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(homeQuery().queryKey, doc);
  if (pool) qc.setQueryData(computePoolQuery().queryKey, pool);
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({ getParentRoute: () => root, path: '/', component: HomePage });
  const wizard = createRoute({ getParentRoute: () => root, path: '/screens/new', component: () => <div data-testid="wizard">wizard</div> });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div data-testid="stub">stub</div> });
  const router = createRouter({ routeTree: root.addChildren([index, wizard, stub]), history: createMemoryHistory({ initialEntries: ['/'] }) });
  render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  await waitFor(() => expect(document.querySelector('[data-primary-card], [data-bridge]')).not.toBeNull());   // the Bridge draws no primary card
  return { qc, router };
}

const answer = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

beforeEach(() => {
  useUiStore.setState({ appearance: { ...DEFAULT_APPEARANCE } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('the primary card and the computer', () => {
  it('prints the server card and the computer line, and the finish time of a screen in the hours it is ago', async () => {
    const finished = new Date(Date.now() - 2 * 3600_000).toISOString();            // the contract's form: UTC, milliseconds, a Z
    await renderHome(home({ recent: [{ id: 'abcdef012345', name: 'Example screen', status: 'done', finished_at: finished, flags: 3 }] }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Start a new screen');
    expect(screen.getByText('Ubuntu 24.04 (WSL2) – NVIDIA RTX 5070 Laptop, 8 GB – 444 GB free – 24 threads')).not.toBeNull();
    expect(screen.getByText(/2.h ago/)).not.toBeNull();
  });

  it('follows a draft link of the card to the wizard with the draft in the address', async () => {
    const card = { title: '“x” needs 1 decision before it can start', body: '', primary: fix('continue', 'Continue the draft', '/screens/new?draft=0123456789ab'), secondary: null, values: { n: 1 } };
    const { router } = await renderHome(home({ rule_id: 5, card }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue the draft' }));
    await waitFor(() => expect(screen.getByTestId('wizard')).not.toBeNull());
    expect(router.state.location.pathname).toBe('/screens/new');
    expect(String((router.state.location.search as { draft?: unknown }).draft)).toBe('0123456789ab');
  });
});

describe('the Needs-attention strip', () => {
  const two = home({
    attention: [item('S42:machine', 'S42', 'AutoDock-GPU was built for another card', { blocking: true }), item('ENG-STALE:gnina', 'ENG-STALE', 'GNINA was last tested 9 days ago')],
    attention_more: 1,
  });

  it('lists each item with its fix, says how many more there are, and gives a blocking item no snooze', async () => {
    await renderHome(two);
    const strip = document.querySelector('[data-attention]') as HTMLElement;
    expect(strip.getAttribute('data-attention')).toBe('3');
    const blocking = strip.querySelector('[data-notice="S42"]') as HTMLElement;
    expect(within(blocking).getByRole('button', { name: 'Open S42' })).not.toBeNull();
    expect(within(blocking).queryByRole('button', { name: 'Snooze for 7 days' })).toBeNull();
    expect(within(blocking).getByText('Cannot be snoozed')).not.toBeNull();
    const stale = strip.querySelector('[data-notice="ENG-STALE"]') as HTMLElement;
    expect(within(stale).getByRole('button', { name: 'Snooze for 7 days' })).not.toBeNull();
    expect(within(strip).getByText('and 1 more')).not.toBeNull();
  });

  it('snoozes for 7 days through the server and shows the list the server sends next', async () => {
    const { qc } = await renderHome(two);
    const post = vi.spyOn(api, 'POST').mockResolvedValue(answer({ ok: true, snoozed_until: '2026-12-12T12:00:00.000Z' }));
    const get = vi.spyOn(api, 'GET').mockResolvedValue(answer({ ...two, attention: [two.attention[0]!], attention_more: 0 }));
    await userEvent.click(screen.getByRole('button', { name: 'Snooze for 7 days' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/home/attention/{id}/snooze', { params: { path: { id: 'ENG-STALE:gnina' } }, body: { days: 7 } }));
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector('[data-notice="ENG-STALE"]')).toBeNull());
    expect((qc.getQueryData(homeQuery().queryKey) as HomeDoc).attention).toHaveLength(1);
  });

  it('says so, with the server words, when the snooze is refused, and keeps the item', async () => {
    await renderHome(two);
    vi.spyOn(api, 'POST').mockRejectedValue(
      new AppError({ code: 'E_NOT_FOUND', status: 404, title: 'That notice does not exist.', cause: "No notice has the id 'ENG-STALE:gnina'." }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Snooze for 7 days' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The notice was not snoozed');
    expect(alert.textContent).toContain('That notice does not exist.');
    expect(document.querySelector('[data-notice="ENG-STALE"]')).not.toBeNull();
  });

  it('leaves out an item that is snoozed until a later date and lists one whose snooze ran out', async () => {
    const future = new Date(Date.now() + 3 * 86400_000).toISOString();
    const past = new Date(Date.now() - 3600_000).toISOString();
    await renderHome(
      home({ attention: [item('A:x', 'A-ONE', 'hidden one', { snoozed_until: future }), item('B:x', 'B-TWO', 'shown one', { snoozed_until: past })], attention_more: 0 }),
    );
    expect(screen.queryByText('hidden one')).toBeNull();
    expect(screen.getByText('shown one')).not.toBeNull();
    expect((document.querySelector('[data-attention]') as HTMLElement).getAttribute('data-attention')).toBe('1');
  });

  it('renders no strip when nothing needs attention', async () => {
    await renderHome(home());
    expect(document.querySelector('[data-attention]')).toBeNull();
  });
});

describe('the Workbench Bridge', () => {
  const bridge = {
    needs_you: [{ id: 'a' }, { id: 'b' }],
    running: [{ id: 'abcdef012345', name: 'Busy screen', status: 'running', paused: false, engine: 'gnina', done: 4, total: 10 }],
    devices: [{ index: 0, id: 'gpu-0-aaaa1111', name: 'NVIDIA RTX 5070 Laptop', memory_mb: 8151, memory_free_mb: 6000, utilisation_pct: 37, unavailable_reason: null }],
    storage: { data_free_bytes: 444 * 1024 ** 3, data_total_bytes: 1000 * 1024 ** 3, prefix_free_bytes: 444 * 1024 ** 3, warning: null, path: '~/.local/share/ligandry' },
    install: null,
  };

  it('shows the running screens, the devices, the storage and the decisions the server sent', async () => {
    useUiStore.setState({ appearance: { ...DEFAULT_APPEARANCE, layout: 'workbench', home: 'bridge' } });
    await renderHome(home({ bridge: bridge as never }));
    const panel = (title: string) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement;
    expect(within(panel('Running')).getByText('Busy screen: 4 of 10')).not.toBeNull();
    expect(within(panel('Running')).queryByText('Nothing is running.')).toBeNull();
    expect(within(panel('Devices')).getByText(/NVIDIA RTX 5070 Laptop/)).not.toBeNull();
    expect(within(panel('Devices')).getByText(/37% busy/)).not.toBeNull();
    expect(within(panel('Storage')).getByText(/444\sGB free of 1,?000\sGB on ~\/\.local\/share\/ligandry/)).not.toBeNull();   // the unit follows a no-break space
    expect(within(panel('Needs you')).getByText('2 need you')).not.toBeNull();
    expect(within(panel('Install')).getByText('No installation in progress.')).not.toBeNull();
  });

  it('falls back to the computer line when the server sent no panels, and never claims there is no graphics card', async () => {
    useUiStore.setState({ appearance: { ...DEFAULT_APPEARANCE, layout: 'workbench', home: 'bridge' } });
    await renderHome(home({ bridge: null }));
    const panel = (title: string) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement;
    expect(within(panel('Devices')).getByText(/NVIDIA RTX 5070 Laptop/)).not.toBeNull();
    expect(within(panel('Storage')).getByText(/444 GB free/)).not.toBeNull();
    expect(screen.queryByText('No graphics card')).toBeNull();
  });

  it('says what is installing when an install is running, and "nothing is running" only when nothing is', async () => {
    useUiStore.setState({ appearance: { ...DEFAULT_APPEARANCE, layout: 'workbench', home: 'bridge' } });
    const install = { id: 'def456def456', status: 'running', components: [{ id: 'gnina', title: 'GNINA', status: 'running' }], progress: { fraction: 0.43, indeterminate: false, label: 'Installing GNINA' } };
    await renderHome(home({ bridge: { ...bridge, running: [], install } as never }));
    const panel = (title: string) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement;
    expect(within(panel('Install')).getByText(/Installing GNINA/)).not.toBeNull();
    expect(within(panel('Install')).getByText(/43%/)).not.toBeNull();
    expect(within(panel('Running')).getByText('Nothing is running.')).not.toBeNull();
  });
});

describe('the registered workstation pool', () => {
  it('never queries hosted capacity on desktop', async () => {
    vi.stubEnv('VITE_LIGANDRY_HOSTED', '0');
    const { qc } = await renderHome(home());
    expect(qc.getQueryState(computePoolQuery().queryKey)?.fetchStatus).toBe('idle');
    expect(document.querySelector('[data-compute-pool]')).toBeNull();
  });

  it('discloses worker availability, memory and local fallback on demand', async () => {
    vi.stubEnv('VITE_LIGANDRY_HOSTED', '1');
    await renderHome(home(), {
      checked: 1700000000, ready: 1, total: 2, nodes: [
        { name: 'First worker', online: true, cpu_threads: 16, ram_mib: 32768, gpus: [
          { index: 0, name: 'Card A', memory_mib: 16384, ready: false },
          { index: 1, name: 'Card B', memory_mib: 24576, ready: true },
        ] },
        { name: 'Second worker', online: false, gpus: [] },
      ],
    });
    const label = screen.getByText('Remote GPUs · 1 of 2 ready');
    const details = label.closest('details');
    expect(details?.open).toBe(false);
    await userEvent.click(label);
    expect(details?.open).toBe(true);
    expect(screen.getByText('16 CPU threads · 32 GiB RAM')).not.toBeNull();
    expect(screen.getByText('Offline')).not.toBeNull();
    expect(screen.getByText('Unavailable')).not.toBeNull();
    expect(screen.getByText('24 GiB')).not.toBeNull();
    expect(screen.getByText(/the job can use the coordinator/)).not.toBeNull();
    await userEvent.click(label);
    expect(details?.open).toBe(false);
  });

  it('does not mistake a stale snapshot for available GPUs', async () => {
    vi.stubEnv('VITE_LIGANDRY_HOSTED', '1');
    await renderHome(home(), { checked: null, nodes: [], ready: 0, total: 0 });
    expect(screen.getByText('Remote capacity unavailable')).not.toBeNull();
    expect(document.querySelector('[data-primary-card]')).not.toBeNull();
  });
});
