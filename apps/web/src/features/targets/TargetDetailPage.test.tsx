// @copy-domains: plan
// TARGETS detail (UX_SPEC 4.1, 2.9): deleting a prepared protein is permanent, so the button only asks; the dialog names what goes (the files,
// the saved pockets), what still refers to it (drafts), and its own button says what it does. A target a screen uses cannot be deleted, and
// the page says where those screens are.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, keys } from '../../shared/api';
import { formatBytes } from '../../shared/lib';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { TargetDetailPage } from './TargetDetailPage';

const ID = 'tgt-1';

const pocket = (id: string, name: string) => ({ id, name, center: [1, 2, 3], size: [20, 20, 20] });

const receptor = (over: Record<string, unknown> = {}) =>
  ({
    id: ID,
    name: 'Trypanothione reductase',
    filename: 'tr.pdb',
    sha256: 'ab'.repeat(32),
    size_bytes: 1_234_567,
    atoms: 14_938,
    is_example: false,
    chains: [{ id: 'A', kind: 'protein', residues: 487 }],
    hetero: [],
    waters: { count: 0, choice: 'remove' },
    pockets: [pocket('p1', 'Active site'), pocket('p2', 'Dimer interface')],
    used_by: [],
    prepared: null,
    ...over,
  }) as never;

const draft = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, status: 'draft', target: { receptor_id: ID }, molecules: { library_id: null }, ...over });

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

async function open(doc: unknown, drafts: unknown[] = []) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  client.setQueryData(keys.receptor(ID), doc as never);
  client.setQueryData(keys.drafts(), { rows: drafts, total: drafts.length, next_cursor: null } as never);
  const root = createRootRoute({ component: Outlet });
  const detail = createRoute({ getParentRoute: () => root, path: '/targets/$id', component: TargetDetailPage });
  const list = createRoute({ getParentRoute: () => root, path: '/targets', component: () => <p>the list of targets</p> });
  const screens = createRoute({ getParentRoute: () => root, path: '/screens', component: () => <p>the list of screens</p> });
  const router = createRouter({ routeTree: root.addChildren([detail, list, screens]), history: createMemoryHistory({ initialEntries: [`/targets/${ID}`] }) });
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
  await screen.findByRole('heading', { level: 1, name: 'Trypanothione reductase' });
  return { router, client };
}

beforeEach(() => {
  // The page reads the cleaned structure for the viewer; the answer is not what these tests are about.
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }));
});
afterEach(() => vi.restoreAllMocks());

describe('Delete target', () => {
  it('only asks on the first click: nothing is deleted until the dialog is confirmed, and the dialog names what goes', async () => {
    const del = vi.spyOn(api, 'DELETE').mockResolvedValue(ok({ ok: true, freed_bytes: 1 }));
    const { router } = await open(receptor(), [draft('d1', 'First try'), draft('d2', 'Other protein', { target: { receptor_id: 'tgt-2' } })]);

    await userEvent.click(screen.getByRole('button', { name: 'Delete target' }));
    expect(del).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: 'Delete Trypanothione reductase?' });
    // What is deleted: the file with its size, the copies, the saved pockets by number.
    expect(dialog.textContent).toContain(formatBytes(1_234_567));
    expect(within(dialog).getByText('2 saved pockets go with it.')).toBeTruthy();
    // What still refers to it: only the draft that uses this target, by name; the other protein's draft is not mentioned.
    expect(dialog.textContent).toContain('First try');
    expect(dialog.textContent).not.toContain('Other protein');
    expect(dialog.textContent).toContain('cannot be undone');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete this target permanently' }));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    expect(del.mock.calls[0]?.[0]).toBe('/api/receptors/{id}');
    expect(del.mock.calls[0]?.[1]).toEqual({ params: { path: { id: ID } } });
    await waitFor(() => expect(router.state.location.pathname).toBe('/targets'));
  });

  it('Cancel closes the dialog and deletes nothing', async () => {
    const del = vi.spyOn(api, 'DELETE').mockResolvedValue(ok({ ok: true, freed_bytes: 1 }));
    const { router } = await open(receptor());
    await userEvent.click(screen.getByRole('button', { name: 'Delete target' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(del).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe(`/targets/${ID}`);
  });

  it('says nothing about drafts or pockets that do not exist, and uses the singular for one', async () => {
    vi.spyOn(api, 'DELETE').mockResolvedValue(ok({ ok: true, freed_bytes: 1 }));
    await open(receptor({ pockets: [pocket('p1', 'Active site')] }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete target' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('1 saved pocket goes with it.')).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/draft/i);
  });

  it('when the server refuses (a screen started meanwhile) the dialog closes and the refusal is shown on the page', async () => {
    const refused = new AppError({ code: 'REFERENCED', status: 409, title: 'This target is used by 1 screen: Example.' });
    const del = vi.spyOn(api, 'DELETE').mockRejectedValue(refused);
    const { router } = await open(receptor());
    await userEvent.click(screen.getByRole('button', { name: 'Delete target' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete this target permanently' }));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    await screen.findByText('This target is used by 1 screen: Example.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe(`/targets/${ID}`);
  });

  it('a target a screen uses cannot be deleted: the reason is printed, it is right for one screen, and it points to the Screens page', async () => {
    const del = vi.spyOn(api, 'DELETE').mockResolvedValue(ok({ ok: true, freed_bytes: 1 }));
    const { router } = await open(receptor({ used_by: [{ run_id: 'r1', name: 'Example', status: 'done' }] }));
    const button = screen.getByRole('button', { name: 'Delete target' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Used by 1 screen; delete that screen first.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Open Screens' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/screens'));
    expect(del).not.toHaveBeenCalled();
  });
});
