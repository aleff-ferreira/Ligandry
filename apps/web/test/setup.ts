// Vitest setup (UX_SPEC 10.2, 13.1): Testing Library cleanup and the browser APIs jsdom lacks that Radix, motion and
// the shell rely on. Nothing here changes behaviour under test; it only makes the DOM complete enough to render.
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const g = globalThis as unknown as Record<string, unknown>;

if (typeof window !== 'undefined') {
  if (!window.matchMedia) {
    window.matchMedia = (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
  if (!window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16);
    window.cancelAnimationFrame = (id: number) => window.clearTimeout(id);
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => undefined;
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => undefined;
}

class ObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): never[] {
    return [];
  }
}
if (!g.ResizeObserver) g.ResizeObserver = ObserverStub;
if (!g.IntersectionObserver) g.IntersectionObserver = ObserverStub;

// Vite's define() constants, for modules that read them outside the bundler.
if (g.__GALLERY__ === undefined) g.__GALLERY__ = false;
if (g.__APP_VERSION__ === undefined) g.__APP_VERSION__ = '0.0.0-test';
