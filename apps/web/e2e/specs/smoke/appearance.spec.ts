// Appearance (UX_SPEC 7.4, 8.2, 8.7): a theme or density change applies without a reload and survives one, because
// the server holds the record and the browser keeps a copy for the next first paint (AC-SETTINGS-01).
import { expect, test } from '@playwright/test';
import { signIn, withAppearance } from '../../helpers';

test.describe('appearance', () => {
  test('the theme changes without a reload and persists across one', async ({ page }) => {
    await signIn(page, '/settings/appearance', { state: 'ready' });
    const html = page.locator('html');
    await expect(html).not.toHaveAttribute('data-theme', 'light');
    await page.getByRole('radio', { name: 'Light' }).click();
    await expect(html).toHaveAttribute('data-theme', 'light');
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'light');
    await page.getByRole('radio', { name: 'Dark' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
  });

  test('the density attribute scopes the row and control heights', async ({ page }) => {
    await signIn(page, '/settings/appearance', { state: 'ready' });
    await page.getByRole('radio', { name: 'Compact' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
    const height = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--control-h').trim());
    expect(height).toBe('32px');
  });

  test('the Bridge is offered only with the Workbench layout and states why', async ({ page }) => {
    await signIn(page, '/settings/appearance', { state: 'ready' });
    const bridge = page.getByRole('radio', { name: 'Bridge' });
    await expect(bridge).toBeDisabled();
    await expect(page.getByText('The Bridge is available with the Workbench layout.').first()).toBeVisible();
    await page.getByRole('radio', { name: 'Workbench' }).click();
    await expect(bridge).toBeEnabled();
  });

  test('the Workbench layout shows the Status Strip and the Bridge home @light', async ({ page }) => {
    await withAppearance(page, { layout: 'workbench', theme: 'light', home: 'bridge' });
    await signIn(page, '/', { state: 'screens' });
    await expect(page.getByRole('contentinfo', { name: 'Status strip' })).toBeVisible();
    await expect(page.locator('[data-bridge]')).toBeVisible();
  });

  test('a reader without storage still gets a rendered page', async ({ page, context }) => {
    await context.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new Error('storage is blocked');
        },
      });
    });
    await signIn(page, '/', { state: 'ready' });
    await expect(page.locator('main#main')).not.toBeEmpty();
  });
});
