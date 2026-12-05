// The global keyboard map (UX_SPEC 2.7): a registry of shortcuts with scopes and two-key sequences (`g` then `h`).
// Single-letter shortcuts are inactive inside text fields and can be switched off; Ctrl chords always work.
import { isTextField } from './a11y';

export interface ShortcutDefinition {
  id: string;
  /** `ctrl+k`, `?`, `g h` (a sequence), `alt+arrowleft`, `escape`, `ctrl+shift+z` */
  keys: string;
  /** Catalogue id of the description shown in the shortcut sheet and the palette. */
  description: string;
  /** Where the shortcut applies, as shown in the sheet (catalogue id); informational. */
  scope?: string;
  handler: (event: KeyboardEvent) => void;
  /** Only active when this returns true (route-dependent shortcuts). */
  when?: () => boolean;
  /** Ctrl chords and Escape work inside text fields; single keys never do. */
  allowInTextField?: boolean;
  priority?: number;
}

interface ParsedCombo {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

const SEQUENCE_TIMEOUT_MS = 1000;

export function parseCombo(combo: string): ParsedCombo {
  const parts = combo.toLowerCase().split('+');
  const key = parts[parts.length - 1] ?? '';
  return {
    key,
    ctrl: parts.includes('ctrl') || parts.includes('cmd'),
    alt: parts.includes('alt'),
    shift: parts.includes('shift'),
    meta: parts.includes('cmd') || parts.includes('meta'),
  };
}

export function isChord(keys: string): boolean {
  return /ctrl|cmd|alt|meta/.test(keys.toLowerCase());
}

function matches(event: KeyboardEvent, combo: ParsedCombo): boolean {
  const key = event.key.toLowerCase();
  const ctrlLike = event.ctrlKey || event.metaKey;
  if (combo.ctrl !== ctrlLike && !(combo.meta && event.metaKey)) return false;
  if (combo.alt !== event.altKey) return false;
  if (combo.shift && !event.shiftKey) return false;
  // A chord without Shift is not the chord with Shift: `ctrl+z` must not take Ctrl+Shift+Z (redo), and `n` must not take Shift+N. That holds for letters and for
  // named keys (`enter`, `arrowright`). Punctuation is left to the layout: `?` needs Shift on most keyboards and not on some, and both are the same shortcut.
  if (!combo.shift && event.shiftKey && (combo.key.length > 1 || /^[a-z]$/.test(combo.key))) return false;
  if (combo.key === 'escape') return key === 'escape' || key === 'esc';
  return key === combo.key;
}

/** Display form for the Kbd component: `ctrl+k` -> ['Ctrl', 'K']; `g h` -> [['G'], ['H']]. */
export function displayKeys(keys: string): string[][] {
  return keys.split(' ').map((combo) =>
    combo.split('+').map((part) => {
      const p = part.toLowerCase();
      if (p === 'ctrl') return 'Ctrl';
      if (p === 'alt') return 'Alt';
      if (p === 'shift') return 'Shift';
      if (p === 'cmd' || p === 'meta') return 'Cmd';
      if (p === 'arrowleft') return '←';
      if (p === 'arrowright') return '→';
      if (p === 'escape') return 'Esc';
      if (p === 'enter') return 'Enter';
      return p.length === 1 ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1);
    }),
  );
}

export class KeyboardMap {
  private shortcuts = new Map<string, ShortcutDefinition>();
  private pending: { first: ParsedCombo; at: number } | null = null;
  private singleKeysEnabled = () => true;
  private listening = false;

  constructor(options: { singleKeysEnabled?: () => boolean } = {}) {
    if (options.singleKeysEnabled) this.singleKeysEnabled = options.singleKeysEnabled;
  }

  register(def: ShortcutDefinition): () => void {
    this.shortcuts.set(def.id, def);
    return () => {
      if (this.shortcuts.get(def.id) === def) this.shortcuts.delete(def.id);
    };
  }

  list(): ShortcutDefinition[] {
    return [...this.shortcuts.values()].filter((d) => !d.when || d.when()).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  }

  setSingleKeysEnabled(fn: () => boolean): void {
    this.singleKeysEnabled = fn;
  }

  start(target: Window | Document = window): () => void {
    if (this.listening) return () => undefined;
    this.listening = true;
    const onKey = (e: Event) => this.handle(e as KeyboardEvent);
    target.addEventListener('keydown', onKey);
    return () => {
      target.removeEventListener('keydown', onKey);
      this.listening = false;
    };
  }

  handle(event: KeyboardEvent): boolean {
    if (event.defaultPrevented) return false;
    if (event.key === 'Dead' || event.isComposing) return false;
    const inText = isTextField(event.target);
    const single = this.singleKeysEnabled();
    const now = Date.now();
    if (this.pending && now - this.pending.at > SEQUENCE_TIMEOUT_MS) this.pending = null;

    for (const def of this.list()) {
      const chord = isChord(def.keys) || def.keys.toLowerCase() === 'escape';
      if (!chord && (inText || !single) && !def.allowInTextField) continue;
      if (chord && inText && !def.allowInTextField && def.keys.toLowerCase() !== 'escape' && !isChord(def.keys)) continue;
      const steps = def.keys.split(' ').map(parseCombo);
      if (steps.length === 2) {
        const [first, second] = steps as [ParsedCombo, ParsedCombo];
        if (this.pending && matches(event, second) && this.pending.first.key === first.key) {
          this.pending = null;
          event.preventDefault();
          def.handler(event);
          return true;
        }
        if (!this.pending && matches(event, first)) {
          this.pending = { first, at: now };
          event.preventDefault();
          return true;
        }
        continue;
      }
      const combo = steps[0];
      if (combo && matches(event, combo)) {
        if (!chord && this.pending) continue;
        event.preventDefault();
        def.handler(event);
        return true;
      }
    }
    return false;
  }
}

export const keyboardMap = new KeyboardMap();
