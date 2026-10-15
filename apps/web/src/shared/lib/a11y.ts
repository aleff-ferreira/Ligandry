// Accessibility helpers (UX_SPEC 9.1): live announcements throttled, focus utilities, text-field detection.

type Politeness = 'polite' | 'assertive';

const regions: Partial<Record<Politeness, HTMLElement>> = {};
const lastAnnounced: Record<string, number> = {};

function region(politeness: Politeness): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  let el = regions[politeness];
  if (!el || !el.isConnected) {
    el = document.createElement('div');
    el.setAttribute('aria-live', politeness);
    el.setAttribute('aria-atomic', 'true');
    el.setAttribute('role', politeness === 'assertive' ? 'alert' : 'status');
    el.className = 'sr-only';
    el.dataset.liveRegion = politeness;
    document.body.appendChild(el);
    regions[politeness] = el;
  }
  return el;
}

/**
 * Announce text to assistive technology. `throttleKey` with `throttleMs` makes repeated announcements of the same kind
 * (progress, "Draft saved") fire at most once per interval (4.1.3: at most every 10 s, "Draft saved" once a minute).
 */
export function announce(text: string, options: { politeness?: Politeness; throttleKey?: string; throttleMs?: number } = {}): boolean {
  const { politeness = 'polite', throttleKey, throttleMs = 0 } = options;
  if (throttleKey) {
    const last = lastAnnounced[throttleKey] ?? 0;
    const now = Date.now();
    if (now - last < throttleMs) return false;
    lastAnnounced[throttleKey] = now;
  }
  const el = region(politeness);
  if (!el) return false;
  el.textContent = '';
  // A new text node after a frame guarantees screen readers notice an identical message twice.
  requestAnimationFrame(() => {
    el.textContent = text;
  });
  return true;
}

/** True when a keystroke happened in a place where single-key shortcuts must stay inactive (2.7). */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'file'].includes(type);
  }
  return target.getAttribute('role') === 'textbox' || target.closest('[cmdk-input]') !== null;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute('hidden') && el.getClientRects().length > 0);
}

export function focusFirst(container: HTMLElement | null): boolean {
  if (!container) return false;
  const first = getFocusable(container)[0];
  if (first) {
    first.focus();
    return true;
  }
  return false;
}

let idCounter = 0;
/** Stable ids for aria-describedby when React's useId is not available (plain DOM helpers). */
export function uniqueId(prefix = 'lg'): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Joins ids for aria-describedby, dropping empties. */
export function describedBy(...ids: (string | undefined | null | false)[]): string | undefined {
  const list = ids.filter((x): x is string => typeof x === 'string' && x.length > 0);
  return list.length ? list.join(' ') : undefined;
}
