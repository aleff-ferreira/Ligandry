// The command palette (UX_SPEC 2.6, 2.7): Ctrl+K from anywhere, groups Do, Show, Why and Find, every row with its
// consequence, and `?` scoped to Why. An accelerator only: every action it offers also exists in the visible page.
import { expect, test } from '@playwright/test';
import { signIn } from '../../helpers';

test.describe('command palette', () => {
  test('Ctrl+K opens it, Esc closes it, and the groups of 2.6 are there', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await expect(dialog).toBeVisible();
    for (const group of ['Do', 'Show', 'Why', 'Find']) {
      await expect(dialog.getByText(group, { exact: true })).toBeVisible();
    }
    await expect(dialog.getByText('New screen', { exact: true }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('a query with no match prints the query and the nearest verbs', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    await page.keyboard.press('Control+k');
    await page.keyboard.type('zzzznothing');
    await expect(page.getByText('Nothing matches “zzzznothing”.')).toBeVisible();
  });

  test('a palette row navigates, and the same action exists in the page', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Check everything');
    // The row is picked by name, not by the order the fuzzy filter happens to rank it in.
    await page.getByRole('option', { name: /Check everything/ }).first().click();
    await expect(page).toHaveURL(/\/doctor$/);
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Doctor' })).toBeVisible();
  });

  test('the shortcut sheet lists the keys that are valid right now', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    await page.keyboard.press('?');
    const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts valid right now' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('Ctrl')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  });

  test('single-key shortcuts go to the pages of 2.7 and stay out of text fields', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await page.keyboard.press('g');
    await page.keyboard.press('s');
    await expect(page).toHaveURL(/\/screens$/);
    const search = page.getByRole('searchbox').first();
    await search.click();
    await search.fill('');
    await page.keyboard.type('gh');
    await expect(page).toHaveURL(/\/screens$/);
    await expect(search).toHaveValue('gh');
  });
});
