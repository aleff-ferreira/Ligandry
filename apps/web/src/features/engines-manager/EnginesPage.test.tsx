// @copy-domains: engines install
// ENGINES AND TOOLS, "Updates and setups" (UX_SPEC 7.1): Save my setup and Restore a setup are a pair, so what the first writes the second reads;
// and starting a restore that the server refuses says why instead of leaving a dialog that does nothing.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppError, api } from '../../shared/api';
import { saveTextFile } from '../../shared/system';
import type * as SharedSystem from '../../shared/system';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { EnginesPage } from './EnginesPage';

// Saving a file is the browser's business (a link to a blob); the test reads what the page asked it to save.
vi.mock('../../shared/system', async (importOriginal) => ({ ...(await importOriginal<typeof SharedSystem>()), saveTextFile: vi.fn() }));

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

/** What `GET /api/components/lock` answers (API_CONTRACT 4.13): the setup this computer has, as JSON. */
const LOCK = {
  version: 1,
  created_at: '2026-12-05T10:00:00.000Z',
  host: { os: 'ubuntu-24.04', arch: 'x86_64' },
  components: [{ id: 'autodock-gpu', version: '1.6', sha256: 'ab'.repeat(32), source: 'github:ccsb-scripps/AutoDock-GPU@v1.6', variant: null }],
  ligandry: '0.3.7',
};

/** What `POST /api/components/lock` answers: the plan applying that setup would run. */
const PLAN = {
  plan_hash: 'plan-1',
  can_start: true,
  blockers: [],
  totals: { parts: 1 },
  components: [{ id: 'autodock-gpu', title: 'AutoDock-GPU', download_bytes: 5 * 1024 ** 2 }],
};

beforeEach(() => {
  vi.mocked(saveTextFile).mockClear();
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('the page must read the setup through the typed client, not a raw fetch'));
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/components/lock') return ok(LOCK);
    if (path === '/api/components' || path === '/api/engines') return ok([]);
    if (path === '/api/system' || path === '/api/status') return ok({});
    throw new AppError({ code: 'SERVER', status: 500, title: 'not needed here' });
  }) as never);
});
afterEach(() => vi.restoreAllMocks());

async function open() {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({ getParentRoute: () => root, path: '/engines', component: EnginesPage });
  const install = createRoute({ getParentRoute: () => root, path: '/setup/install/$installId', component: () => <p>the install page</p> });
  const router = createRouter({ routeTree: root.addChildren([page, install]), history: createMemoryHistory({ initialEntries: ['/engines'] }) });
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
  await screen.findByRole('button', { name: 'Save my setup' });
  return { router };
}

/** A file the person picked: jsdom's File has no text(), so the content is given where the page reads it. */
function setupFile(text: string, name = 'components.lock'): File {
  const file = new File([text], name, { type: 'application/octet-stream' });
  Object.defineProperty(file, 'text', { value: async () => text });
  return file;
}

it('Save my setup writes the JSON that Restore a setup reads, and the two work together on the same file', async () => {
  const post = vi.spyOn(api, 'POST').mockResolvedValue(ok(PLAN));
  await open();

  await userEvent.click(screen.getByRole('button', { name: 'Save my setup' }));
  await waitFor(() => expect(saveTextFile).toHaveBeenCalledTimes(1));
  const [name, text] = vi.mocked(saveTextFile).mock.calls[0] ?? [];
  expect(name).toBe('components.lock');
  expect(JSON.parse(String(text))).toEqual(LOCK);

  // The file just saved is the file just restored: the page sends it to the server as the setup to plan.
  await userEvent.upload(screen.getByLabelText('Setup file'), setupFile(String(text)));
  const dialog = await screen.findByRole('dialog', { name: 'Restore components.lock' });
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0]?.[0]).toBe('/api/components/lock');
  expect(post.mock.calls[0]?.[1]).toEqual({ body: LOCK });
  expect(within(dialog).getByText('AutoDock-GPU')).toBeTruthy();
});

it('a file that is not a setup says so, without a dialog', async () => {
  vi.spyOn(api, 'POST').mockResolvedValue(ok(PLAN));
  await open();
  await userEvent.upload(screen.getByLabelText('Setup file'), setupFile('version = 1\n[[components]]\nid = "autodock-gpu"\n'));
  // The words say what to do with what exists (the file Save my setup writes), and name no command: `ligandry install` has no `--from` (H4).
  const said = await screen.findByText(/not a setup Ligandry can read/);
  expect(said.textContent).toContain('Choose a components.lock file saved with Save my setup.');
  expect(said.textContent).not.toMatch(/ligandry install|terminal/);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('when the server refuses to start the restore, the dialog stays and says why; nothing is left unhandled', async () => {
  const refused = new AppError({ code: 'E_LOCKED', status: 409, title: 'Another installation is running.', cause: 'Installation inst-3 is still running.' });
  const post = vi.spyOn(api, 'POST').mockImplementation((async (path: string) => {
    if (path === '/api/components/lock') return ok(PLAN);
    throw refused;
  }) as never);
  const { router } = await open();
  await userEvent.upload(screen.getByLabelText('Setup file'), setupFile(JSON.stringify(LOCK)));
  const dialog = await screen.findByRole('dialog', { name: 'Restore components.lock' });

  await userEvent.click(within(dialog).getByRole('button', { name: 'Install 1 part' }));
  await within(dialog).findByText('Another installation is running.');
  expect(within(dialog).getByText('Installation inst-3 is still running.')).toBeTruthy();
  expect(post.mock.calls.map((c) => c[0])).toEqual(['/api/components/lock', '/api/install']);
  expect(post.mock.calls[1]?.[1]).toEqual({ body: { plan_hash: 'plan-1', source: 'browser' } });
  expect(router.state.location.pathname).toBe('/engines');
  // The dialog can still be closed, and the person can try again.
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'Install 1 part' })).toBeTruthy();
});

it('when the restore starts, the page follows the install', async () => {
  vi.spyOn(api, 'POST').mockImplementation((async (path: string) => (path === '/api/components/lock' ? ok(PLAN) : ok({ install_id: 'inst-9', events_url: '/e', state_url: '/s', notices: [] }))) as never);
  const { router } = await open();
  await userEvent.upload(screen.getByLabelText('Setup file'), setupFile(JSON.stringify(LOCK)));
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Restore components.lock' })).getByRole('button', { name: 'Install 1 part' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/setup/install/inst-9'));
});
