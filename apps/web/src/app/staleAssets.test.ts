// N015: a tab that was open while Ligandry was upgraded still asks for the files of the old build. Their names carry a hash, so the new install no
// longer has them: a route, the motion features or a stylesheet fail to load, and the browser remembers a module that failed until the page itself is
// loaded again, so the error screen's Reload asked for the same missing file for ever. The page now reloads itself, once per missing file.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RELOAD_KEY, failingAsset, installStaleAssetReload, isChunkLoadError, reloadDecision, reloadForStaleAsset, type ReloadEnv } from './staleAssets';

const chrome = new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:8000/assets/NewPocketPage-Dx3k9a.js');
const firefox = new TypeError('error loading dynamically imported module: http://127.0.0.1:8000/assets/NewPocketPage-Dx3k9a.js');
const safari = new TypeError('Importing a module script failed.');
const stylesheet = new Error('Unable to preload CSS for /assets/index-8d2f1c.css');

/** A storage that remembers in a Map, a reload that counts, and a clock the test moves. */
function env(over: Partial<ReloadEnv> = {}) {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
  const reload = vi.fn();
  const clock = { now: 1_000_000 };
  const made: ReloadEnv = { storage, reload, now: () => clock.now, ...over };
  return { env: made, reload, data, clock };
}

describe('which errors mean that a file of the page could not be loaded', () => {
  it.each([
    ['Chrome', chrome],
    ['Firefox', firefox],
    ['Safari', safari],
    ['a stylesheet Vite could not preload', stylesheet],
  ])('knows the words of %s', (_browser, error) => {
    expect(isChunkLoadError(error)).toBe(true);
  });

  it('reads the message of a thrown string or object as well', () => {
    expect(isChunkLoadError('Failed to fetch dynamically imported module: /assets/a.js')).toBe(true);
    expect(isChunkLoadError({ message: 'error loading dynamically imported module: /assets/a.js' })).toBe(true);
  });

  it.each([
    ['a failed API request: the server is down, not the page out of date', new TypeError('Failed to fetch')],
    ['a Firefox failed API request', new TypeError('NetworkError when attempting to fetch resource.')],
    ['a bug in a page', new TypeError("Cannot read properties of undefined (reading 'rows')")],
    ['nothing', undefined],
    ['null', null],
  ])('does not take %s for one', (_what, error) => {
    expect(isChunkLoadError(error)).toBe(false);
  });
});

describe('the file an error names', () => {
  it('is its path, without the address of the computer or a query', () => {
    expect(failingAsset(chrome)).toBe('/assets/NewPocketPage-Dx3k9a.js');
    expect(failingAsset(firefox)).toBe('/assets/NewPocketPage-Dx3k9a.js');
    expect(failingAsset(stylesheet)).toBe('/assets/index-8d2f1c.css');
    expect(failingAsset(new TypeError('Failed to fetch dynamically imported module: http://localhost:5173/src/routes/x.tsx?tsr-split=component&t=17'))).toBe('/src/routes/x.tsx');
  });

  it('is the message itself when the browser names no file (Safari)', () => {
    expect(failingAsset(safari)).toBe('Importing a module script failed.');
  });
});

