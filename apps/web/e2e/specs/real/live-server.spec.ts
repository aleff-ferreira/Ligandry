// @real Live-server E2E verification across built SPA + FastAPI + SQLite + real worker tools.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CONTROL = process.env.LIGANDRY_REAL_CONTROL ?? '';
const RUN_ID = process.env.LIGANDRY_REAL_RUN_ID ?? '';
const TARGET_ID = process.env.LIGANDRY_REAL_TARGET_ID ?? '';
const LIB_ID = process.env.LIGANDRY_REAL_LIB_ID ?? '';

async function signInLive(page: Page) {
  expect(CONTROL, 'LIGANDRY_REAL_CONTROL must be set by verify_live_server.py').not.toBe('');
  const linkRes = await page.request.post('/api/session/links', {
    headers: { 'X-Ligandry-Control': CONTROL },
  });
  expect(linkRes.status()).toBe(200);
  const { url } = (await linkRes.json()) as { url: string };
  await page.goto(url);
  await page.waitForLoadState('networkidle');
}

test.describe('@real built SPA + live FastAPI + SQLite + worker E2E', () => {
  test('@real authenticates via launcher link, runs target/engines/protonation/campaigns, and verifies seeded SQLite results, exports, report & GNINA rescore', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (text.includes("Note that 'script-src' was not explicitly set") || text.includes('status of 409 (Conflict)')) {
          return;
        }
        consoleErrors.push(text);
        console.error('[browser console.error]', text);
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
      console.error('[browser pageerror]', err);
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
        console.error('[browser 5xx]', res.status(), res.url());
      }
    });

    await signInLive(page);

    // Verify /api/health reports built SPA (never placeholder)
    const healthRes = await page.request.get('/api/health');
    expect(healthRes.status()).toBe(200);
    const health = (await healthRes.json()) as { status: string; web: string };
    expect(health.status).toBe('ok');
    expect(health.web).toBe('built');

    // 1. O1 & O2: Target report with real uploaded cofactor_fixture.pdb
    await page.goto('/screens/new/target');
    const cofChoice = page.getByText('cofactor_fixture.pdb').first();
    await expect(cofChoice).toBeVisible();
    await cofChoice.click();
    const report = page.locator(`[data-target-report="${TARGET_ID}"]`);
    await expect(report).toBeVisible();
    await expect(report.locator('[data-target-hetero]')).toContainText('ZN (Chain A)');
    const watersSwitch = report.locator('[data-setting="target:waters"]').getByRole('switch');
    await expect(watersSwitch).toBeChecked();

    // Verify Prepare protein now runs without 412 race against real backend
    const prepareBtn = report.getByRole('button', { name: 'Prepare protein now' });
    await expect(prepareBtn).toBeVisible();
    await prepareBtn.click();
    await expect(report).toContainText(/added hydrogens at pH 7\.4|Prepared/i, { timeout: 30_000 });
    await expect(watersSwitch).toBeChecked();

    // O1: Immediate post-prep PATCH (toggle Waters off then back to keep) succeeds with 200 (zero 412 race)
    const [patchOffRes] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes(`/api/receptors/${TARGET_ID}`) && r.request().method() === 'PATCH',
      ),
      watersSwitch.click(),
    ]);
    expect(patchOffRes.status()).toBe(200);
    await expect(watersSwitch).not.toBeChecked();

    const [patchOnRes] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes(`/api/receptors/${TARGET_ID}`) && r.request().method() === 'PATCH',
      ),
      watersSwitch.click(),
    ]);
    expect(patchOnRes.status()).toBe(200);
    await expect(watersSwitch).toBeChecked();

    // 2. O4 & O8e: Screen name blank by default & AutoDock-GPU Custom effort controls
    await page.goto('/screens/new/engines');
    const screenNameInput = page.getByLabel('Screen name');
    await expect(screenNameInput).toHaveValue('');
    await screenNameInput.fill('Live E2E Custom Screen');
    const useEngine = page.getByRole('checkbox', { name: 'Use this engine' }).first();
    if (!(await useEngine.isChecked())) {
      await useEngine.check();
    }
    await page.getByRole('radio', { name: /Custom/i }).first().check();
    await expect(page.getByText(/Fine-tuning/i)).toBeVisible();
    await expect(page.getByText(/heuristics/i)).toBeVisible();
    await expect(page.getByText(/nev/i)).toBeVisible();

    // 3. O5: Molecule lookup input surface under Paste SMILES
    await page.goto('/screens/new/molecules');
    await page.getByRole('radio', { name: /Paste SMILES/i }).check();
    await expect(page.getByRole('textbox', { name: /Look up by name, CAS, or PubChem CID/i })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Look up and add' })).toBeVisible();

    // 4. O6: Live ligand-protonation worker + custom measured pKa + charge-class totals CSV download
    await page.goto('/protonation');
    await page.locator('textarea').fill('O=C(O)c1ccccc1O');
    await page.getByRole('button', { name: 'Calculate states' }).click();
    await expect(page.getByRole('combobox', { name: 'Population basis' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('combobox', { name: 'Population basis' }).selectOption('custom');
    const editor = page.locator('[data-custom-pka-editor]');
    await expect(editor).toBeVisible();
    const removeBtns = editor.getByRole('button', { name: 'Remove' });
    if ((await removeBtns.count()) > 1) {
      await removeBtns.nth(1).click();
    }
    await editor.getByLabel('Measured pKa').first().fill('2.97');
    await editor.getByLabel('SD (optional)').first().fill('0.05');
    await editor.getByLabel(/Conditions/).fill('25 C, 0.1 M NaCl');
    await editor.getByLabel(/Citation or URL/).fill('https://example.org/salicylic-pka');
    await editor.getByLabel(/Site order/).fill('1, 8');
    await editor.getByRole('button', { name: 'Apply measured pKa profile' }).click();
    await expect(page.locator('[data-mixed-scale-warning]')).toBeVisible({ timeout: 20_000 });
    const [chargeCsvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download charge-class totals CSV' }).first().click(),
    ]);
    const chargeCsvText = await readFile((await chargeCsvDownload.path()) as string, 'utf8');
    expect(chargeCsvText).toContain('charge');

    // 5. O9e: Live Campaign Matrix with waters="selected" & Boltz-2 applicability deduplication
    await page.goto('/campaigns/new');
    await expect(page.locator('[data-applicability-matrix]')).toBeVisible();
    await page.getByRole('combobox', { name: 'Base target receptor' }).selectOption(TARGET_ID);
    await page.getByRole('combobox', { name: 'Molecule set' }).selectOption(LIB_ID);
    const addSelectedWaters = page.getByRole('checkbox', { name: 'Add selected crystallographic waters treatment' });
    await expect(addSelectedWaters).toBeVisible({ timeout: 15_000 });
    await addSelectedWaters.check();
    const firstWater = page.getByRole('checkbox', { name: /(?:HOH:|A:)/ }).first();
    await expect(firstWater).toBeVisible({ timeout: 15_000 });
    await firstWater.check();
    await page.getByRole('checkbox', { name: 'boltz2' }).check();
    await expect(page.locator('[data-applicability-cell="hydrated__boltz2"]')).toContainText('Collapsed -> dry__boltz2');
    await expect(page.locator('[data-applicability-cell="selected_waters__boltz2"]')).toContainText('Collapsed -> dry__boltz2');
    await page.getByRole('button', { name: 'Launch campaign matrix' }).click();
    await expect(page.locator('[data-campaign-matrix]')).toBeVisible({ timeout: 15_000 });

    // 6. O7, O8a-d, O9a-d, O10a-e against seeded SQLite run
    expect(RUN_ID, 'LIGANDRY_REAL_RUN_ID must be set').toMatch(/^[0-9a-f]{12}$/);
    await page.goto(`/screens/${RUN_ID}/results`);
    await expect(page.locator('[data-testid="hit-gated-banner"]')).toBeVisible();
    await expect(page.getByText(/Scaffold #1 \(2 protomers\)/i)).toBeVisible();
    await expect(page.locator('[data-charge="-1"]').first()).toBeVisible();
    await expect(page.locator('[data-charged-le="true"]').first()).toBeVisible();
    await expect(page.getByText(/4 chemotype clusters across 5 structures/i)).toBeVisible();
    await expect(page.locator('[data-results-cofactor-warning]')).toBeVisible();

    const [svgDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[data-chart-export-actions]').first().getByRole('button', { name: /SVG/ }).click(),
    ]);
    expect(svgDownload.suggestedFilename()).toMatch(/\.svg$/);

    // 7. MoleculePage + RecordPage + ExportPage + /report honesty
    await page.goto(`/screens/${RUN_ID}/results/benznidazole`);
    await expect(page.getByRole('link', { name: 'Rescore saved pose' })).toBeVisible();
    await page.getByRole('tab', { name: 'Physical checks' }).click();
    await expect(page.locator('[data-validity-panel]')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('tab', { name: 'Contacts' }).click();
    await expect(page.getByRole('heading', { name: /Contacts for pose/i })).toBeVisible();

    await page.goto(`/screens/${RUN_ID}/record`);
    await expect(page.locator('[data-record-methods]')).toContainText('GNINA 1.3');
    await expect(page.locator(`[data-record-page="${RUN_ID}"]`)).toContainText('v1.3.3');

    await page.goto(`/screens/${RUN_ID}/export`);
    const [xlsxDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download XLSX' }).click(),
    ]);
    const xlsxBytes = await readFile((await xlsxDl.path()) as string);
    expect(xlsxBytes.subarray(0, 2).toString('latin1')).toBe('PK');

    const [bomCsvDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download CSV (Excel)' }).click(),
    ]);
    const bomCsvText = await readFile((await bomCsvDl.path()) as string, 'utf8');
    expect(bomCsvText.startsWith('\ufeff')).toBe(true);

    const reportRes = await page.request.get(`/api/runs/${RUN_ID}/report`);
    expect(reportRes.status()).toBe(200);
    const reportHtml = await reportRes.text();
    expect(reportHtml).toContain('data-hit-gated="true"');
    expect(reportHtml).not.toContain('No problems.');

    // 8. O9e: Real GNINA saved-pose fixed-geometry rescore (--score_only + --minimize + selectedWaters)
    await page.goto(`/screens/${RUN_ID}/rescore?ligand=benznidazole&engine=gnina`);
    await expect(page.getByRole('heading', { name: 'Saved-pose rescoring (fixed geometry)' })).toBeVisible();
    const rescoreWater = page.getByRole('checkbox', { name: /(?:HOH:|A:)/ }).first();
    await expect(rescoreWater).toBeVisible({ timeout: 15_000 });
    await rescoreWater.check();
    const minCheckbox = page.getByRole('checkbox', { name: 'Minimize (--minimize)' });
    await expect(minCheckbox).toBeVisible();
    await minCheckbox.check();
    await page.getByRole('button', { name: 'Run fixed-pose rescore' }).click();
    const rescoreSection = page.locator('[data-rescore-results]').first();
    await expect(rescoreSection).toBeVisible({ timeout: 60_000 });
    await expect(rescoreSection).toContainText('Local minimized (--minimize)');
    await expect(rescoreSection.locator('[data-rescore-treatment="selected"]')).toBeVisible();

    // Confirm zero runtime/console/5xx errors across entire live-server tour
    expect(consoleErrors, `Unexpected browser console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Unexpected pageerrors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(serverErrors, `Unexpected 5xx server responses: ${serverErrors.join('; ')}`).toEqual([]);
  });
});

// Keep path import available for future file upload assertions without unused lint error.
void path;
