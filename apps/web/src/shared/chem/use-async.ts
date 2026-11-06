// A small effect-driven loader for components that must work without a query client (the gallery mounts none): it
// runs `load` when `key` changes, ignores a result that arrives after a newer request, and never throws into render.
import { useEffect, useState } from 'react';

export type Loaded<T> = { state: 'loading' } | { state: 'ready'; data: T } | { state: 'error'; message: string };

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'unknown';
}

/** `load` is read when `key` changes; pass a stable string key that names everything `load` depends on. */
export function useAsync<T>(key: string | null, load: () => Promise<T>, delayMs = 0): Loaded<T> {
  const [result, setResult] = useState<{ key: string | null; value: Loaded<T> }>({ key: null, value: { state: 'loading' } });
  useEffect(() => {
    if (key === null) return;
    let live = true;
    const run = () => {
      load().then(
        (data) => {
          if (live) setResult({ key, value: { state: 'ready', data } });
        },
        (error: unknown) => {
          if (live) setResult({ key, value: { state: 'error', message: messageOf(error) } });
        },
      );
    };
    const timer = delayMs > 0 ? window.setTimeout(run, delayMs) : null;
    if (timer === null) run();
    return () => {
      live = false;
      if (timer !== null) window.clearTimeout(timer);
    };
    // `load` is intentionally not a dependency: `key` names its inputs, so an inline arrow does not refetch every render.
  }, [key, delayMs]);
  if (key === null || result.key !== key) return { state: 'loading' };
  return result.value;
}
