// @copy-domains: plan
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { AppError, api, keys } from '../../shared/api';
import { apiTransport, planFixtures } from '../../shared/plan';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { MoleculeSetDetailPage } from './MoleculeSetDetailPage';

afterEach(() => vi.restoreAllMocks());

it('shows the real library response and starts a separate draft with its selected set', async () => {
  const id = 'a123456789ef';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(keys.library(id, {}), {
    id, name: 'Reviewed states', total: 2,
    ligands: [
      { name: 'acid', smiles: 'CC(=O)O', descriptors: { charge: 0 } },
      { name: 'acetate', smiles: 'CC(=O)[O-]', descriptors: { charge: -1 } },
    ],
  });
  const created = planFixtures.draftDoc({ id: 'new-draft' });
  const create = vi.spyOn(apiTransport, 'createDraft').mockResolvedValue(created);
  const root = createRootRoute({ component: Outlet });
  const detail = createRoute({ getParentRoute: () => root, path: '/molecules/$id', component: MoleculeSetDetailPage });
  const wizard = createRoute({ getParentRoute: () => root, path: '/screens/new/molecules', component: () => null });
  const router = createRouter({
    routeTree: root.addChildren([detail, wizard]),
    history: createMemoryHistory({ initialEntries: ['/molecules/' + id] }),
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider><ToastProvider><RouterProvider router={router} /></ToastProvider></TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  expect(await screen.findByText('acetate')).toBeTruthy();
  expect(screen.getByText('Formal charge -1')).toBeTruthy();
  expect(screen.getByText('Formal charge 0')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Start screen with this set' }));
  expect(create).toHaveBeenCalledWith({ molecules: { library_id: id } });
  await waitFor(() => expect(router.state.location.search).toEqual({ draft: created.id }));
});

// ---- the page of one set, with the things around it a test controls ------------------------------------------------------------------------------

const SET = 'b9876543210a';

/** The first hundred of a big set, the way `GET /api/libraries/{id}` answers without paging: the summary and `ligands`. */
const firstHundred = (extra: Record<string, unknown> = {}) => ({
  id: SET,
  name: 'Big set',
  total: 250,
  molecule_class: 'small_molecule',
  used_by: [],
  ligands: Array.from({ length: 100 }, (_, i) => ({ name: `mol-${i + 1}`, smiles: 'CCO', descriptors: { charge: 0 } })),
  ...extra,
});

/** What `GET /api/libraries/{id}?q=…&limit=100` answers: a page of the molecules that match, with the count of all matches. */
const matches = (names: string[], total = names.length) => ({
  rows: names.map((name) => ({ name, smiles: 'CCN', descriptors: { charge: 0 } })),
  next_cursor: null,
  total,
  total_is_estimate: false,
  applied: { sort: 'seq', filter: '', q: '' },
});

const draftRef = (id: string, name: string, libraryId: string | null, status = 'draft') => ({ id, name, status, target: { receptor_id: null }, molecules: { library_id: libraryId } });

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

async function open(doc: unknown, { drafts = [] as unknown[] } = {}) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  client.setQueryData(keys.library(SET, {}), doc as never);
  client.setQueryData(keys.drafts(), { rows: drafts, total: drafts.length, next_cursor: null } as never);
  const root = createRootRoute({ component: Outlet });
  const detail = createRoute({ getParentRoute: () => root, path: '/molecules/$id', component: MoleculeSetDetailPage });
  const list = createRoute({ getParentRoute: () => root, path: '/molecules', component: () => <p>the list of molecule sets</p> });
  const screens = createRoute({ getParentRoute: () => root, path: '/screens', component: () => <p>the list of screens</p> });
  const router = createRouter({ routeTree: root.addChildren([detail, list, screens]), history: createMemoryHistory({ initialEntries: [`/molecules/${SET}`] }) });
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
  await screen.findByRole('heading', { level: 1, name: 'Big set' });
  return { router, client };
}

// ---- F183: Delete set --------------------------------------------------------------------------------------------------------------------------

it('Delete set only asks on the first click; the dialog names what goes and what refers to it, and its button says what it does', async () => {
  const del = vi.spyOn(api, 'DELETE').mockResolvedValue(ok({ ok: true }));
  const { router } = await open(firstHundred(), {
    drafts: [draftRef('d1', 'Screen of the big set', SET), draftRef('d2', 'Another set', 'other-set'), draftRef('d3', 'Done already', SET, 'started')],
  });

  await userEvent.click(screen.getByRole('button', { name: 'Delete set' }));
  expect(del).not.toHaveBeenCalled();
  const dialog = await screen.findByRole('dialog', { name: 'Delete Big set?' });
  expect(dialog.textContent).toContain('250 molecules');
  expect(dialog.textContent).toContain('cannot be undone');
  // Only a draft that is still open and uses this set is named; a draft of another set, and a started one, are not.
  expect(dialog.textContent).toContain('Screen of the big set');
  expect(dialog.textContent).not.toContain('Another set');
  expect(dialog.textContent).not.toContain('Done already');

  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete this set permanently' }));
  await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
  expect(del.mock.calls[0]?.[0]).toBe('/api/libraries/{id}');
  expect(del.mock.calls[0]?.[1]).toEqual({ params: { path: { id: SET } } });
  await waitFor(() => expect(router.state.location.pathname).toBe('/molecules'));
});

it('Delete set: Cancel deletes nothing, and a refusal by the server closes the dialog and is shown on the page', async () => {
  const del = vi.spyOn(api, 'DELETE').mockRejectedValue(new AppError({ code: 'REFERENCED', status: 409, title: 'This molecule set is used by 1 screen: Example.' }));
  const { router } = await open(firstHundred());
  await userEvent.click(screen.getByRole('button', { name: 'Delete set' }));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(del).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole('button', { name: 'Delete set' }));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete this set permanently' }));
  await screen.findByText('This molecule set is used by 1 screen: Example.');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(router.state.location.pathname).toBe(`/molecules/${SET}`);
});

it('a set a screen uses cannot be deleted: the reason is right for one screen and for several, and points to the Screens page', async () => {
  const del = vi.spyOn(api, 'DELETE').mockResolvedValue(ok({ ok: true }));
  const { router } = await open(firstHundred({ used_by: ['r1', 'r2'] }));
  expect((screen.getByRole('button', { name: 'Delete set' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('Used by 2 screens; delete those screens first.')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Open Screens' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/screens'));
  expect(del).not.toHaveBeenCalled();
});

it('the reason for one screen is in the singular', async () => {
  await open(firstHundred({ used_by: ['r1'] }));
  expect(screen.getByText('Used by 1 screen; delete that screen first.')).toBeTruthy();
});

// ---- F197: the search reaches the whole set -----------------------------------------------------------------------------------------------------

/** The server's answer to a search: `GET /api/libraries/{id}?q=…&limit=100`; the page asks once the typing has paused. */
function serverSearch(answer: (q: string) => unknown) {
  return vi.spyOn(api, 'GET').mockImplementation((async (_path: string, init?: { params?: { query?: { q?: string } } }) => ok(answer(init?.params?.query?.q ?? ''))) as never);
}

const searchBox = () => screen.getByRole('searchbox', { name: 'Search molecules by name or SMILES' });
/** Typed with no pause between the keys, so that a request per key could only come from the page, never from a slow machine. */
const typeSearch = (text: string) => userEvent.setup({ delay: null }).type(searchBox(), text);

it('searching asks the server, once the typing has paused, so a molecule beyond the first hundred is found', async () => {
  const get = serverSearch((q) => matches(q === 'mol-150' ? ['mol-150'] : []));
  await open(firstHundred());
  expect(screen.getByText('mol-1')).toBeTruthy();
  expect(screen.queryByText('mol-150')).toBeNull();

  await typeSearch('mol-150');
  expect(await screen.findByText('mol-150')).toBeTruthy();
  expect(screen.queryByText('mol-1')).toBeNull();
  // One request for the whole word, not one per key (the page also asks for the drafts, for the delete dialog; that is another path).
  const searches = get.mock.calls.filter((call) => call[0] === '/api/libraries/{id}');
  expect(searches).toHaveLength(1);
  expect(searches[0]?.[1]).toEqual({ params: { path: { id: SET }, query: { q: 'mol-150', limit: 100 } } });
});

it('searching with no match says so in a sentence, instead of an empty box', async () => {
  serverSearch(() => matches([]));
  await open(firstHundred());
  await typeSearch('zzz');
  expect(await screen.findByText('No molecule in this set matches “zzz”.')).toBeTruthy();
  expect(screen.queryByText('mol-1')).toBeNull();
});

it('says how many of the molecules are shown: of the set while it is not searched, of the matches while it is', async () => {
  serverSearch(() => matches(Array.from({ length: 100 }, (_, i) => `hit-${i + 1}`), 137));
  await open(firstHundred());
  expect(screen.getByText('Showing 100 of 250')).toBeTruthy();
  await typeSearch('hit');
  expect(await screen.findByText('Showing 100 of 137')).toBeTruthy();
});

it('clearing the search brings the first molecules back', async () => {
  serverSearch(() => matches(['only-this']));
  await open(firstHundred());
  await typeSearch('x');
  expect(await screen.findByText('only-this')).toBeTruthy();
  await userEvent.clear(searchBox());
  expect(await screen.findByText('mol-1')).toBeTruthy();
  expect(screen.queryByText('only-this')).toBeNull();
});

it('a search the server cannot answer is said, and the first molecules are not passed off as the answer', async () => {
  vi.spyOn(api, 'GET').mockRejectedValue(new AppError({ code: 'SERVER', status: 500, title: 'The server could not search this set.' }));
  await open(firstHundred());
  await typeSearch('abc');
  expect(await screen.findByText('The server could not search this set.')).toBeTruthy();
  expect(screen.queryByText('mol-1')).toBeNull();
});
