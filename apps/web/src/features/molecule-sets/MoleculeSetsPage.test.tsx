// MOLECULES (UX_SPEC 7.5): the empty state says "No molecule sets yet." only about a list that loaded and is empty. When the server could not
// answer, the page says that, and never invites a person with many sets to start over.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { AppError, api, keys } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { MoleculeSetsPage } from './MoleculeSetsPage';

afterEach(() => vi.restoreAllMocks());

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const down = () => new AppError({ code: 'SERVER', status: 500, title: 'The server could not answer.' });
const set = (id: string, name: string) => ({ id, name, total: 40, molecule_class: 'small_molecule', n_errors: 0, used_by: [] });

async function open() {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  const list = createRoute({ getParentRoute: () => root, path: '/molecules', component: MoleculeSetsPage });
  const router = createRouter({ routeTree: root.addChildren([list]), history: createMemoryHistory({ initialEntries: ['/molecules'] }) });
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
  return { client };
}

it('does not say "No molecule sets yet." next to the error: only the failure is said, and Try again asks again', async () => {
  const get = vi.spyOn(api, 'GET').mockRejectedValueOnce(down());
  await open();
  await screen.findByText('The server could not answer.');
  expect(screen.queryByText('No molecule sets yet.')).toBeNull();

  get.mockResolvedValue(ok([]));
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No molecule sets yet.')).toBeTruthy();
  expect(screen.queryByText('The server could not answer.')).toBeNull();
  expect(get).toHaveBeenCalledTimes(2);
});

it('keeps the sets it has shown when a later refresh fails, and says the refresh failed', async () => {
  const get = vi.spyOn(api, 'GET').mockResolvedValue(ok([set('s1', 'Fragment library')]));
  const { client } = await open();
  await screen.findByText('Fragment library');

  get.mockRejectedValue(down());
  await client.invalidateQueries({ queryKey: keys.libraries() });
  await screen.findByText('The server could not answer.');
  expect(screen.getByText('Fragment library')).toBeTruthy();
  expect(screen.queryByText('No molecule sets yet.')).toBeNull();
});

it('says "No molecule sets yet." when the server answers with none', async () => {
  vi.spyOn(api, 'GET').mockResolvedValue(ok([]));
  await open();
  expect(await screen.findByText('No molecule sets yet.')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('The server could not answer.')).toBeNull());
});
