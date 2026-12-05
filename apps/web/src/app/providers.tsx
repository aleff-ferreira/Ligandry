// The providers of UX_SPEC 10.1 and 10.5: Query, Motion (LazyMotion with domAnimation, MotionConfig reducedMotion="user"
// plus the app setting), Theme (the data attributes on <html>), Settings (server copy applied over the local one),
// capabilities (GET /api/system features), tooltips and toasts.
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { LazyMotion, MotionConfig } from 'motion/react';
import { useEffect, type ReactNode } from 'react';
import { settingsQuery, systemQuery, featuresOf } from '../shared/api';
import { CapabilitiesProvider, applyAppearance, useAppearanceWriter, useUiStore, type Appearance } from '../shared/shell';
import { ToastProvider, TooltipProvider } from '../shared/ui';
import type { SessionState } from './session';

/**
 * The animation features of `LazyMotion`, fetched after the first paint: a `m` component renders without them and gains
 * them when they arrive, and nothing needs them to paint. Imported statically they cost 16 KB of the 260 KB shell budget
 * (UX_SPEC 9.2); no component renders `m` yet, so nothing waits for them.
 *
 * `LazyMotion` calls this in an effect and does not catch what it rejects with, so a file that cannot be fetched (the app was upgraded under an open
 * tab, a lost connection) would be an unhandled rejection on every page load. The features are a nicety, so a failure is silent: the promise stays
 * pending and `m` components keep rendering as they are. (A file that is gone because of an upgrade also reloads the page: `staleAssets.ts`.)
 */
export const loadMotionFeatures = () => import('./motionFeatures').then((module) => module.default).catch(() => new Promise<never>(() => undefined));

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 0 },
      mutations: { retry: 0 },
    },
  });
}

/** Writes the appearance to <html> whenever it changes, and follows the browser's scheme while the theme is auto. */
function ThemeApplier() {
  const appearance = useUiStore((s) => s.appearance);
  useEffect(() => {
    applyAppearance(appearance);
  }, [appearance]);
  return null;
}

/** Reads the server settings once (7.4) and applies the appearance; later changes write through PUT (AC-SETTINGS-01). */
function SettingsSync({ enabled }: { enabled: boolean }) {
  const setAppearance = useUiStore((s) => s.setAppearance);
  const markServerSynced = useUiStore((s) => s.markServerSynced);
  const { data } = useQuery({ ...settingsQuery(), enabled });
  useEffect(() => {
    if (!data) return;
    setAppearance(data.appearance as Appearance);
    markServerSynced();
  }, [data, setAppearance, markServerSynced]);
  return null;
}

/** Keeps the capability flags fresh after the bootstrap (the system document is cached 60 s). */
function Capabilities({ session, children }: { session: SessionState; children: ReactNode }) {
  const { data } = useQuery({ ...systemQuery(), enabled: session.kind === 'signed_in', initialData: session.kind === 'signed_in' ? session.system : undefined });
  const flags = featuresOf(data ?? (session.kind === 'signed_in' ? session.system : null));
  return (
    <CapabilitiesProvider flags={flags} loaded={session.kind === 'signed_in'}>
      {children}
    </CapabilitiesProvider>
  );
}

export function AppProviders({ queryClient, session, children }: { queryClient: QueryClient; session: SessionState; children: ReactNode }) {
  const motion = useUiStore((s) => s.appearance.motion);
  return (
    <QueryClientProvider client={queryClient}>
      <LazyMotion features={loadMotionFeatures} strict>
        <MotionConfig reducedMotion={motion === 'reduce' ? 'always' : 'user'}>
          <TooltipProvider>
            <ToastProvider>
              <ThemeApplier />
              <SettingsSync enabled={session.kind === 'signed_in'} />
              <Capabilities session={session}>{children}</Capabilities>
            </ToastProvider>
          </TooltipProvider>
        </MotionConfig>
      </LazyMotion>
    </QueryClientProvider>
  );
}

// Re-exported so `app/` keeps one public surface for the shell pieces that use it (the palette, Settings).
export { useAppearanceWriter };
