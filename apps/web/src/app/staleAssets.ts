// A tab that was open while Ligandry was upgraded still asks for the files of the old build. Their names carry a hash (`NewPocketPage-Dx3k9a.js`),
// so the new install does not have them: a route, the motion features or a stylesheet fail to load. The browser also remembers a module that failed
// to load until the page itself is loaded again, so a retry inside the page asks for the same missing file for ever. The way out is a new page load
// (index.html is never cached, and names the files of the build that is installed), once for each missing file: a file that is really gone, in a
// damaged install, must show the error and not reload without end. The record lives in sessionStorage, which survives a reload of the tab.

/** The browsers' own words for "a file of the page could not be loaded": Chrome, Firefox, Safari, and Vite's preload of a stylesheet. */
const CHUNK_FAILED = /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css/i;

function messageOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null && 'message' in error) return String((error as { message: unknown }).message);
  return '';
}

/** Whether the error is the browser saying that a file of the page (a route, a feature, a stylesheet) could not be loaded. A failed API call is not. */
export function isChunkLoadError(error: unknown): boolean {
  return CHUNK_FAILED.test(messageOf(error));
}

/** The file the error names (its path, with no address and no query), or the message itself when the browser names none (Safari). */
export function failingAsset(error: unknown): string {
  const message = messageOf(error).trim();
  const named = message.match(/https?:\/\/[^\s'"]+|\/[^\s'"]+\.(?:m?js|tsx?|css)\b[^\s'"]*/);
  if (named) {
    try {
      return new URL(named[0], 'http://ligandry.invalid').pathname;
    } catch {
      return named[0];
    }
  }
  return message.slice(0, 160);
}

export const RELOAD_KEY = 'ligandry.stale-asset-reloads';
/** How many files are kept on record. */
const REMEMBERED = 24;
/** At most this many reloads in this many milliseconds, whichever files are named: a build that is broken as a whole must not reload without end. */
const BURST = 3;
const BURST_MS = 60_000;

interface Reloaded {
  asset: string;
  at: number;
}

function readRecord(stored: string | null): Reloaded[] {
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is Reloaded => typeof entry === 'object' && entry !== null && typeof (entry as Reloaded).asset === 'string' && typeof (entry as Reloaded).at === 'number');
  } catch {
    return [];
  }
}

/** The guard as a pure function: given what is stored, the missing file and the time, whether to reload, and what to store if so. */
export function reloadDecision(stored: string | null, asset: string, now: number): { reload: boolean; stored: string } {
  const record = readRecord(stored);
  const refused = record.some((entry) => entry.asset === asset) || record.filter((entry) => now - entry.at < BURST_MS).length >= BURST;
  if (refused) return { reload: false, stored: JSON.stringify(record) };
  return { reload: true, stored: JSON.stringify([...record, { asset, at: now }].slice(-REMEMBERED)) };
}

export interface ReloadEnv {
  /** Session storage, or null where the browser keeps none (then nothing can remember that a reload happened, so nothing reloads by itself). */
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  reload: () => void;
  now: () => number;
}

export function browserEnv(): ReloadEnv {
  let storage: Storage | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  return { storage, reload: reloadPage, now: () => Date.now() };
}

/** A real navigation to the current address: the page, its router and its module graph are built again from what is installed now. */
export function reloadPage(): void {
  window.location.reload();
}

/** Reloads the page, once for the file the error names. Says whether it did; any other error, and a browser that cannot keep the record, change nothing. */
export function reloadForStaleAsset(error: unknown, env: ReloadEnv = browserEnv()): boolean {
  if (!isChunkLoadError(error) || !env.storage) return false;
  try {
    const decision = reloadDecision(env.storage.getItem(RELOAD_KEY), failingAsset(error), env.now());
    if (!decision.reload) return false;
    env.storage.setItem(RELOAD_KEY, decision.stored);
  } catch {
    return false;
  }
  env.reload();
  return true;
}

/**
 * Vite tells the page when a file it preloads cannot be loaded (`vite:preloadError`, payload = the error). The page reloads itself once for each file; the
 * event is not cancelled, so the error still reaches the router (and its error screen) in the moments before the reload happens, or when the guard refuses.
 * Returns the function that removes the listener.
 */
export function installStaleAssetReload(target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window, env?: ReloadEnv): () => void {
  const onPreloadError = (event: Event) => {
    reloadForStaleAsset((event as Event & { payload?: unknown }).payload, env);
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
}
