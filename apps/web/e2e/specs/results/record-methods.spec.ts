// The Methods text and citations sealed into a record, on the Record page (API_CONTRACT 9.9): shown beside a copy button, with a plain
// warning while the text still names two ways the molecules may have been built. No catalogue id on screen, axe-clean.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';

const ID_SHAPE = /\b(?:ui|errors|install|engines|plan|flex|results)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+/g;

test.describe('Record page: methods and citations', () => {
  test('shows the sealed Methods text, a copy button, the citations, and the warning about a choice left open', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/record', { state: 'screens' });
    const section = page.locator('[data-record-methods]');
    await expect(section).toBeVisible();
    await expect(section.getByRole('heading', { name: 'Methods text' })).toBeVisible();
    await expect(section.locator('[data-methods-text]')).toContainText('Docking used AutoDock-GPU');
    await expect(section).toContainText('This text still names two ways your molecules may have been built');
    await expect(section.getByRole('heading', { name: 'Citations' })).toBeVisible();
    await expect(section).toContainText('Accelerating AutoDock4 with GPUs');

    await section.getByRole('button', { name: 'Copy methods text' }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain('Docking used AutoDock-GPU (Max accuracy: nrun 100, seed 8415');
    await section.getByRole('button', { name: 'Copy BibTeX' }).click();
    const bib = await page.evaluate(() => navigator.clipboard.readText());
    expect(bib).toContain('@article{santosmartins2021autodockgpu');
    expect(bib).toContain('@misc{meeko');

    const text = await page.locator('main#main').innerText();
    expect(text.match(ID_SHAPE) ?? [], 'a catalogue id reached the screen').toEqual([]);
    expect(text).not.toMatch(/\{\w+\}/);
    await expectNoSeriousAxeViolations(page);
  });
});
