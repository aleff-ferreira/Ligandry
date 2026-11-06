// HT13 (UX_SPEC 13.2, 9.3, L10): no third-party request on any route. Every request that is not localhost is
// aborted before it leaves the machine and recorded, so the test fails on the attempt, not on the answer. The built
// page must therefore carry its own fonts, icons and styles: no CDN, no remote font host, no analytics.
import { expect, test } from '@playwright/test';
import { noThirdPartyRequests, open, signIn } from '../../helpers';

const ROUTES = [
  '/',
  '/examples',
  '/screens',
  '/screens/new',
  '/screens/new/target',
  '/screens/new/flexibility',
  '/screens/run-finished',
  '/screens/run-finished/results',
  '/screens/run-finished/results/benznidazole',
  '/screens/run-finished/receipts',
  '/screens/run-finished/record',
  '/targets',
  '/molecules',
  '/engines',
  '/doctor',
  '/settings/appearance',
  '/settings/privacy',
  '/setup/check',
  '/compare',
];

test.describe('HT13: the interface asks for nothing outside this computer', () => {
  test('HT13 no non-localhost request on any route', async ({ page }) => {
    const watch = await noThirdPartyRequests(page);
    await signIn(page, '/', { state: 'screens' });
    for (const route of ROUTES) {
      await open(page, route, { state: 'screens' });
      await expect(page.locator('#root')).not.toBeEmpty();
    }
    expect(watch.attempts, `these requests left for another host:\n  ${watch.attempts.join('\n  ')}`).toEqual([]);
  });

  test('HT13 the page carries its own fonts and makes no stylesheet request off the machine', async ({ page }) => {
    const watch = await noThirdPartyRequests(page);
    await signIn(page, '/', { state: 'ready' });
    const fonts = await page.evaluate(() => Array.from(document.fonts).map((f) => f.family));
    expect(fonts.some((f) => f.includes('Ligandry'))).toBe(true);
    expect(watch.attempts).toEqual([]);
  });
});
