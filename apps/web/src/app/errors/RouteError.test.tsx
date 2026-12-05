// N015: the route error screen. When a file of the page is gone (Ligandry was upgraded while the tab was open), Reload used to retry inside the page and the
// browser, which remembers a module that failed to load, asked for the same missing file again; and the screen said "Ligandry is not responding", because the
// browser words the failure "Failed to fetch dynamically imported module". Now a failed file reloads the page, once by itself and every time by the button.
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter, type AnyRouter } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../shared/api';
import { RELOAD_KEY } from '../staleAssets';
import { RouteError } from './RouteError';

const chunk = () => new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:8000/assets/NewPocketPage-Dx3k9a.js');

/** The real error screen inside a real memory router; `reset` is the boundary's own. */
async function mount(error: unknown, reset: () => void = () => undefined) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const root = createRootRoute({ component: () => <RouteError error={error} reset={reset} /> });
  const router: AnyRouter = createRouter({ routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '$', component: () => null })]), history: createMemoryHistory({ initialEntries: ['/screens/new/pocket'] }) });
  const invalidate = vi.spyOn(router, 'invalidate').mockResolvedValue(undefined);
  const { unmount } = render(<RouterProvider router={router} />);
  await router.load();
  await screen.findByRole('button', { name: 'Reload this view' });
  return { router, invalidate, unmount };
}

describe('the route error screen', () => {
  const reload = vi.fn();
  beforeEach(() => {
    reload.mockReset();
    sessionStorage.clear();
    vi.stubGlobal('location', { ...window.location, reload });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('for a file of the page that could not be loaded', () => {
    it('says the page is out of date, not that Ligandry is not responding', async () => {
      await mount(chunk());
      expect(screen.getByText(/Ligandry could not load a file of this page\. It was probably updated while this tab was open/)).not.toBeNull();
      expect(screen.getByText('Reload the page. It loads the version that is installed now.')).not.toBeNull();
      expect(screen.queryByText(/not responding/i)).toBeNull();
      expect(screen.getByText(/Failed to fetch dynamically imported module: http:\/\/127\.0\.0\.1:8000\/assets\/NewPocketPage-Dx3k9a\.js/)).not.toBeNull();   // the browser's own words stay, verbatim
    });

    it('reloads the page by itself, once, for the file it names', async () => {
      const first = await mount(chunk());
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(sessionStorage.getItem(RELOAD_KEY)).toContain('/assets/NewPocketPage-Dx3k9a.js');
      // The reloaded page meets the same missing file: the error stays on screen and nothing reloads again.
      first.unmount();
      await mount(chunk());
      await act(async () => undefined);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('makes Reload a real navigation reload, at the address the person is on, not a retry inside the page that holds the failed module', async () => {
      sessionStorage.setItem(RELOAD_KEY, JSON.stringify([{ asset: '/assets/NewPocketPage-Dx3k9a.js', at: 1 }]));   // the automatic reload already happened
      const reset = vi.fn();
      const { invalidate } = await mount(chunk(), reset);
      expect(reload).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Reload this view' }));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(reset).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
    });
  });

  describe('for any other error', () => {
    it('keeps the soft retry: the boundary is reset and the router asks for its data again, and the page is not reloaded', async () => {
      const reset = vi.fn();
      const { invalidate } = await mount(new TypeError("Cannot read properties of undefined (reading 'rows')"), reset);
      await userEvent.click(screen.getByRole('button', { name: 'Reload this view' }));
      expect(reset).toHaveBeenCalledTimes(1);
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(RELOAD_KEY)).toBeNull();
    });

    it('does not reload by itself for a failed API call (the server is down: a new page would not find it either)', async () => {
      await mount(new TypeError('Failed to fetch'));
      await act(async () => undefined);
      expect(reload).not.toHaveBeenCalled();
    });

    it('shows an error object of the server as it did: its title as the cause, its effect and its way out', async () => {
      await mount(new AppError({ code: 'E_X', status: 500, title: 'The server could not read the file', effect: 'Nothing was changed.', todo: 'Choose another file.' }));
      expect(screen.getByText('The server could not read the file')).not.toBeNull();
      expect(screen.getByText('Nothing was changed.')).not.toBeNull();
      expect(screen.getByText('Choose another file.')).not.toBeNull();
      expect(screen.getByText('Code E_X, id', { exact: false })).not.toBeNull();
    });
  });
});
