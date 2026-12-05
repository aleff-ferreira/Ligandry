// TARGETS (UX_SPEC 7.5): the empty state says "No targets yet." only about a list that loaded and is empty. When the server could not answer,
// the page says that, and never invites a person with many targets to start over.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { AppError, api, keys } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { TargetsPage } from './TargetsPage';

afterEach(() => vi.restoreAllMocks());

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const down = () => new AppError({ code: 'SERVER', status: 500, title: 'The server could not answer.' });
const target = (id: string, name: string) => ({ id, name, atoms: 1200, sha256: 'cd'.repeat(32), chains: [{ id: 'A' }], used_by: [], is_example: false });
const page = (rows: unknown[]) => ({ rows, total: rows.length, next_cursor: null });

async function open() {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  const list = createRoute({ getParentRoute: () => root, path: '/targets', component: TargetsPage });
  const router = createRouter({ routeTree: root.addChildren([list]), history: createMemoryHistory({ initialEntries: ['/targets'] }) });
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

it('does not say "No targets yet." next to the error: only the failure is said, and Try again asks again', async () => {
  const get = vi.spyOn(api, 'GET').mockRejectedValueOnce(down());
  await open();
  await screen.findByText('The server could not answer.');
  expect(screen.queryByText('No targets yet.')).toBeNull();

  get.mockResolvedValue(ok(page([])));
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  // Once the list has loaded and is empty, saying so is true.
  expect(await screen.findByText('No targets yet.')).toBeTruthy();
  expect(screen.queryByText('The server could not answer.')).toBeNull();
  expect(get).toHaveBeenCalledTimes(2);
});

it('keeps the targets it has shown when a later refresh fails, and says the refresh failed', async () => {
  const get = vi.spyOn(api, 'GET').mockResolvedValue(ok(page([target('t1', 'Trypanothione reductase')])));
  const { client } = await open();
  await screen.findByText('Trypanothione reductase');

  get.mockRejectedValue(down());
  await client.invalidateQueries({ queryKey: keys.receptors() });
  await screen.findByText('The server could not answer.');
  expect(screen.getByText('Trypanothione reductase')).toBeTruthy();
  expect(screen.queryByText('No targets yet.')).toBeNull();
});

it('says "No targets yet." when the server answers with none', async () => {
  vi.spyOn(api, 'GET').mockResolvedValue(ok(page([])));
  await open();
  expect(await screen.findByText('No targets yet.')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('The server could not answer.')).toBeNull());
});