describe('the guard: one reload for each file that is missing', () => {
  it('reloads the first time a file is missing and remembers it', () => {
    const first = reloadDecision(null, '/assets/a.js', 1000);
    expect(first.reload).toBe(true);
    expect(JSON.parse(first.stored)).toEqual([{ asset: '/assets/a.js', at: 1000 }]);
  });

  it('does not reload for the same file again, however much later (the new page asked for it too: it is really gone)', () => {
    const first = reloadDecision(null, '/assets/a.js', 1000);
    expect(reloadDecision(first.stored, '/assets/a.js', 1001).reload).toBe(false);
    expect(reloadDecision(first.stored, '/assets/a.js', 1000 + 3 * 24 * 3600_000).reload).toBe(false);
  });

  it('reloads again for another file (a later upgrade), keeping the first on record', () => {
    const first = reloadDecision(null, '/assets/a.js', 1000);
    const second = reloadDecision(first.stored, '/assets/b.js', 90_000);
    expect(second.reload).toBe(true);
    expect(JSON.parse(second.stored).map((entry: { asset: string }) => entry.asset)).toEqual(['/assets/a.js', '/assets/b.js']);
  });

  it('stops after three reloads inside a minute, whichever files are named (a build that is broken as a whole must not reload for ever)', () => {
    let stored: string | null = null;
    const answers = ['a', 'b', 'c', 'd'].map((name, i) => {
      const decision = reloadDecision(stored, `/assets/${name}.js`, 1000 + i * 1000);
      if (decision.reload) stored = decision.stored;
      return decision.reload;
    });
    expect(answers).toEqual([true, true, true, false]);
    expect(reloadDecision(stored, '/assets/d.js', 1000 + 61_000).reload).toBe(true);
  });

  it('remembers at most the last 24 files', () => {
    let stored: string | null = null;
    for (let i = 0; i < 40; i++) stored = reloadDecision(stored, `/assets/f${i}.js`, i * 100_000).stored;
    expect(JSON.parse(stored!)).toHaveLength(24);
  });

  it.each([['not json'], ['{"asset":1}'], ['[1,2,3]'], ['null'], ['']])('starts from nothing when what is stored is %j', (stored) => {
    const decision = reloadDecision(stored, '/assets/a.js', 5);
    expect(decision.reload).toBe(true);
    expect(JSON.parse(decision.stored)).toEqual([{ asset: '/assets/a.js', at: 5 }]);
  });
});

describe('reloadForStaleAsset', () => {
  it('reloads the page once for a file and says so; the second time for the same file it does nothing', () => {
    const { env: e, reload } = env();
    expect(reloadForStaleAsset(chrome, e)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadForStaleAsset(chrome, e)).toBe(false);
    expect(reloadForStaleAsset(firefox, e)).toBe(false);                      // the same file in another browser's words
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('records the file before it reloads, so a reload that comes back to the same error cannot repeat', () => {
    const { env: e, reload, data } = env();
    reload.mockImplementation(() => expect(data.get(RELOAD_KEY)).toContain('/assets/NewPocketPage-Dx3k9a.js'));
    expect(reloadForStaleAsset(chrome, e)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload for an error that is not a failed file load', () => {
    const { env: e, reload } = env();
    expect(reloadForStaleAsset(new TypeError('Failed to fetch'), e)).toBe(false);
    expect(reloadForStaleAsset(new Error('boom'), e)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload when the browser keeps no session storage: without a record the reload could repeat for ever', () => {
    const none = env({ storage: null });
    expect(reloadForStaleAsset(chrome, none.env)).toBe(false);
    const refusing = env({
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new DOMException('quota', 'QuotaExceededError');
        },
      },
    });
    expect(reloadForStaleAsset(chrome, refusing.env)).toBe(false);
    expect(none.reload).not.toHaveBeenCalled();
    expect(refusing.reload).not.toHaveBeenCalled();
  });
});

describe('installStaleAssetReload', () => {
  const preloadError = (payload: unknown) => Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload });
  let uninstall: (() => void) | undefined;
  afterEach(() => uninstall?.());

  it('reloads on Vite\'s vite:preloadError once per file, and lets Vite throw the error as it would have (the error screen still knows what failed)', () => {
    const target = new EventTarget();
    const { env: e, reload } = env();
    uninstall = installStaleAssetReload(target, e);
    const first = preloadError(chrome);
    target.dispatchEvent(first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(first.defaultPrevented).toBe(false);
    target.dispatchEvent(preloadError(chrome));
    expect(reload).toHaveBeenCalledTimes(1);
    target.dispatchEvent(preloadError(stylesheet));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('leaves alone a preload error that is a bug in the module (its code threw), not a file that is missing', () => {
    const target = new EventTarget();
    const { env: e, reload } = env();
    uninstall = installStaleAssetReload(target, e);
    target.dispatchEvent(preloadError(new ReferenceError('lig is not defined')));
    target.dispatchEvent(new Event('vite:preloadError'));
    expect(reload).not.toHaveBeenCalled();
  });

  it('is undone by what it returns', () => {
    const target = new EventTarget();
    const { env: e, reload } = env();
    installStaleAssetReload(target, e)();
    target.dispatchEvent(preloadError(chrome));
    expect(reload).not.toHaveBeenCalled();
  });
});
