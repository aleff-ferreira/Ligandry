// PHYSICAL CHECKS tab of the molecule page (API_CONTRACT 9.6) in the built page: every state printed, a diagnostic and never a filter, no catalogue id on screen,
// axe-clean, no control disabled without a reason, and the optional component's absence explained with its install command.
import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';
import { unexplainedDisabled } from '../plan/disabled';

const MOLECULE = '/screens/run-finished/results/benznidazole';
const ID_SHAPE = /\b(?:ui|errors|install|engines|plan|flex|results)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+/g;

async function openChecks(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Physical checks' }).click();
  await expect(page.locator('[data-validity-panel], [data-validity-unavailable]')).toBeVisible();
}

test.describe('Physical checks tab', () => {
  test('prints every pose, check and state, says it is a diagnostic, and leaks no catalogue id or placeholder', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, MOLECULE, { state: 'screens' });
    await openChecks(page);
    await expect(page.getByText(/A diagnostic, not a filter\. It never changes a ranking/)).toBeVisible();
    await expect(page.getByText('Passes the published checks', { exact: true })).toBeVisible();
    await expect(page.getByText('Fails 1 of 18 published checks', { exact: true })).toBeVisible();
    await expect(page.getByText('Boltz-2 poses are not checked')).toBeVisible();
    const failing = page.locator('[data-pose-validity][data-outcome="fails"]');
    await expect(failing.locator('[data-check="bond_angles"][data-state="fail"]')).toContainText('1 of 28 angles outside the range');
    await expect(failing.locator('[data-check-group] tbody tr[data-check]')).toHaveCount(18);
    await expect(failing.locator('[data-check="minimum_distance_to_organic_cofactors"]')).toContainText('Not applicable');
    await expect(page.locator('[data-validity-reading]')).toContainText('Passing is not the same as being correct');
    const text = await page.locator('main#main').innerText();
    expect(text.match(ID_SHAPE) ?? [], 'a catalogue id reached the screen').toEqual([]);
    expect(text).not.toMatch(/\{\w+\}/);
    expect(text).not.toMatch(/valid pose|wrong pose/i);
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('explains an absent component with its install command and still shows how to read the checks', async ({ page }) => {
    await signIn(page, '/', { state: 'screens', fault: 'validity_missing' });
    await open(page, MOLECULE, { state: 'screens', fault: 'validity_missing' });
    await openChecks(page);
    await expect(page.locator('[data-validity-unavailable]')).toContainText('optional part of Ligandry and are not installed');
    await expect(page.locator('[data-validity-unavailable]')).toContainText('ligandry install --with pose-validity');
    await expect(page.locator('[data-validity-reading]')).toBeVisible();
    await expect(page.locator('[data-pose-validity]')).toHaveCount(0);
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });
});
