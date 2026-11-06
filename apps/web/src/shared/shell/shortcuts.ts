// Page shortcuts (UX_SPEC 2.7): a feature registers the keys that are valid on its page; the global map lists them in
// the `?` sheet and the palette, keeps single keys out of text fields and honours the Settings switch.
import { useEffect } from 'react';
import { keyboardMap, type ShortcutDefinition } from '../lib';

/** Registers a shortcut for the lifetime of the page. The description and scope are catalogue ids. */
export function usePageShortcut(def: ShortcutDefinition | null): void {
  useEffect(() => {
    if (!def) return;
    return keyboardMap.register(def);
  }, [def]);
}

export { keyboardMap };
