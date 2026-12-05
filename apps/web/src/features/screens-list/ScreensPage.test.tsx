// SCREENS (UX_SPEC 7.5): a screen or a draft can be removed from the list, and nothing goes without a dialog that says what goes (the preview
// of `DELETE /api/runs/{id}?preview=1`) and a button that names it. The list says it could not load instead of saying it is empty.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, keys } from '../../shared/api';
import { formatBytes } from '../../shared/lib';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ScreensPage } from './ScreensPage';

afterEach(() => vi.restoreAllMocks());

const run = (id: string, name: string, status = 'done') => ({ id, name, status, engines: ['gnina'], molecules: 12, created_at: '2026-12-01T10:00:00.000Z', duration_s: 90, flags: 0, record_hash: 'ab'.repeat(32) });
const draft = (id: string, name: string) => ({ id, name, status: 'draft', updated_at: '2026-12-02T10:00:00.000Z', needs_you: 0 });
const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const serverDown = () => new AppError({ code: 'SERVER', status: 500, title: 'The server could not answer.' });

interface World {
  runs: unknown[];
  drafts: unknown[];
}

/** A server that answers `GET /api/runs` and `GET /api/drafts` from `world`, and the two DELETEs (the preview and the real one) by changing it. */
function server(world: World, over: { runs?: () => unknown; drafts?: () => unknown } = {}) {
  const get = vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/runs') return over.runs ? over.runs() : ok(world.runs);
    if (path === '/api/drafts') return over.drafts ? over.drafts() : ok({ rows: world.drafts, total: world.drafts.length, next_cursor: null });
    throw new Error(`unexpected GET ${path}`);
  }) as never);
  const del = vi.spyOn(api, 'DELETE').mockImplementation((async (path: string, init: { params: { path: { id: string }; query?: { preview?: number } } }) => {
    const id = init.params.path.id;
    if (path === '/api/runs/{id}') {
      if (init.params.query?.preview) return ok({ frees_bytes: 4_200_000, keeps: ['the molecule set', 'the target', 'the map cache'] });
      world.runs = world.runs.filter((r) => (r as { id: string }).id !== id);
      return ok({ ok: true, freed_bytes: 4_200_000 });
    }
    if (path === '/api/drafts/{id}') {
      world.drafts = world.drafts.filter((d) => (d as { id: string }).id !== id);
      return ok({ ok: true });
    }
    throw new Error(`unexpected DELETE ${path}`);
  }) as never);
  return { get, del };
}

async function open() {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({ getParentRoute: () => root, path: '/screens', component: ScreensPage });
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ['/screens'] }) });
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
  return { client, router };
}

