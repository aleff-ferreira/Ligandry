import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';
import { unexplainedDisabled } from '../plan/disabled';

test.describe('Protonation measured-pKa workbench & protomer-aware results', () => {
  test('Protonation workbench supports custom measured pKa, shows mixed-scale banner and charge-class totals cleanly', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/protonation', { state: 'screens' });
    await page.waitForLoadState('networkidle');

    await page.locator('textarea').fill('O=C(O)c1ccccc1O');
    await page.getByRole('button', { name: 'Calculate states' }).click();
    await page.waitForLoadState('networkidle');

    // Charge-class pooled totals and charge CSV download are shown for non-quercetin inputs too.
    await expect(page.getByRole('link', { name: 'Download charge-class totals CSV' }).first()).toBeVisible();

    // Switch basis to custom and submit a single measured pKa step (triggers mixed-scale notice).
    await page.getByRole('combobox', { name: 'Population basis' }).selectOption('custom');
    const editor = page.locator('[data-custom-pka-editor]');
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: 'Remove' }).nth(1).click();
    await editor.getByLabel('Measured pKa').fill('2.97');
    await editor.getByRole('button', { name: 'Apply measured pKa profile' }).click();
    await page.waitForLoadState('networkidle');

    await expect(page.locator('[data-mixed-scale-warning]')).toBeVisible();
    await expect(page.locator('[data-mixed-scale-warning]')).toContainText(/Mixed pKa scale/i);
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('ResultsPage and MoleculePage expose formal charges and charged-protomer LE/LLE cautions cleanly', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/results', { state: 'screens' });
    await page.waitForLoadState('networkidle');

    await expect(page.locator('[data-result-row="clomipramine"] [data-charge="1"]')).toHaveText('+1');
    await expect(page.locator('[data-result-row="trypanothione-fragment"] [data-charge="-1"]')).toHaveText('−1');
    await expect(page.locator('[data-result-row="benznidazole"] [data-charge="0"]')).toHaveText('0');
    await expect(page.locator('[data-charged-le-banner]')).toBeVisible();
    await expect(page.locator('[data-result-row="clomipramine"] [data-charged-le="true"]')).toBeVisible();
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);

    await open(page, '/screens/run-finished/results/clomipramine', { state: 'screens' });
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-molecule-charge="1"]')).toContainText('+1');
    await expect(page.locator('[data-charged-le-caution]')).toBeVisible();
    await expect(page.locator('[data-charged-lle-caution]')).toBeVisible();
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });
});
