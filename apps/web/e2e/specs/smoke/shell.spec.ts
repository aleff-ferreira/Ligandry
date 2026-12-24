// The shell (UX_SPEC 2.2, 2.3, 2.9, 2.10): the rail, the top bar, the route map, the not-signed-in page, the
// server-down banner, the route error boundary and the 360 px layout.
import { expect, test } from '@playwright/test';
import { main, open, signIn } from '../../helpers';

test.describe('shell', () => {
  test('every route of 2.3 renders its screen inside the shell', async ({ page }) => {
    // It visits every route in turn, each loading its own chunks: 47 s on a busy machine (load 40 to 70) and over the 60 s of an ordinary test at load 100, so it gets three times as long.
    test.slow();
    await signIn(page, '/', { state: 'screens' });
    const routes: [string, string][] = [
      ['/examples', 'Examples'],
      ['/screens', 'Screens'],
      ['/screens/new', 'NEW.OVERVIEW'],
      ['/screens/new/target', 'NEW.TARGET'],
      ['/screens/new/pocket', 'NEW.POCKET'],
      ['/screens/new/molecules', 'NEW.MOLECULES'],
      ['/screens/new/engines', 'NEW.ENGINES'],
      ['/screens/new/flexibility', 'NEW.FLEX'],
      ['/screens/new/review', 'NEW.REVIEW'],
      ['/screens/run-finished', 'RUN.LIVE'],
      ['/screens/run-finished/problems', 'RUN.PROBLEMS'],
      ['/screens/run-finished/results', 'RESULTS'],
      ['/screens/run-finished/results/benznidazole', 'MOLECULE'],
      ['/screens/run-finished/consensus', 'CONSENSUS'],
      ['/screens/run-finished/receipts', 'RECEIPTS'],
      ['/screens/run-finished/record', 'RECORD'],
      ['/screens/run-finished/export', 'EXPORT'],
      ['/compare', 'COMPARE'],
      ['/targets', 'TARGETS'],
      ['/targets/tgt-tr', 'TARGETS'],
      ['/targets/tgt-ubq', 'TARGETS'],
      ['/cabs', 'CABS'],
      ['/cabs/new', 'CABS'],
      ['/cabs/3f9a1c0d7b42', 'CABS'],
      ['/molecules', 'MOLECULES'],
      ['/molecules/lib-example', 'MOLECULES'],
      ['/engines', 'ENGINES'],
      ['/engines/gnina', 'ENGINES'],
      ['/doctor', 'DOCTOR'],
      ['/settings/appearance', 'Appearance'],
    ];
    for (const [route, marker] of routes) {
      await open(page, route, { state: 'screens' });
      await expect(main(page), `${route} did not render ${marker}`).toContainText(marker);
      await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    }
  });

  test('the setup routes render outside the shell', async ({ page }) => {
    await signIn(page, '/setup/check', { state: 'fresh' });
    await expect(page.getByText('SETUP.CHECK')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    await open(page, '/setup', { state: 'fresh' });
    await expect(page).toHaveURL(/\/setup\/check/);
  });

  test('a deep route survives a reload (the server falls back to the page)', async ({ page }) => {
    await signIn(page, '/screens/new/target', { state: 'ready' });
    await page.reload();
    await expect(main(page)).toContainText('NEW.TARGET');
  });

  test('an unknown route shows the not-found notice and a way back', async ({ page }) => {
    await signIn(page, '/nope/nope', { state: 'ready' });
    await expect(main(page).getByText('There is nothing at this address.')).toBeVisible();
    await expect(main(page).getByRole('button', { name: 'Go to Home' })).toBeVisible();
  });

  test('a window with no session says so and never pretends to have data', async ({ page }) => {
    await open(page, '/', { state: 'ready', fault: 'no_session' });
    await expect(page.getByText('This window is not signed in.')).toBeVisible();
    await expect(page.getByText('$\u00a0ligandry open')).toBeVisible();
    await expect(page.locator('[data-primary-card]')).toHaveCount(0);
  });

  test('the network notice leaves the navigation and status strip in the viewport', async ({ page }) => {
    await signIn(page, '/', { state: 'screens', fault: 'net_down' });
    await expect(page.locator('output[data-state="offline"]')).toBeVisible();
    const rail = page.getByRole('navigation', { name: 'Main' });
    for (const [width, height] of [[390, 844], [320, 600], [768, 820], [1024, 520], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      await expect(rail).toBeInViewport({ ratio: 1 });
      const bounds = await page.evaluate(() => {
        const bottom = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().bottom;
        return { rail: bottom('.app-rail'), strip: bottom('.app-strip'), page: document.documentElement.scrollHeight };
      });
      expect(Math.max(bounds.page, bounds.rail, bounds.strip), 'shell height at ' + width).toBeLessThanOrEqual(height + 1);
    }
  });

  test('Home, the lists and Settings reflow to 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await signIn(page, '/', { state: 'screens' });
    for (const route of ['/', '/screens', '/settings/appearance']) {
      await open(page, route, { state: 'screens' });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${route} scrolls sideways at 360 px`).toBeLessThanOrEqual(1);
    }
  });

  test('the rail collapses and expands with the keyboard', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    const rail = page.getByRole('navigation', { name: 'Main' });
    const wide = (await rail.boundingBox())?.width ?? 0;
    await page.keyboard.press('[');
    await expect.poll(async () => (await rail.boundingBox())?.width ?? 0).toBeLessThan(wide);
    await page.keyboard.press('[');
    await expect.poll(async () => (await rail.boundingBox())?.width ?? 0).toBe(wide);
  });
});
