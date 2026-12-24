// W4 and W8 routes (UX_SPEC 4.1, 4.3, 6.1..6.11): axe-core serious/critical clean and zero unexplained disabled controls on every upgraded page.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';
import { unexplainedDisabled } from '../plan/disabled';

const ROUTES = [
  '/targets',
  '/targets/tgt-tr',
  '/targets/tgt-cofactor',
  '/molecules',
  '/molecules/lib-example',
  '/molecules/lib-rehearsal',
  '/screens/run-finished',
  '/screens/run-finished/problems',
  '/screens/run-finished/results',
  '/screens/run-finished/results/benznidazole',
  '/screens/run-finished/consensus',
  '/screens/run-finished/receipts',
  '/screens/run-finished/record',
  '/screens/run-finished/export',
  '/compare',
];

test.describe('W4 & W8 routes: accessibility and control honesty', () => {
  test('every W4 and W8 route renders cleanly, passes axe, and leaves zero unexplained disabled controls', async ({ page }) => {
    // Fifteen routes, each loaded to a quiet network and swept by axe: more than a minute where the machine has other work.
    test.slow();
    await page.route('**/api/receptors/*/structure*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'chemical/x-pdb',
        body: 'ATOM      1  N   ALA A   1      58.990  58.470  49.190  1.00 20.00           N\nEND\n',
      }),
    );

    await signIn(page, '/', { state: 'screens' });
    for (const route of ROUTES) {
      await open(page, route, { state: 'screens' });
      await expect(page.locator('main#main')).not.toBeEmpty();
      await page.waitForLoadState('networkidle');
      expect(await unexplainedDisabled(page), `unexplained disabled control on ${route}`).toEqual([]);
      await expectNoSeriousAxeViolations(page);
    }
  });

  test('MoleculePage MedChem & SAR and Contacts 2D diagram tabs render cleanly and pass axe', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/results/benznidazole', { state: 'screens' });
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-metric="qed_estimate"]')).toBeVisible();
    await page.getByRole('tab', { name: /MedChem & SAR/i }).click();
    await expect(page.locator('[data-medchem-panel]')).toBeVisible();
    await expect(page.locator('[data-medchem-motifs]')).toBeVisible();
    await expect(page.locator('[data-sar-neighbors]')).toBeVisible();
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);

    await page.getByRole('tab', { name: /Contacts/i }).click();
    await expect(page.getByRole('heading', { name: 'Contacts for pose 1' })).toBeVisible();
    await expect(page.locator('[data-pocket-diagram-2d]')).toBeVisible();
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('ComparePage supports intra-screen engine mode, selectivity filters, and rank movers cleanly', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/compare', { state: 'screens' });
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-compare-summary]')).toBeVisible();
    await expect(page.locator('[data-compare-selectivity-filter]')).toBeVisible();
    await page.getByRole('button', { name: /Two engines in one screen/i }).click();
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-compare-summary]')).toBeVisible();
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('ExportPage supports PyMOL session, SLURM script preview, and pre-build archive manifest preview cleanly', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/export', { state: 'screens' });
    await page.waitForLoadState('networkidle');
    await page.getByRole('radio', { name: /PyMOL \(load\.pml\)/i }).click();
    await page.getByRole('radio', { name: /HPC SLURM job \(run\.sbatch\)/i }).click();
    await page.getByRole('button', { name: /Preview archive manifest/i }).click();
    await expect(page.locator('[data-export-manifest]')).toBeVisible();
    await expect(page.locator('[data-export-manifest]')).toContainText('load.pml');
    await expect(page.locator('[data-export-manifest]')).toContainText('run.sbatch');
    await page.getByRole('button', { name: /Preview SLURM script/i }).click();
    await expect(page.locator('main#main')).toContainText('#SBATCH');
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });
});



