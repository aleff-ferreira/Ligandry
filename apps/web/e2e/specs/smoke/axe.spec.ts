// Accessibility of the M0 routes (UX_SPEC 9.1, 13.6): axe reports no serious or critical violation on Home and
// Settings in both themes and both densities (AC-HOME-05, AC-SETTINGS-*), and the forced-colours run proves nothing
// depends on colour alone (8.2 rule 5).
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn, withAppearance } from '../../helpers';

const ROUTES = ['/', '/examples', '/screens', '/settings/appearance', '/settings/privacy'];

for (const theme of ['dark', 'light'] as const) {
  for (const density of ['comfortable', 'compact'] as const) {
    test(`axe is clean on the M0 routes in ${theme} and ${density}`, async ({ page }) => {
      await withAppearance(page, { theme, density });
      await signIn(page, '/', { state: 'screens' });
      for (const route of ROUTES) {
        await open(page, route, { state: 'screens' });
        await expect(page.locator('main#main')).not.toBeEmpty();
        await expectNoSeriousAxeViolations(page);
      }
    });
  }
}

test('the shell has its landmarks and one main region @forced-colors', async ({ page }) => {
  await signIn(page, '/', { state: 'screens' });
  await expect(page.getByRole('banner')).toHaveCount(1);
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(1);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expectNoSeriousAxeViolations(page);
});

test('every status chip carries a word, not only a shape @forced-colors', async ({ page }) => {
  await signIn(page, '/', { state: 'attention' });
  const chips = page.locator('[data-status]');
  const count = await chips.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const text = (await chips.nth(i).innerText()).trim();
    expect(text, `a status chip with no word (L12)`).not.toBe('');
  }
});
