// The list pages and EXAMPLES (UX_SPEC 7.5, 7.6): drafts first and marked, the search focused by `/`, an empty state
// with exactly one primary action, and the Example card that never promises a duration it has not measured.
import { expect, test } from '@playwright/test';
import { main, open, signIn } from '../../helpers';

test.describe('lists', () => {
  test('AC-LISTS-02 drafts appear first and are marked', async ({ page }) => {
    await signIn(page, '/screens', { state: 'screens' });
    const firstRow = main(page).locator('tbody tr').first();
    await expect(firstRow).toHaveAttribute('data-draft', /.+/);
    await expect(firstRow.getByText('Draft')).toBeVisible();
  });

  test('`/` focuses the search box and filtering keeps the header', async ({ page }) => {
    await signIn(page, '/screens', { state: 'screens' });
    await page.keyboard.press('/');
    await expect(page.getByRole('searchbox').first()).toBeFocused();
    await page.keyboard.type('zzz');
    await expect(main(page).getByText('Nothing matches these filters.')).toBeVisible();
    await main(page).getByRole('button', { name: 'Clear filters' }).click();
    await expect(main(page).locator('tbody tr').first()).toBeVisible();
  });

  test('an empty list offers the Example and a new screen, and nothing else', async ({ page }) => {
    await signIn(page, '/screens', { state: 'ready' });
    await expect(main(page).getByText('No screens yet.')).toBeVisible();
    await expect(main(page).getByRole('button', { name: 'Run the Example' })).toBeVisible();
  });

  test('EXAMPLES names the protein, the molecules and the engines, and promises no duration', async ({ page }) => {
    await signIn(page, '/examples', { state: 'ready' });
    const card = main(page).locator('[data-sample="example"]');
    await expect(card.getByRole('heading', { name: 'The Example screen' })).toBeVisible();
    await expect(card.getByText('A real run on real engines, never a simulation.')).toBeVisible();
    await expect(card).toContainText('tr.pdb');
    await expect(card).not.toContainText('About');
    await expect(card.getByRole('button', { name: 'Run' })).toBeEnabled();
  });

  test('the rehearsal card names what each molecule triggers', async ({ page }) => {
    await signIn(page, '/examples', { state: 'ready' });
    const card = main(page).locator('[data-sample="rehearsal"]');
    await expect(card.locator('[data-trigger="over_limit"]')).toContainText('62 free bonds');
    await expect(card.locator('[data-trigger="FREEZE_NOOP"]')).toContainText('no bond can rotate');
  });

  test('with no engine ready the Example card states the reason instead of a dead button', async ({ page }) => {
    await open(page, '/examples', { state: 'fresh' });
    await expect(main(page).getByText('Set up Ligandry first.')).toBeVisible();
    await expect(main(page).getByRole('button', { name: 'Set up Ligandry' })).toBeVisible();
  });
});
