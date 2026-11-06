// The route tree's root (UX_SPEC 2.3, 10.2): the providers are above the router in `app/App.tsx`, so the root route
// only carries the chrome every route shares (the palette, the shortcut sheet, the not-signed-in page and the
// server-down banner) and the route error boundary of 2.9. Each route file below is a few lines and imports one
// feature's `Page`; composition happens here and in `app/`, never between features (10.3 rule 4).
import { Outlet, createRootRouteWithContext } from '@tanstack/react-router';
import { Chrome, NotFound, RouteError, type SessionState } from '../app';

export interface RouterContext {
  session: SessionState;
}

function RootRoute() {
  const { session } = Route.useRouteContext();
  return (
    <Chrome session={session}>
      <Outlet />
    </Chrome>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootRoute,
  errorComponent: ({ error, reset }) => <RouteError error={error} reset={reset} />,
  notFoundComponent: () => <NotFound />,
});
