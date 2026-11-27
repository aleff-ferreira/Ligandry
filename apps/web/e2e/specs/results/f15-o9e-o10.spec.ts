import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';

const ID_SHAPE = /\b(?:ui|errors|install|engines|plan|flex|results)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+/g;

test.describe('F15 publication exports, report honesty, campaign matrices and saved-pose rescoring', () => {
  test('O10a-b: ExportPage has publication-ready defaults, BOM CSV & XLSX downloads, and ChartFrame + PocketDiagram2D offer SVG/PNG export', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/export', { state: 'screens' });

    await expect(page.getByRole('checkbox', { name: 'Spreadsheet workbook (table.xlsx)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Publication figures (figures/*.svg)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Standalone summary report (report.html)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Aligned receptor-ligand complexes (complexes/*.pdb)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Grid maps used for docking' })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Download XLSX' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download CSV (Excel)' })).toBeVisible();

    const [xlsxDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download XLSX' }).click(),
    ]);
    expect(xlsxDownload.suggestedFilename()).toMatch(/\.xlsx$/);
    const xlsxBytes = await readFile((await xlsxDownload.path()) as string);
    expect(xlsxBytes.subarray(0, 2).toString('latin1')).toBe('PK');

    const [csvBomDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download CSV (Excel)' }).click(),
    ]);
    const csvBomText = await readFile((await csvBomDownload.path()) as string, 'utf8');
    expect(csvBomText.startsWith('\ufeff')).toBe(true);
    expect(csvBomText).toContain('stop_reason');
    expect(csvBomText).toContain('formal_charge');

    await page.getByRole('button', { name: 'Preview archive manifest' }).click();
    await expect(page.locator('[data-export-manifest]')).toContainText('table.xlsx');
    await expect(page.locator('[data-export-manifest]')).toContainText('figures/');

    // Results page ChartFrame SVG/PNG download buttons + actual SVG download + New campaign matrix button
    await open(page, '/screens/run-finished/results', { state: 'screens' });
    await expect(page.getByRole('link', { name: 'New campaign matrix' })).toBeVisible();
    const chartExports = page.locator('[data-chart-export-actions]').first();
    await expect(chartExports.getByRole('button', { name: /SVG/ })).toBeVisible();
    await expect(chartExports.getByRole('button', { name: /PNG/ })).toBeVisible();
    const [svgDownload] = await Promise.all([
      page.waitForEvent('download'),
      chartExports.getByRole('button', { name: /SVG/ }).click(),
    ]);
    expect(svgDownload.suggestedFilename()).toMatch(/\.svg$/);
    const svgText = await readFile((await svgDownload.path()) as string, 'utf8');
    expect(svgText).toContain('<svg');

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

  test('O10c: report.html never claims "No problems." on unconverged/hit-gated runs while preserving it on clean runs', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });

    const gatedRes = await page.request.get('/api/runs/run-gated/report');
    expect(gatedRes.status()).toBe(200);
    const gatedHtml = await gatedRes.text();
    expect(gatedHtml).toContain('data-hit-gated="true"');
    expect(gatedHtml).toContain('data-honest-problems="true"');
    expect(gatedHtml).not.toContain('No problems.');
    expect(gatedHtml).not.toContain('0 molecule(s) have problems');

    const cleanRes = await page.request.get('/api/runs/run-clean/report');
    expect(cleanRes.status()).toBe(200);
    const cleanHtml = await cleanRes.text();
    expect(cleanHtml).toContain('No problems.');
  });

  test('O9e: campaigns applicability matrix (with waters="selected"), campaign launch & detail, replicate comparison, and saved-pose rescoring (--minimize + selected waters) work end-to-end', async ({
    page,
  }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/campaigns', { state: 'screens' });
    await expect(page.getByRole('heading', { name: 'Campaign matrices' })).toBeVisible();
    await expect(page.locator('main#main')).toContainText('Quercetin MMP-1 water matrix');

    // Navigate to CampaignNewPage, select tgt-cofactor, pick selected water A:301, and verify applicability matrix collapses boltz2
    await open(page, '/campaigns/new', { state: 'screens' });
    await expect(page.locator('[data-applicability-matrix]')).toBeVisible();
    await page.getByRole('combobox', { name: 'Base target receptor' }).selectOption('tgt-cofactor');
    await page.getByRole('checkbox', { name: 'Add selected crystallographic waters treatment' }).check();
    await page.getByRole('checkbox', { name: 'A:301' }).check();
    await page.getByRole('checkbox', { name: 'boltz2' }).check();
    await expect(page.locator('[data-applicability-cell="hydrated__boltz2"]')).toContainText('Collapsed -> dry__boltz2');
    await expect(page.locator('[data-applicability-cell="selected_waters__autodock-gpu"]')).toContainText('3 seeds');
    await expect(page.locator('[data-applicability-cell="selected_waters__boltz2"]')).toContainText('Collapsed -> dry__boltz2');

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

    // Saved-pose rescoring workflow with selected water A:301 and --minimize toggle
    await open(page, '/screens/run-finished/rescore', { state: 'screens' });
    await expect(page.getByRole('heading', { name: 'Saved-pose rescoring (fixed geometry)' })).toBeVisible();
    await page.getByRole('checkbox', { name: /A:301/ }).check();
    await page.getByRole('checkbox', { name: 'Minimize (--minimize)' }).check();
    await page.getByRole('button', { name: 'Run fixed-pose rescore' }).click();
    const rescoreSection = page.locator('[data-rescore-results]').first();
    await expect(rescoreSection).toBeVisible();
    await expect(rescoreSection).toContainText('Local minimized (--minimize)');
    await expect(rescoreSection.locator('[data-rescore-treatment="dry"]')).toBeVisible();
    await expect(rescoreSection.locator('[data-rescore-treatment="hydrated"]')).toBeVisible();
    await expect(rescoreSection.locator('[data-rescore-treatment="selected"]')).toContainText('1 clash');

    const text = await page.locator('main#main').innerText();
    expect(text.match(ID_SHAPE) ?? [], 'a catalogue id reached the screen').toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });
});
