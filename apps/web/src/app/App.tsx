// The application root (UX_SPEC 10.1, 2.9): the session bootstrap decides between the signed-in app, the not-signed-in
// page and the server-down banner; the router renders the file-based tree; the palette and the shortcut sheet live here.
import { useQuery } from '@tanstack/react-query';
import { RouterProvider, createRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { healthQuery } from '../shared/api';
import { routeTree } from '../routeTree.gen';
import { NotFound, NotSignedIn, RouteError, ServerDownBanner } from './errors/RouteError';
import { useGlobalShortcuts, ShortcutSheet } from './keyboard';
import { CommandPalette } from './palette/CommandPalette';
import { AppProviders, createQueryClient } from './providers';
import { OfflineBanner } from './shell/OfflineBanner';
import { Shell } from './shell/Shell';
import { bootstrapSession, type SessionState } from './session';

export const router = createRouter({
  routeTree,
  // The real session replaces this when `App` mounts (`RouterProvider context`); the router needs one at construction.
  context: { session: { kind: 'not_signed_in' } as SessionState },
  defaultErrorComponent: ({ error, reset }: ErrorComponentProps) => <RouteError error={error} reset={reset} />,
  defaultNotFoundComponent: () => <NotFound />,
  defaultPreload: 'intent',
  scrollRestoration: true,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

interface AppContextValue {
  session: SessionState;
  openPalette: (scope?: 'all' | 'why') => void;
  connected: boolean;
}
const AppContext = createContext<AppContextValue>({ session: { kind: 'not_signed_in' }, openPalette: () => undefined, connected: true });
export const useApp = () => useContext(AppContext);

/** Polls /api/health while the server is down and announces `Reconnected.` once it answers (2.9). */
function useConnection(initialDown: boolean): { connected: boolean; reconnected: boolean } {
  const [down, setDown] = useState(initialDown);
  const [reconnected, setReconnected] = useState(false);
  const { data, error } = useQuery({ ...healthQuery(), refetchInterval: down ? 4_000 : 15_000, retry: false });
  useEffect(() => {
    if (data && down) {
      setDown(false);
      setReconnected(true);
      window.setTimeout(() => setReconnected(false), 4_000);
    } else if (error && !down) setDown(true);
  }, [data, error, down]);
  return { connected: !down, reconnected };
}

/** Everything inside the providers: the shell chrome decides by route whether it wraps the page (Setup lives outside). */
export function Chrome({ session, children }: { session: SessionState; children: ReactNode }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<'all' | 'why'>('all');
  const [sheetOpen, setSheetOpen] = useState(false);
  const openPalette = useCallback((scope: 'all' | 'why' = 'all') => {
    setPaletteScope(scope);
    setPaletteOpen(true);
  }, []);
  const openSheet = useCallback(() => setSheetOpen(true), []);
  useGlobalShortcuts({ openPalette: () => openPalette('all'), openSheet });
  const { connected, reconnected } = useConnection(session.kind === 'server_down');
  const value = useMemo(() => ({ session, openPalette, connected }), [session, openPalette, connected]);
  return (
    <AppContext.Provider value={value}>
      {!connected || reconnected ? <ServerDownBanner reconnected={reconnected} /> : null}
      <OfflineBanner enabled={session.kind === 'signed_in'} />
      {session.kind === 'not_signed_in' ? <NotSignedIn /> : children}
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} scope={paletteScope} />
      <ShortcutSheet open={sheetOpen} onOpenChange={setSheetOpen} />
    </AppContext.Provider>
  );
}

/** The layout route's body: the shell around the page. */
export function ShellFrame({ children }: { children: ReactNode }) {
  const { session, openPalette, connected } = useApp();
  return (
    <Shell onPalette={() => openPalette('all')} onWhy={() => openPalette('why')} signedIn={session.kind === 'signed_in'} connected={connected}>
      {children}
    </Shell>
  );
}

export function App() {
  const [session, setSession] = useState<SessionState | null>(null);
  const queryClient = useMemo(() => createQueryClient(), []);
  useEffect(() => {
    let alive = true;
    void bootstrapSession().then((s) => {
      if (alive) setSession(s);
    });
    return () => {
      alive = false;
    };
  }, []);
  if (!session) return null;
  return (
    <AppProviders queryClient={queryClient} session={session}>
      <RouterProvider router={router} context={{ session }} />
    </AppProviders>
  );
}
