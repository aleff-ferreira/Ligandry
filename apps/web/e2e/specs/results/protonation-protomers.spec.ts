import { readFile } from 'node:fs/promises';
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

    // Switch basis to custom and submit a single measured pKa step with SD, Conditions, Citation, and Site order (O6).
    await page.getByRole('combobox', { name: 'Population basis' }).selectOption('custom');
    const editor = page.locator('[data-custom-pka-editor]');
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: 'Remove' }).nth(1).click();
    await editor.getByLabel('Measured pKa').fill('2.97');
    await editor.getByLabel('SD (optional)').fill('0.05');
    await editor.getByLabel(/Conditions/).fill('25 C, 0.1 M NaCl');
    await editor.getByLabel(/Citation or URL/).fill('https://example.org/salicylic-pka');
    await editor.getByLabel(/Site order/).fill('1, 8');

    const applyReqPromise = page.waitForRequest((req) => req.url().includes('/api/protonation/analyses') && req.method() === 'POST');
    await editor.getByRole('button', { name: 'Apply measured pKa profile' }).click();
    const applyReq = await applyReqPromise;
    expect(applyReq.postDataJSON()).toMatchObject({
      population_basis: 'custom',
      measured_pkas: [{ from_charge: 0, to_charge: -1, pka: 2.97, sd: 0.05 }],
      measurement_conditions: '25 C, 0.1 M NaCl',
      measurement_source: 'https://example.org/salicylic-pka',
      site_order: [1, 8],
    });
    await page.waitForLoadState('networkidle');

    await expect(page.locator('[data-mixed-scale-warning]')).toBeVisible();
    await expect(page.locator('[data-mixed-scale-warning]')).toContainText(/Mixed pKa scale/i);

    // O6: Recalculate site proportions (anchor_apply) forwards active custom measured pKa profile.
    await page.getByText('Advanced · test site proportions').click();
    await page.getByLabel('Reference pH for site proportions').fill('6.8');
    const anchorReqPromise = page.waitForRequest((req) => req.url().includes('/api/protonation/analyses') && req.method() === 'POST');
    await page.getByRole('button', { name: 'Recalculate site proportions' }).click();
    const anchorReq = await anchorReqPromise;
    expect(anchorReq.postDataJSON()).toMatchObject({
      population_basis: 'custom',
      conditional_ph: 6.8,
      measured_pkas: [{ from_charge: 0, to_charge: -1, pka: 2.97, sd: 0.05 }],
      measurement_conditions: '25 C, 0.1 M NaCl',
      measurement_source: 'https://example.org/salicylic-pka',
      site_order: [1, 8],
    });
    await page.waitForLoadState('networkidle');

    // Download charge-class CSV verifies 200 text/csv payload.
    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download charge-class totals CSV' }).first().click(),
    ]);
    const csvText = await readFile((await csvDownload.path()) as string, 'utf8');
    expect(csvText).toContain('formal_charge,pH,pooled_fraction');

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

  test('O8a & O8c: ResultsPage groups protomers into Scaffold #1 (2 protomers), hides sibling protomers under Diverse leads, and shows small-set nuance', async ({
    page,
  }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-protomers/results', { state: 'screens' });
    await page.waitForLoadState('networkidle');

    await expect(page.locator('[data-small-set-rule]')).toContainText('effective 25%: rank 1 of 4');
    await expect(page.locator('[data-result-row="quercetin_neutral"]')).toContainText('Scaffold #1 (2 protomers)');
    await expect(page.locator('[data-result-row="quercetin_4primeO"] [data-protonation-label]')).toContainText('pH 7.4 · −1 · 68%');

    await page.getByRole('radio', { name: 'Diverse leads' }).check();
    await expect(page.locator('[data-diverse-hidden]')).toContainText('1 sibling protomers or cluster members are hidden');
    await expect(page.locator('[data-result-row="quercetin_neutral"]')).toBeVisible();
    await expect(page.locator('[data-result-row="quercetin_4primeO"]')).toHaveCount(0);

    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });
});
