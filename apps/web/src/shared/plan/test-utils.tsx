// Helpers for the component tests of this folder (and the features that render inside the frame): a memory router, a Query client
// and a wizard store whose transport the test controls. Not part of the public surface and never imported by the application.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ToastProvider, TooltipProvider } from '../ui';

export function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } } });
}

/** Renders a page where the application would: inside a router (at `path`), a Query client, tooltips and toasts. Resolves once the route is drawn. */
export async function renderPage(ui: ReactElement, options: { path?: string; client?: QueryClient } = {}) {
  const client = options.client ?? newQueryClient();
  // The router restores the scroll position on every navigation; jsdom has no layout and prints a warning for each call.
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '$', component: () => ui });
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: [options.path ?? '/screens/new/engines'] }) });
  const utils = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  return { ...utils, router, client };
}
