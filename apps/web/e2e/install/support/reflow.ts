// The reflow check of UX_SPEC 9.2 (WCAG 1.4.10): at 360 px a screen is one column, nothing scrolls sideways and every control
// is inside the window. The Setup screens have a frame of their own, so the whole page is judged. Engines and Doctor sit
// inside the shell, whose top bar and tab bar belong to the shell: only the region they fill is judged.
import type { Page } from '@playwright/test';

export const NARROW = { width: 360, height: 740 };

/**
 * A panel is drawn out of its edge (UX_SPEC 8.8, `draw-out`): for a fifth of a second its controls are on the way in, outside
 * the window. A person sees it where it rests, and so it is judged there: every animation that ends has ended.
 */
async function atRest(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? Number.POSITIVE_INFINITY))
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

export async function sidewaysTrouble(page: Page): Promise<string[]> {
  await atRest(page);
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const trouble: string[] = [];
    const setup = document.querySelector<HTMLElement>('[data-setup-step]');
    const root: ParentNode = setup ?? document.querySelector('main') ?? document.body;
    if (setup) {
      const scroller = document.scrollingElement;
      if (scroller && scroller.scrollWidth > width + 1) trouble.push(`the page scrolls sideways: ${scroller.scrollWidth} > ${width}`);
    }
    for (const el of document.querySelectorAll<HTMLElement>('main, [role="main"]')) {
      if (el.scrollWidth > el.clientWidth + 1 && (setup || el.contains(root as Node) || root === el)) trouble.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} scrolls sideways: ${el.scrollWidth} > ${el.clientWidth}`);
    }
    // Dialogs and drawers live outside the region, and a person sees them whole: they are judged too.
    const scopes: ParentNode[] = [root, ...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
    const seen = new Set<Element>();
    for (const scope of scopes) {
      for (const el of scope.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [role="radio"], [role="checkbox"], [role="switch"]')) {
        if (seen.has(el)) continue;
        seen.add(el);
        const style = getComputedStyle(el);
        if (el.getAttribute('aria-hidden') === 'true' || style.visibility === 'hidden' || style.opacity === '0' || el.closest('.sr-only')) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > width + 1 || r.left < -1) trouble.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}" spans ${Math.round(r.left)} to ${Math.round(r.right)}`);
      }
    }
    return trouble;
  });
}
