// The bench stands under one lamp, and every surface throws its shadow by its height (optics.css). A GPU paints those layers for nothing.
// A browser that paints in software pays for every one of them with the CPU: measured with no GPU, a page of the bench took 1.9 times as long
// to paint as the one before the lamp, and with the lamp's shadows left out 0.6 times as long. So the stylesheet reads `data-effects` on <html>:
//   full   the bench as designed, which is what every browser with a GPU gets: <html> carries no attribute, as before the tiers;
//   light  <html data-effects="light">: the surfaces keep their hairlines of light and shade, and the cast shadow, the grain and the
//          blurred backdrop are not drawn.
// The name of the renderer is the only evidence (the viewer claims "software" on nothing else): a browser that does not say gets the full bench.
// What was found is kept for the next visit, so the page is drawn the way it will stay. `?effects=full` or `?effects=light` in the address
// decides for that visit alone, for a test or for a report of what the other tier looks like.

export type Effects = 'full' | 'light';

const KEY = 'ligandry.effects';

export interface EffectsEnv {
  /** The element whose attribute the stylesheet reads. */
  root: Element;
  /** The query string of the address. */
  search: string;
  /** Where the last finding is kept, or null where the browser keeps nothing. */
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Runs `work` when the page has nothing better to do. */
  idle: (work: () => void) => void;
  /** Whether this browser paints in software: null when it says nothing. */
  detect: () => Promise<boolean | null>;
}

/** Only the light tier is written on <html>. Writing "full" as well changed how Chrome painted a few edges of the keys (measured), and the full bench needs no word. */
function show(root: Element, tier: Effects): void {
  if (tier === 'light') root.setAttribute('data-effects', 'light');
  else root.removeAttribute('data-effects');
}

export function effectsFromAddress(search: string): Effects | null {
  const value = new URLSearchParams(search).get('effects');
  return value === 'full' || value === 'light' ? value : null;
}

function kept(storage: EffectsEnv['storage']): Effects | null {
  try {
    const value = storage?.getItem(KEY);
    return value === 'full' || value === 'light' ? value : null;
  } catch {
    return null;
  }
}

/** Sets the tier before the first render, from the address or from what the last visit found, and looks again when the page is idle. */
export function applyEffects(env: EffectsEnv = browserEnv()): void {
  const forced = effectsFromAddress(env.search);
  if (forced) {
    show(env.root, forced);
    return;
  }
  const before = kept(env.storage);
  show(env.root, before ?? 'full');
  env.idle(() => {
    env.detect().then(
      (software) => {
        if (software === null) return;
        const found: Effects = software ? 'light' : 'full';
        show(env.root, found);
        try {
          env.storage?.setItem(KEY, found);
        } catch {
          // A browser that keeps nothing is looked at again on every visit.
        }
      },
      () => undefined,
    );
  });
}

function browserEnv(): EffectsEnv {
  let storage: EffectsEnv['storage'] = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  return {
    root: document.documentElement,
    search: window.location.search,
    storage,
    idle: (work) => {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(work, { timeout: 1500 });
      else window.setTimeout(work, 200);
    },
    // The reader of the renderer's name is a chunk of its own: a page that finds the browser has a GPU asks it once and never again.
    detect: () => import('./effectsDetect').then((m) => m.paintsInSoftware()),
  };
}
