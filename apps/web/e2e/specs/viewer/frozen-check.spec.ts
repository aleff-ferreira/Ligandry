// The measured check of the frozen bonds on the pose shown (UX_SPEC 5.10, I11; API_CONTRACT 9.2 `frozen_check`): a chip under the viewer
// with shape and words, what the engine did with the audit's plan, and never "stayed frozen" for a pose that was not measured. The fake API
// answers what the server's own code answers on the repository's real AutoDock-GPU run (tests/test_poses.py holds it to that).
import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousAxeViolations, signIn } from '../../helpers';
import type { Scenario } from '../../helpers/fake-api';

const ADG = '/screens/run-finished/results/benznidazole';
const chip = (page: Page) => page.locator('[data-frozen-check]');

// The chip comes from the pose's metadata alone, so the 3D scene is not needed: the receptor and the pose file are refused, which keeps this spec
// from drawing a 14,938-atom protein in software on a two-core CI runner (the viewer has its own specs).
const isSceneFile = (url: URL) => /\/api\/runs\/[^/]+\/(receptor|poses\/[^/]+)$/.test(url.pathname) && !url.searchParams.has('meta');

async function open(page: Page, route: string, scenario: Scenario = {}): Promise<void> {
  await page.route(isSceneFile, (request) => request.abort());
  await signIn(page, route, { state: 'ready', ...scenario });
  await expect(chip(page)).toBeVisible();
}

test.describe('the measured frozen-bond check on the molecule page', () => {
  test('a pose whose frozen bonds held says so with the largest change, what the free bonds did and how it was measured', async ({ page }) => {
    await open(page, ADG);
    await expect(chip(page)).toHaveAttribute('data-frozen-check', 'verified');
    await expect(chip(page).locator('[data-status]')).toHaveAttribute('data-status', 'ok');
    await expect(chip(page)).toContainText('Frozen bonds stayed frozen (largest change 0.1 degrees)');
    await expect(chip(page)).toContainText('5 of 5 free bonds turned (largest change 166.4 degrees).');
    await expect(chip(page)).toContainText('Measured, not planned');
    await expect(chip(page)).toContainText('held to 1 degree.');
  });

  test('a frozen bond that moved is said first, with the number, as an invalid result and not as a pass @light', async ({ page }) => {
    await open(page, ADG, { fault: 'frozen_moved' });
    await expect(chip(page)).toHaveAttribute('data-frozen-check', 'violated');
    await expect(chip(page).locator('[data-status]')).toHaveAttribute('data-status', 'invalid');
    await expect(chip(page)).toContainText('A frozen bond changed by 38.0 degrees on this pose');
    await expect(chip(page)).toContainText('1 frozen bond moved by more than the limit');
    await expect(chip(page)).toContainText('Do not rely on its score.');
    await expect(chip(page)).not.toContainText('stayed frozen');
  });

  test('a pose that was not measured says so and gives the reason in words, never "stayed frozen"', async ({ page }) => {
    await open(page, ADG, { fault: 'frozen_unmeasured' });
    await expect(chip(page)).toHaveAttribute('data-frozen-check', 'not_measured');
    await expect(chip(page)).toContainText('Frozen bonds were not measured for this pose');
    await expect(chip(page)).toContainText('is not on this computer any more');
    await expect(chip(page)).not.toContainText('stayed frozen');
  });

  test('a GNINA pose that chose its own bonds and a molecule with no audit are not measured, each with the server\'s reason', async ({ page }) => {
    await open(page, `${ADG}?pose=benznidazole-2`);
    await expect(chip(page)).toHaveAttribute('data-frozen-check', 'not_measured');
    await expect(chip(page)).toContainText('chose its own turning bonds');
    await open(page, '/screens/run-finished/results/muscone');
    await expect(chip(page)).toHaveAttribute('data-frozen-check', 'not_measured');
    await expect(chip(page)).toContainText('came as a PDBQT file from you');
    await expect(chip(page)).not.toContainText('stayed frozen');
  });

  test('the chip is a labelled region, has no serious accessibility violation and says its state in words as well as in shape', async ({ page }) => {
    await open(page, ADG);
    await expect(page.getByRole('region', { name: 'Frozen bonds, measured' })).toBeVisible();
    await expectNoSeriousAxeViolations(page);
    await open(page, ADG, { fault: 'frozen_moved' });
    await expectNoSeriousAxeViolations(page);
  });
});