describe('deleting a screen', () => {
  it('asks the server what deleting frees, shows it, and deletes only after the confirmation', async () => {
    const world: World = { runs: [run('run-1', 'First screen'), run('run-2', 'Second screen')], drafts: [] };
    const { del } = server(world);
    const { client } = await open();
    await screen.findByText('First screen');
    const invalidated = vi.spyOn(client, 'invalidateQueries');

    await userEvent.click(screen.getByRole('button', { name: 'Delete screen First screen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete First screen?' });
    // The first request is the preview and deletes nothing.
    // (the size is written with a no-break space; the matcher reads spaces as one kind)
    const size = formatBytes(4_200_000).replace(/\s/g, ' ');
    await within(dialog).findByText(`Delete 1 screen and ${size}? Molecule sets and targets they used are kept.`);
    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0]?.[0]).toBe('/api/runs/{id}');
    expect(del.mock.calls[0]?.[1]).toEqual({ params: { path: { id: 'run-1' }, query: { preview: 1 } } });
    expect(world.runs).toHaveLength(2);
    expect(dialog.textContent).toContain('cannot be undone');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete this screen permanently' }));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(2));
    expect(del.mock.calls[1]?.[1]).toEqual({ params: { path: { id: 'run-1' } } });
    // The row goes, the dialog closes, one sentence says so, and what the screen used (targets, sets, drafts) is asked again.
    await waitFor(() => expect(screen.queryByText('First screen')).toBeNull());
    expect(screen.getByText('Second screen')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('Screen deleted.')).toBeTruthy();
    const refreshed = invalidated.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    for (const key of [keys.runs(), keys.drafts(), keys.receptors(), keys.libraries()]) expect(refreshed).toContain(JSON.stringify(key));
  });

  it('Cancel deletes nothing', async () => {
    const world: World = { runs: [run('run-1', 'First screen')], drafts: [] };
    const { del } = server(world);
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete screen First screen' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText(/Delete 1 screen and/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(del).toHaveBeenCalledTimes(1); // only the preview
    expect(world.runs).toHaveLength(1);
  });

  it('a screen that is running cannot be deleted: the button says why, and nothing is sent', async () => {
    const world: World = { runs: [run('run-1', 'Busy screen', 'running'), run('run-2', 'Waiting screen', 'queued'), run('run-3', 'Paused screen', 'paused')], drafts: [] };
    const { del } = server(world);
    await open();
    await screen.findByText('Busy screen');
    for (const name of ['Busy screen', 'Waiting screen', 'Paused screen']) {
      expect((screen.getByRole('button', { name: `Delete screen ${name}` }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getAllByText('Stop it first.')).toHaveLength(3);
    expect(del).not.toHaveBeenCalled();
  });

  it('a screen that stopped, failed or was interrupted can be deleted', async () => {
    const world: World = { runs: [run('run-1', 'Stopped screen', 'stopped'), run('run-2', 'Failed screen', 'failed'), run('run-3', 'Cut screen', 'interrupted')], drafts: [] };
    server(world);
    await open();
    await screen.findByText('Stopped screen');
    for (const name of ['Stopped screen', 'Failed screen', 'Cut screen']) {
      expect((screen.getByRole('button', { name: `Delete screen ${name}` }) as HTMLButtonElement).disabled).toBe(false);
    }
  });

  it('when the preview cannot be had, the dialog says so and offers no way to delete blind', async () => {
    const world: World = { runs: [run('run-1', 'First screen')], drafts: [] };
    server(world);
    const del = vi.spyOn(api, 'DELETE').mockRejectedValue(new AppError({ code: 'NOT_FOUND', status: 404, title: 'That screen is gone.' }));
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete screen First screen' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('That screen is gone.');
    expect(within(dialog).queryByRole('button', { name: 'Delete this screen permanently' })).toBeNull();
    expect(del).toHaveBeenCalledTimes(1);
  });

  it('when the server refuses the delete (it started running meanwhile), the dialog shows why and nothing is removed from the list', async () => {
    const world: World = { runs: [run('run-1', 'First screen')], drafts: [] };
    const { del } = server(world);
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete screen First screen' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText(/Delete 1 screen and/);
    del.mockRejectedValueOnce(new AppError({ code: 'RUN_ACTIVE', status: 409, title: 'This screen is running; stop it before deleting it.' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete this screen permanently' }));
    await within(dialog).findByText('This screen is running; stop it before deleting it.');
    expect(screen.getByText('First screen')).toBeTruthy();
  });
});

describe('discarding a draft', () => {
  it('asks first, says what is kept, and sends one DELETE for the draft after the confirmation', async () => {
    const world: World = { runs: [], drafts: [draft('d-1', 'Half-made screen'), draft('d-2', 'Other draft')] };
    const { del } = server(world);
    await open();
    await screen.findByText('Half-made screen');
    await userEvent.click(screen.getByRole('button', { name: 'Discard draft Half-made screen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Discard Half-made screen?' });
    expect(del).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('The target and the molecule set it uses are kept.');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard this draft' }));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    expect(del.mock.calls[0]?.[0]).toBe('/api/drafts/{id}');
    expect(del.mock.calls[0]?.[1]).toEqual({ params: { path: { id: 'd-1' } } });
    await waitFor(() => expect(screen.queryByText('Half-made screen')).toBeNull());
    expect(screen.getByText('Other draft')).toBeTruthy();
    expect(await screen.findByText('Draft discarded.')).toBeTruthy();
  });
});

describe('when the lists cannot be loaded', () => {
  it('does not say there are no screens: it says what failed, and Try again asks for both lists again', async () => {
    const world: World = { runs: [], drafts: [] };
    const { get } = server(world, { runs: () => Promise.reject(serverDown()), drafts: () => Promise.reject(serverDown()) });
    await open();
    await screen.findByText('The server could not answer.');
    expect(screen.queryByText('No screens yet.')).toBeNull();
    const asked = (path: string) => get.mock.calls.filter((c) => c[0] === path).length;
    expect(asked('/api/runs')).toBe(1);
    expect(asked('/api/drafts')).toBe(1);

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(asked('/api/runs')).toBe(2));
    await waitFor(() => expect(asked('/api/drafts')).toBe(2));
  });

  it('when only the drafts fail, the screens are listed, the failure is said, and Try again asks for the drafts', async () => {
    const world: World = { runs: [run('run-1', 'First screen')], drafts: [] };
    const { get } = server(world, { drafts: () => Promise.reject(serverDown()) });
    await open();
    await screen.findByText('First screen');
    await screen.findByText('The server could not answer.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(get.mock.calls.filter((c) => c[0] === '/api/drafts')).toHaveLength(2));
  });

  it('when the screens fail and the drafts are none, it still does not claim the list is empty', async () => {
    const world: World = { runs: [], drafts: [] };
    server(world, { runs: () => Promise.reject(serverDown()) });
    await open();
    await screen.findByText('The server could not answer.');
    expect(screen.queryByText('No screens yet.')).toBeNull();
  });

  it('says there are no screens once both lists loaded and are empty', async () => {
    server({ runs: [], drafts: [] });
    await open();
    expect(await screen.findByText('No screens yet.')).toBeTruthy();
  });
});
