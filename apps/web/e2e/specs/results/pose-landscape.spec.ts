// What the molecule page says about the numbers it prints, in the built page: how decisive rank 1 is (the pose landscape above the saved poses)
// and a Ki that never claims more digits than a docking score has (UX_SPEC 8.11). No catalogue id on screen, axe-clean.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';

const ID_SHAPE = /\b(?:ui|errors|install|engines|plan|flex|results)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+/g;
const molecule = (name: string): string => `/screens/run-finished/results/${name}`;

test.describe('Pose landscape on the molecule page', () => {
  test('says that rank 1 is one of several when different binding modes score inside the docking error', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, molecule('clomipramine'), { state: 'screens' });
    const panel = page.locator('[data-pose-landscape]');
    await expect(panel).toHaveAttribute('data-pose-landscape', 'crowded');
    await expect(panel).toContainText('Rank 1 is one of several');
    await expect(panel).toContainText('5 poses more than 2.0 Å away from rank 1 score within 1.0 kcal/mol of it');
    await expect(panel).toContainText('Poses within 1.0 kcal/mol of rank 1, rank 1 included: 39 of 40');
    await expect(panel).toContainText('Describe what the close poses have in common');
    await expect(panel.getByRole('img')).toHaveAttribute('aria-label', /Scores of 40 poses/);
    const text = await page.locator('main#main').innerText();
    expect(text.match(ID_SHAPE) ?? [], 'a catalogue id reached the screen').toEqual([]);
    expect(text).not.toMatch(/\{\w+\}/);
    await expectNoSeriousAxeViolations(page);
  });

  test('is quiet when rank 1 stands apart: no advice, a plain sentence', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, molecule('quinacrine'), { state: 'screens' });
    const panel = page.locator('[data-pose-landscape]');
    await expect(panel).toHaveAttribute('data-pose-landscape', 'decisive');
    await expect(panel).toContainText('Rank 1 stands apart');
    await expect(panel).toContainText('No pose more than 2.0 Å away from rank 1 scores within 1.0 kcal/mol of it');
    await expect(panel).not.toContainText('Describe what the close poses have in common');
    await expectNoSeriousAxeViolations(page);
  });

  test('is absent when the search left a single pose to read', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, molecule('benznidazole'), { state: 'screens' });
    await expect(page.getByRole('heading', { name: 'Saved poses' })).toBeVisible();
    await expect(page.locator('[data-pose-landscape]')).toHaveCount(0);
  });
});

test.describe('Derived Ki on the molecule page', () => {
  test('prints two significant digits and the range for the usual docking error beside it, never a bare point', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, molecule('benznidazole'), { state: 'screens' });
    const card = page.locator('dl > div', { hasText: 'Derived inhibition constant (Ki)' });
    await expect(card.locator('[data-figure-state="estimated"]')).toContainText('700');
    await expect(card.locator('[data-figure-state="estimated"]')).not.toContainText('696');
    await expect(card.locator('[data-ki-range]')).toContainText('Range for the usual docking error: 23 nM to 21 µM');
    await expectNoSeriousAxeViolations(page);
  });
});
