// The route of a page about one screen (N088). The screen is the route's `$id`. The pages used to default it to the fixture 'run-finished', so a route that named
// none showed, and asked the server for, a screen nobody chose. Without an id there is nothing to show and nothing is asked: the person goes to the list of screens.
import { Navigate, useParams } from '@tanstack/react-router';
import type { ReactNode } from 'react';

export function ScreenRoute({ children }: { children: (id: string) => ReactNode }) {
  const { id } = useParams({ strict: false }) as { id?: string };
  return id ? <>{children(id)}</> : <Navigate to="/screens" replace />;
}
