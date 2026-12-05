// @copy-domains: install
// SETUP.REVIEW (UX_SPEC 3.6): the buttons that copy. "Copy as command" called navigator.clipboard.writeText bare: a page the Clipboard API is closed to (plain http on a LAN
// name, a refused permission) threw in the click handler, and a refusal was an unhandled rejection with no word (N103). The shared copy helper never throws and, when the browser
// will not copy, the message carries the command so it can be copied by hand.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, toAppError } from '../../shared/api';
import { resetSelection } from '../../shared/system';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { SetupReviewPage } from './SetupReviewPage';

const COMMAND = 'ligandry install --with autodock-gpu --yes';
const PLAN = {
  plan_hash: 'h1',
  prefix: '~/.ligandry',
  components: [{ id: 'autodock-gpu', title: 'AutoDock-GPU', why: 'Docks molecules on your GPU.', index: 0, status: 'planned', included_because: [], download_bytes: 1.6 * 1024 ** 3, disk_bytes: 2, peak_bytes: 3, seconds: null, evidence: 'estimate', hardware_bound: null, smoke_test: null, steps: [] }],
  totals: { download_bytes: 1.6 * 1024 ** 3, disk_bytes: 1.8 * 1024 ** 3, peak_bytes: 2 * 1024 ** 3, seconds: null, evidence: 'estimate', parts: 1 },
  hosts: [],
  will_not_touch: [],
  sites_offline: false,
  excluded: [],
  disk: { required_bytes: 1, margin_pct: 15, by_mount: [{ path: '~/.ligandry', required_bytes: 2 * 1024 ** 3, free_bytes: 444 * 1024 ** 3, ok: true }], options: [] },
  prerequisites: { system_step: null, blocking: [], notes: [] },
  blockers: [],
  can_start: true,
  equivalent_command: COMMAND,
  lock: {},
};
const answer = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

/** The Review page with a plan the server would answer; `post` answers the requests the page makes besides the plan (starting the install). */
async function open(post: (path: string) => unknown = () => answer({})) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/system') return answer({ gpus: [], wsl: false });
    if (path === '/api/components') return answer([]);
    throw new Error(`unexpected GET ${path}`);
  }) as never);
  vi.spyOn(api, 'POST').mockImplementation((async (path: string) => {
    if (path === '/api/install/plan') return answer(PLAN);
    return post(path);
  }) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  const review = createRoute({ getParentRoute: () => root, path: '/setup/review', component: SetupReviewPage });
  const router = createRouter({ routeTree: root.addChildren([review]), history: createMemoryHistory({ initialEntries: ['/setup/review'] }) });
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
  await screen.findByRole('button', { name: 'Copy as command' });
}

const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));

beforeEach(() => {
  resetSelection();
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  if (original) Object.defineProperty(navigator, 'clipboard', original);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
  else Reflect.deleteProperty(document, 'execCommand');
  vi.restoreAllMocks();
});

describe('Copy as command', () => {
  it('copies the command the plan is equivalent to and says Copied', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clipboard({ writeText });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Copy as command' }));
    await settle();
    expect(writeText).toHaveBeenCalledWith(COMMAND);
    expect(screen.getByText('Copied')).not.toBeNull();
  });

  it('does not leave a rejection unhandled when the browser refuses, and shows the command so that it can be copied by hand', async () => {
    clipboard({ writeText: () => Promise.reject(new Error('denied')) });
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Copy as command' }));
    await settle();
    expect(unhandled).toEqual([]);
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.getByText(`Could not copy it. Select it here and copy it yourself: ${COMMAND}`)).not.toBeNull();
  });

  it('does not throw where there is no Clipboard API (plain http on a LAN name), and uses the old route when the page has it', async () => {
    clipboard(undefined);
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Copy as command' }));
    await settle();
    expect(unhandled).toEqual([]);
    expect(exec).toHaveBeenCalledWith('copy');
    expect(screen.getByText('Copied')).not.toBeNull();
  });
});

// N078: while another installation runs, Install is refused (409 E_LOCKED) and the page says how long ago that one started. It subtracted a timestamp the server wrote from this
// browser's clock: the two clocks disagree after a sleep and on WSL2 (the server is in Linux, the browser in Windows), so the figure was wrong, by years in the worst case.
// The server has said it already, in the cause of the error, from one clock: "It started 3 min ago from the browser."
describe('the lock of another installation (N078)', () => {
  const locked = (current: Record<string, unknown>) =>
    toAppError(409, {
      error: {
        code: 'E_LOCKED',
        severity: 'blocker',
        title: 'Another installation is running',
        cause: 'It started 3 min ago from the browser.',
        effect: 'A second installation cannot start until it finishes.',
        fixes: [],
        raw: null,
        subject: { kind: 'install', id: 'inst-0' },
        request_id: 'abcd1234',
      },
      current,
    });
  const install = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Install 1 part' }));
    return (await screen.findByRole('heading', { name: 'Another installation is running' })).closest('section') as HTMLElement;
  };

  it('uses the server\'s own words for how long ago the other installation started, whatever this browser\'s clock says', async () => {
    // The timestamp is years behind this browser's clock: the old arithmetic printed a count of hours in the tens of thousands.
    await open(() => {
      throw locked({ id: 'inst-0', started_at: '2020-01-01T00:00:00.000Z', source: 'browser', pid: 4242, status: 'running' });
    });
    const card = await install();
    expect(card.textContent).toContain('It started 3 min ago from the browser.');
    expect(card.textContent).not.toMatch(/\d{2,}\s*h\b/);
    expect(within(card).getByRole('button', { name: 'Watch it' })).not.toBeNull();
  });

  it('does not make up a time when the server wrote none: the card says only what is known', async () => {
    await open(() => {
      throw toAppError(409, { error: { code: 'E_LOCKED', severity: 'blocker', title: 'Another installation is running', cause: null, effect: null, fixes: [], raw: null, subject: { kind: 'install', id: 'inst-0' }, request_id: 'x' }, current: { id: 'inst-0', source: 'terminal', pid: 1, status: 'running' } });
    });
    const card = await install();
    expect(card.textContent).not.toMatch(/started/);
  });
});
