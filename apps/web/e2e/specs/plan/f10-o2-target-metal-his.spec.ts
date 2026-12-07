// F10 O1 & O2a-d: multi-chain metal card chain labels, deselected-chain ion & histidine filtering,
// histidine 'auto' default & PROPKA tag surfacing, and Waters: keep + Prepare protein now without 412 race.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, signIn } from '../../helpers';
import { unexplainedDisabled } from './disabled';
import { installDouble } from './double';

const SCENARIO = { state: 'ready' } as const;
const MINIMAL_PDB = [
  'ATOM      1  N   ALA A   1      58.990  58.470  49.190  1.00 20.00           N',
  'ATOM      2  N   ALA M   1      60.100  59.200  49.800  1.00 20.00           N',
  'END',
].join('\n');

test.describe('F10 O1 & O2a-d: multi-chain zinc target, chain cleanup, histidine PROPKA/auto, and water prep', () => {
  test('renders chain-labeled metal cards, filters deselected chain ions/histidines, surfaces PROPKA/auto, and preserves Waters: keep across Prepare without 412', async ({
    page,
  }) => {
    await page.route('**/api/receptors/*/structure*', (route) =>
      route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: MINIMAL_PDB }),
    );
    await installDouble(page, {
      draft: {
        target: { receptor_id: 'tgt-mmp1-zn' },
        molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
      },
    });
    await signIn(page, '/screens/new/target', SCENARIO);

    const report = page.locator('[data-target-report="tgt-mmp1-zn"]');
    await expect(report).toBeVisible();

    // O2d: One card per residue name, naming its kept chains (Keep and Remove are one choice for a residue name, F162): the zinc of
    // chains A and M is one card, the calcium of chain M another (the deselected chain G is stripped initially).
    const heteroSection = report.locator('[data-target-hetero]');
    await expect(heteroSection).toContainText('ZN ×4 (chains A, M)');
    await expect(heteroSection).toContainText('CA (Chain M) ×3');
    await expect(heteroSection).not.toContainText('ZN (Chain G)');

    // O2b: Unset histidines default to 'auto' (never 'HIE'); file-annotated M:218 shows File: HIE.
    const hisA10 = report.getByRole('combobox', { name: 'A:10' });
    const hisM222 = report.getByRole('combobox', { name: 'M:222' });
    const hisM218 = report.getByRole('combobox', { name: 'M:218' });
    await expect(hisA10).toHaveValue('auto');
    await expect(hisM222).toHaveValue('auto');
    await expect(hisM218).toHaveValue('HIE');
    await expect(report).toContainText('File: HIE');

    // O2c: Unchecking Chain A removes Chain A's ZN metal card and A:10 histidine via PATCH /api/receptors/tgt-mmp1-zn.
    const chainACheckbox = report.getByRole('checkbox', { name: /Chain A \(protein/ });
    await expect(chainACheckbox).toBeChecked();
    await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/receptors/tgt-mmp1-zn') && r.request().method() === 'PATCH' && r.status() === 200,
      ),
      chainACheckbox.click(),
    ]);
    await expect(chainACheckbox).not.toBeChecked();
    await expect(heteroSection).not.toContainText('ZN (Chain A)');
    await expect(heteroSection).toContainText('ZN (Chain M) ×2');
    await expect(report.getByRole('combobox', { name: 'A:10' })).toHaveCount(0);

    // O2a + O1: Toggle Waters to keep, run Prepare protein now, verify Waters stays keep & PROPKA tag appears,
    // and an immediate histidine override PATCH succeeds with 200 (zero 412 race).
    const watersSwitch = report.locator('[data-setting="target:waters"]').getByRole('switch');
    await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/receptors/tgt-mmp1-zn') && r.request().method() === 'PATCH' && r.status() === 200,
      ),
      watersSwitch.click(),
    ]);
    await expect(watersSwitch).toBeChecked();

    await report.getByRole('button', { name: 'Prepare protein now' }).click();
    await expect(report.getByText(/added hydrogens at pH 7\.4/)).toBeVisible({ timeout: 10_000 });
    await expect(watersSwitch).toBeChecked();
    await expect(report).toContainText('PROPKA: HID');

    const patchWait = page.waitForResponse(
      (res) => res.url().includes('/api/receptors/tgt-mmp1-zn') && res.request().method() === 'PATCH',
    );
    await hisM222.selectOption('HID');
    const patchRes = await patchWait;
    expect(patchRes.status()).toBe(200);
    await expect(hisM222).toHaveValue('HID');
    await expect(page.getByText(/This target changed|Another tab/i)).toHaveCount(0);

    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });
});
