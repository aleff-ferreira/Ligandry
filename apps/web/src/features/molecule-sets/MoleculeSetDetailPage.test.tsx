import '../../shared/messages/domains/plan';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { keys } from '../../shared/api';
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
