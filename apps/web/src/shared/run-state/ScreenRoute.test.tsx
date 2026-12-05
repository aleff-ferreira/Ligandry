// N088: the pages of a screen took the id from the route and, without one, a fixture's: they asked the server for 'run-finished', a screen nobody chose.
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ScreenRoute } from './ScreenRoute';

async function mount(path: string, entry: string, page: (id: string) => void) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const screenRoute = createRoute({
    getParentRoute: () => root,
    path,
    component: () => (
      <ScreenRoute>
        {(id) => {
          page(id);
          return <p data-page-of={id}>page of {id}</p>;
        }}
      </ScreenRoute>
    ),
  });
  const list = createRoute({ getParentRoute: () => root, path: '/screens', component: () => <p>the list of screens</p> });
  const router = createRouter({ routeTree: root.addChildren([screenRoute, list]), history: createMemoryHistory({ initialEntries: [entry] }) });
  const view = render(<RouterProvider router={router} />);
  await router.load();
  return { ...view, router };
}

describe('ScreenRoute', () => {
  it('hands the id the route names to the page', async () => {
    const page = vi.fn();
    const { container } = await mount('/screens/$id/export', '/screens/c3c288c2716f/export', page);
    expect(container.querySelector('[data-page-of="c3c288c2716f"]')).toBeTruthy();
    expect(page).toHaveBeenCalledWith('c3c288c2716f');
  });

  it('draws nothing of the page, and asks for nothing, when the route names no screen: it goes to the list of screens', async () => {
    const page = vi.fn();
    const { router } = await mount('/export', '/export', page);
    expect(await screen.findByText('the list of screens')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/screens');
    expect(page).not.toHaveBeenCalled();
  });
});
