// The session bootstrap (UX_SPEC 2.4, 3.5 SEC-2 and SEC-3): the one-time token travels only in the URL fragment,
// is posted once to POST /api/session, and the fragment is removed with history.replaceState. The page then probes
// GET /api/system: 401 means "not signed in" (2.9), a network failure means "Ligandry is not responding".
import { api, asAppError, featuresOf, unwrap, type SystemDoc } from '../shared/api';

export type SessionState = { kind: 'signed_in'; system: SystemDoc } | { kind: 'not_signed_in' } | { kind: 'server_down'; message: string };

export function tokenFromFragment(hash: string): string | null {
  const m = hash.match(/^#(?:.*&)?t=([^&]+)/);
  return m ? decodeURIComponent(m[1]!) : null;
}

export async function bootstrapSession(): Promise<SessionState> {
  const token = typeof window !== 'undefined' ? tokenFromFragment(window.location.hash) : null;
  if (token) {
    try {
      await api.POST('/api/session', { body: { token } });
    } catch (error) {
      const e = asAppError(error);
      if (e.isNetwork) return { kind: 'server_down', message: e.title };
      // An already-used or expired token answers 401; the probe below shows the "not signed in" page (SEC-6).
    } finally {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }
  try {
    const system = unwrap(await api.GET('/api/system'));
    return { kind: 'signed_in', system };
  } catch (error) {
    const e = asAppError(error);
    if (e.isNotSignedIn) return { kind: 'not_signed_in' };
    if (e.isNetwork) return { kind: 'server_down', message: e.title };
    // Any other failure still lets the page open: the features that need the system document show their own error.
    return { kind: 'signed_in', system: { os: 'linux', distro: '', arch: '', wsl: false, python: '', cpu_count: 0, gpus: [], tools: {}, features: {} } };
  }
}

export function flagsOf(state: SessionState): Record<string, boolean> {
  return state.kind === 'signed_in' ? featuresOf(state.system) : {};
}
