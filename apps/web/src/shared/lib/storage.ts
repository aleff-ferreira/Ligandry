// localStorage and sessionStorage wrappers (UX_SPEC 10.5): every access in try/catch; the page renders correctly without
// storage. Per-viewer conveniences only (theme, density, collapsed panels, unsent drafts); nothing scientific.
import type { z } from './zod';

type Area = 'local' | 'session';

function area(kind: Area): Storage | null {
  try {
    const s = kind === 'local' ? window.localStorage : window.sessionStorage;
    const probe = '__ligandry_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export function storageGet<T>(key: string, schema: z.ZodType<T>, kind: Area = 'local'): T | null {
  try {
    const raw = area(kind)?.getItem(key);
    if (raw === null || raw === undefined) return null;
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function storageSet(key: string, value: unknown, kind: Area = 'local'): boolean {
  try {
    area(kind)?.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function storageRemove(key: string, kind: Area = 'local'): void {
  try {
    area(kind)?.removeItem(key);
  } catch {
    /* storage unavailable: nothing to remove */
  }
}

/** A zustand-compatible StateStorage that never throws. */
export function createSafeStorage(kind: Area = 'local') {
  return {
    getItem: (name: string): string | null => {
      try {
        return area(kind)?.getItem(name) ?? null;
      } catch {
        return null;
      }
    },
    setItem: (name: string, value: string): void => {
      try {
        area(kind)?.setItem(name, value);
      } catch {
        /* storage unavailable: the page keeps working in memory */
      }
    },
    removeItem: (name: string): void => {
      try {
        area(kind)?.removeItem(name);
      } catch {
        /* storage unavailable */
      }
    },
  };
}
