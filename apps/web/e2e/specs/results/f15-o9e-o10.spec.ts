import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';

const ID_SHAPE = /\b(?:ui|errors|install|engines|plan|flex|results)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+/g;

test.describe('F15 publication exports, report honesty, campaign matrices and saved-pose rescoring', () => {
  test('O10a-b: ExportPage has publication-ready defaults, BOM CSV & XLSX links, and ChartFrame + PocketDiagram2D offer SVG/PNG export', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/export', { state: 'screens' });

    await expect(page.getByRole('checkbox', { name: 'Spreadsheet workbook (table.xlsx)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Publication figures (figures/*.svg)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Standalone summary report (report.html)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Aligned receptor-ligand complexes (complexes/*.pdb)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Grid maps used for docking' })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Download XLSX' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download CSV (Excel)' })).toBeVisible();

    await page.getByRole('button', { name: 'Preview archive manifest' }).click();
    await expect(page.locator('[data-export-manifest]')).toContainText('table.xlsx');
    await expect(page.locator('[data-export-manifest]')).toContainText('figures/');

    // Results page ChartFrame SVG/PNG download buttons + New campaign matrix button
    await open(page, '/screens/run-finished/results', { state: 'screens' });
    await expect(page.getByRole('link', { name: 'New campaign matrix' })).toBeVisible();
    const chartExports = page.locator('[data-chart-export-actions]').first();
    await expect(chartExports.getByRole('button', { name: /SVG/ })).toBeVisible();
    await expect(chartExports.getByRole('button', { name: /PNG/ })).toBeVisible();

    // Molecule page PocketDiagram2D PNG export + Rescore saved pose action
    await open(page, '/screens/run-finished/results/nifurtimox', { state: 'screens' });
    await expect(page.getByRole('link', { name: 'Rescore saved pose' })).toBeVisible();
    await page.getByRole('tab', { name: 'Contacts' }).click();
    await expect(page.getByRole('button', { name: 'Download 2D diagram (.svg)' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download PNG' })).toBeVisible();

    const text = await page.locator('main#main').innerText();
    expect(text.match(ID_SHAPE) ?? [], 'a catalogue id reached the screen').toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('O9e: campaigns applicability matrix, campaign launch & detail, replicate comparison, and saved-pose rescoring work end-to-end', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/campaigns', { state: 'screens' });
    await expect(page.getByRole('heading', { name: 'Campaign matrices' })).toBeVisible();
    await expect(page.locator('main#main')).toContainText('Quercetin MMP-1 water matrix');

    // Navigate to CampaignNewPage and verify engine applicability matrix collapses boltz2 duplicate treatments
    await open(page, '/campaigns/new', { state: 'screens' });
    await expect(page.locator('[data-applicability-matrix]')).toBeVisible();
    await page.getByRole('checkbox', { name: 'boltz2' }).check();
    await expect(page.locator('[data-applicability-cell="hydrated__boltz2"]')).toContainText('Collapsed -> dry__boltz2');

    await page.getByRole('button', { name: 'Launch campaign matrix' }).click();
    await page.waitForURL(/\/campaigns\/cmp-/);
    await expect(page.locator('[data-campaign-matrix]')).toBeVisible();
    await expect(page.locator('[data-campaign-cells]')).toBeVisible();
    await expect(page.locator('main#main')).toContainText('never averaged across incompatible engine scales');

    // Compare replicates & poses modes
    await open(page, '/compare?a=run-finished&b=run-finished&mode=replicates', { state: 'screens' });
    await expect(page.getByRole('heading', { name: 'Replicate stability across seeds' })).toBeVisible();
    await page.getByRole('button', { name: 'Saved-pose rescores' }).click();
    await expect(page.locator('main#main')).toContainText('Saved-pose rescores');

    // Saved-pose rescoring workflow
    await open(page, '/screens/run-finished/rescore', { state: 'screens' });
    await expect(page.getByRole('heading', { name: 'Saved-pose rescoring (fixed geometry)' })).toBeVisible();
    await page.getByRole('button', { name: 'Run fixed-pose rescore' }).click();
    await expect(page.locator('[data-rescore-results]').first()).toBeVisible();
    await expect(page.locator('[data-rescore-treatment="dry"]').first()).toBeVisible();
    await expect(page.locator('[data-rescore-treatment="hydrated"]').first()).toBeVisible();

    const text = await page.locator('main#main').innerText();
    expect(text.match(ID_SHAPE) ?? [], 'a catalogue id reached the screen').toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });
});
