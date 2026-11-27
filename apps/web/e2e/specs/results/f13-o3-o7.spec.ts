// End-to-end tests for F13 O3 (multi-engine live scores on separate scales) & O7 (cognate redocking + Control-AUC hit gating).
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';

test.describe('F13 O3 & O7', () => {
  test('O3: RUN.LIVE separates heterogeneous engines with per-engine units and direction', async ({ page }) => {
    await signIn(page, '/', { state: 'running' });
    await open(page, '/screens/run-running', { state: 'running' });

    const adGroup = page.locator('[data-live-engine-group="autodock-gpu"]');
    const gnGroup = page.locator('[data-live-engine-group="gnina"]');
    await expect(adGroup).toBeVisible({ timeout: 10_000 });
    await expect(gnGroup).toBeVisible({ timeout: 10_000 });

    await expect(adGroup).toContainText('kcal/mol');
    await expect(adGroup).toContainText('lower ranks first');
    await expect(gnGroup).toContainText('higher ranks first');
    await expect(gnGroup).not.toContainText('kcal/mol');

    // Assert intra-engine sort direction: lower kcal/mol first for ADG (-8.4 before -7.9), higher CNNaffinity first for GNINA (6.21 before 5.87).
    await expect(adGroup.locator('a', { hasText: 'nifurtimox' })).toBeVisible({ timeout: 10_000 });
    await expect(gnGroup.locator('a', { hasText: 'nifurtimox' })).toBeVisible({ timeout: 10_000 });
    const adCards = await adGroup.locator('a').evaluateAll((els) => els.map((e) => e.textContent ?? ''));
    expect(adCards[0]).toContain('benznidazole');
    expect(adCards[1]).toContain('nifurtimox');
    const gnCards = await gnGroup.locator('a').evaluateAll((els) => els.map((e) => e.textContent ?? ''));
    expect(gnCards[0]).toContain('benznidazole');
    expect(gnCards[1]).toContain('nifurtimox');

    const filter = page.locator('[data-live-engine-filter]');
    await expect(filter).toBeVisible();
    await filter.getByRole('button', { name: /GNINA/i }).click();
    await expect(adGroup).toHaveCount(0);
    await expect(gnGroup).toBeVisible();
    await filter.getByRole('button', { name: /All engines/i }).click();
    await expect(adGroup).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  });

  test('O7: NEW.POCKET runs cognate redocking against fake-api and shows RMSD + Pass/Fail tag', async ({ page }) => {
    await signIn(page, '/', { state: 'draft_decisions' });
    await open(page, '/screens/new/pocket?draft=drf-rehearsal', { state: 'draft_decisions' });

    // Define a box first using the co-crystallised cofactor (FAD on tgt-cofactor) so redock-run-btn unlocks.
    await page.getByRole('radio', { name: /Around a molecule already in the structure/ }).check();
    const fitBtn = page.getByRole('button', { name: 'Fit to selection' });
    await expect(fitBtn).toBeVisible();
    await fitBtn.click();

    const runBtn = page.getByTestId('redock-run-btn');
    await expect(runBtn).toBeVisible();
    await expect(runBtn).toBeEnabled({ timeout: 10_000 });
    await runBtn.click();

    const result = page.getByTestId('redock-result');
    await expect(result).toBeVisible({ timeout: 10_000 });
    await expect(result).toContainText('Å');
    await expect(result).toContainText(/Pose redocking standard/i);
    await expectNoSeriousAxeViolations(page);
  });

  test('O7: RESULTS and MOLECULE suppress unvalidated hit badges and display hit-gated banner when control ROC-AUC <= 0.50', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-gated/results', { state: 'screens' });

    const banner = page.getByTestId('hit-gated-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-hit-gated', 'true');
    await expect(banner).toContainText('0.42');
    await expect(page.locator('[data-hit-badge]')).toHaveCount(0);
    await expectNoSeriousAxeViolations(page);

    await open(page, '/screens/run-gated/results/benznidazole', { state: 'screens' });
    await expect(page.getByTestId('hit-gated-banner')).toBeVisible();
    await expect(page.locator('[data-hit-badge]')).toHaveCount(0);
    await expectNoSeriousAxeViolations(page);
  });

  test('O7: RUN.LIVE renders controls_first banner and transitions on SSE run.stage(controls_first); RESULTS gates HIT_GATED_CONTROL_FAILED', async ({
    page,
  }) => {
    await signIn(page, '/', { state: 'running' });
    await open(page, '/screens/run-controls', { state: 'running' });

    const cfBanner = page.getByTestId('controls-first-banner');
    await expect(cfBanner).toBeVisible({ timeout: 10_000 });
    await expect(cfBanner).toHaveAttribute('data-controls-passed', 'false', { timeout: 10_000 });
    await expect(cfBanner).toContainText('apigenin');
    await expectNoSeriousAxeViolations(page);

    await open(page, '/screens/run-control-failed/results', { state: 'screens' });
    const gateBanner = page.getByTestId('hit-gated-banner');
    await expect(gateBanner).toBeVisible();
    await expect(gateBanner).toContainText('trypanothione-fragment');
    await expect(page.locator('[data-hit-badge]')).toHaveCount(0);
    await expectNoSeriousAxeViolations(page);
  });
});
