// The application root (UX_SPEC 10.1, 2.9): the session bootstrap decides between the signed-in app, the not-signed-in
// page and the server-down banner; the router renders the file-based tree; the palette and the shortcut sheet live here.
import { RouterProvider, createRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { routeTree } from '../routeTree.gen';
import { NotFound, NotSignedIn, RouteError, ServerDownBanner } from './errors/RouteError';
import { useGlobalShortcuts, ShortcutSheet } from './keyboard';
import { CommandPalette } from './palette/CommandPalette';
import { AppProviders, createQueryClient } from './providers';
import { OfflineBanner } from './shell/OfflineBanner';
import { Shell } from './shell/Shell';
import { bootstrapSession, type SessionState } from './session';
import { useConnection } from './useConnection';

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
      {/* Reserve the notices' actual height, including wrapped text and reconnects.
          The rail and status strip must stay inside the remaining viewport. */}
      <div className="flex h-full min-h-0 flex-col">
        <div className="shrink-0">
          {!connected || reconnected ? <ServerDownBanner reconnected={reconnected} /> : null}
          <OfflineBanner enabled={session.kind === 'signed_in'} />
        </div>
        <div className="min-h-0 flex-1">{session.kind === 'not_signed_in' ? <NotSignedIn /> : children}</div>
      </div>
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
