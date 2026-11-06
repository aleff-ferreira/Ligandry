// HT14 (UX_SPEC 13.2, 8.8): under reduced motion no transform animation runs on any route, and every moving thing
// has its twin. The system setting and the Settings choice must both work, in either direction, so the test runs the
// browser with `prefers-reduced-motion: reduce` and also with the app setting `motion: reduce`.
// Tagged @motion so the reduced-motion Playwright project picks it up.
import { expect, test, type Page } from '@playwright/test';
import { open, signIn, withAppearance } from '../../helpers';

const ROUTES = ['/', '/examples', '/screens', '/screens/run-running', '/screens/run-finished/results', '/engines', '/doctor', '/settings/appearance'];

/** Every running animation on the page, with the property it animates. */
async function runningAnimations(page: Page) {
  return page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running')
      .map((a) => {
        const effect = a.effect as KeyframeEffect | null;
        const target = effect?.target as Element | null;
        const frames = (effect?.getKeyframes() ?? []) as Record<string, unknown>[];
        const properties = [...new Set(frames.flatMap((f) => Object.keys(f)).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)))];
        return { properties, selector: target ? `${target.tagName.toLowerCase()}.${(target.className || '').toString().split(' ')[0]}` : 'unknown' };
      }),
  );
}

test.describe('HT14: reduced motion', () => {
  test('HT14 no transform animation runs on any route with the system setting @motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signIn(page, '/', { state: 'running' });
    for (const route of ROUTES) {
      await open(page, route, { state: 'running' });
      const animations = await runningAnimations(page);
      const moving = animations.filter((a) => a.properties.some((p) => p === 'transform' || p === 'translate' || p === 'rotate' || p === 'scale'));
      expect(moving, `${route} animates ${JSON.stringify(moving)}`).toEqual([]);
    }
  });

  test('HT14 the Settings choice reduces motion even when the system allows it @motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await withAppearance(page, { motion: 'reduce' });
    await signIn(page, '/', { state: 'running' });
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduce');
    for (const route of ROUTES.slice(0, 4)) {
      await open(page, route, { state: 'running' });
      const animations = await runningAnimations(page);
      const moving = animations.filter((a) => a.properties.some((p) => p === 'transform' || p === 'translate' || p === 'rotate' || p === 'scale'));
      expect(moving, `${route} animates ${JSON.stringify(moving)}`).toEqual([]);
    }
  });

  test('HT14 an indeterminate indicator still states its elapsed time @gallery', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/__gallery?entry=Progress&state=indeterminate-with-elapsed&motion=reduce');
    const cell = page.locator('[data-gallery-cell="Progress/indeterminate-with-elapsed"]');
    await expect(cell).toBeVisible();
    // The twin of a sweeping bar is a static bar plus the elapsed text (8.8).
    await expect(cell.getByText(/so far/)).toBeVisible();
    await expect(cell.locator('[role="progressbar"]')).toHaveAttribute('aria-busy', 'true');
    const animations = await runningAnimations(page);
    expect(animations.filter((a) => a.properties.includes('transform'))).toEqual([]);
  });
});
