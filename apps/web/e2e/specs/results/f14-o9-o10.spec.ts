import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';

const ID_SHAPE = /\b(?:ui|errors|install|engines|plan|flex|results)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+/g;

test.describe('F14 metalloprotein contacts, paired-receptor validity and provenance', () => {
  test('surfaces non-donor C-Zn clashes, cofactor-free warnings, and paired-receptor failures cleanly', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/results/nifurtimox', { state: 'screens' });

    await expect(page.locator('[data-molecule-cofactor-warning]')).toContainText('Boltz-2');            // the engine's name, not its id (N049)
    await expect(page.locator('[data-molecule-cofactor-warning]')).toContainText('ZN');
    await expect(page.locator('[data-molecule-paired-clash-warning]')).toContainText('intermolecular_clash');

    await page.getByRole('tab', { name: 'Physical checks' }).click();
    await expect(page.locator('[data-validity-panel]')).toBeVisible();
    await expect(page.locator('[data-non-donor-metal-banner="nifurtimox-1"]')).toContainText('C9');
    await expect(page.locator('[data-non-donor-metal-banner="nifurtimox-1"]')).toContainText('2.42');
    await expect(page.locator('[data-check="metal_contact"]')).toContainText('Polar ZBG donor coordination');
    await expect(page.locator('[data-check="non_donor_metal_contact"]')).toContainText('Non-donor metal clash');
    await expect(page.locator('[data-cofactor-warning="dynamicbind"]')).toContainText('ZN');
    await expect(page.locator('[data-paired-receptor="dynamicbind"]')).toBeVisible();

    await page.getByRole('tab', { name: 'Contacts' }).click();
    await expect(page.locator('[data-zinc-non-donors]')).toContainText('C9 2.42 Å');
    await expect(page.locator('[data-zinc-donors]')).toContainText('O17 2.15 Å');

    const text = await page.locator('main#main').innerText();
    expect(text.match(ID_SHAPE) ?? [], 'a catalogue id reached the screen').toEqual([]);
    expect(text).not.toMatch(/\{\w+\}/);
    await expectNoSeriousAxeViolations(page);
  });

  test('renders observed engine versions, GNINA 1.3 citation and wheel provenance on Record page', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/record', { state: 'screens' });

    await expect(page.locator('[data-record-methods]')).toContainText('GNINA 1.3');
    await expect(page.locator('main#main')).toContainText('v1.3.3');
    await expect(page.locator('main#main')).toContainText('Boltz 2.2.1');
    await expect(page.locator('[data-record-provenance]')).toContainText('installed wheel');

    const text = await page.locator('main#main').innerText();
    expect(text.match(ID_SHAPE) ?? [], 'a catalogue id reached the screen').toEqual([]);
    expect(text).not.toMatch(/\{\w+\}/);
    await expectNoSeriousAxeViolations(page);
  });

  test('O9b: ResultsPage surfaces cofactor-free receptor mode warnings for extension engines', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-protomers/results', { state: 'screens' });

    const banner = page.locator('[data-results-cofactor-warning]');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Boltz-2');
    await expect(banner).toContainText('ZN');
    await expect(banner).toContainText('DynamicBind');
    await expectNoSeriousAxeViolations(page);
  });
});
