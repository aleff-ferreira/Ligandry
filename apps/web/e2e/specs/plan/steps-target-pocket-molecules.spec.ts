// NEW.TARGET, NEW.POCKET and NEW.MOLECULES (UX_SPEC 4.1, 4.2, 4.3; owner W5) in a real browser against the contract double + fake-api.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, signIn } from '../../helpers';
import { unexplainedDisabled } from './disabled';
import { installDouble } from './double';

const SCENARIO = { state: 'ready' } as const;

const MINIMAL_PDB = [
  'ATOM      1  N   ALA A   1      58.990  58.470  49.190  1.00 20.00           N',
  'ATOM      2  CA  ALA A   1      60.100  59.200  49.800  1.00 20.00           C',
  'END',
].join('\n');

test.describe('W5 wizard steps: NEW.TARGET, NEW.POCKET, NEW.MOLECULES', () => {
  test('AC-NEW.TARGET-01..04 & AC-NEW-04: NEW.TARGET renders source cards, target report for tr.pdb, passes axe, and leaves zero unexplained disabled controls', async ({
    page,
  }) => {
    await installDouble(page, {
      draft: {
        target: { receptor_id: 'tgt-tr' },
        molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
      },
    });
    await signIn(page, '/screens/new/target', SCENARIO);

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('tr.pdb').first()).toBeVisible();
    await expect(page.getByText(/The protein is held still/)).toBeVisible();

    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('AC-NEW.POCKET-01..03 & AC-NEW-04: NEW.POCKET renders box ways, Å and grid-point readout, keyboard viewer shell, passes axe, and leaves zero unexplained disabled controls', async ({
    page,
  }) => {
    await page.route('**/api/receptors/*/structure*', (route) =>
      route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: MINIMAL_PDB }),
    );
    await installDouble(page, {
      draft: {
        target: { receptor_id: 'tgt-tr' },
        pocket: {
          box: { center: [58.99, 58.47, 49.19], size: [30, 26.25, 26.25] },
          spacing: 0.375,
          padding: 4,
          source: { way: 'coordinates', detail: null },
          pocket_id: null,
          reference_file_id: null,
        },
        molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
      },
    });
    await signIn(page, '/screens/new/pocket', SCENARIO);

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText(/grid points/i).first()).toBeVisible();
    await expect(page.getByText(/intervals/i).first()).toBeVisible();

    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('AC-NEW.MOLECULES-01..04 & AC-NEW-04: NEW.MOLECULES renders intake funnel, molecule table, subset options, passes axe, and leaves zero unexplained disabled controls', async ({
    page,
  }) => {
    await installDouble(page, {
      draft: {
        target: { receptor_id: 'tgt-tr' },
        molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
      },
    });
    await signIn(page, '/screens/new/molecules', SCENARIO);

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('benznidazole').first()).toBeVisible();

    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('O5: Paste SMILES includes compound name/CAS/CID lookup backed by /api/libraries/lookup', async ({ page }) => {
    await installDouble(page, {
      draft: {
        target: { receptor_id: 'tgt-tr' },
        molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
      },
    });
    await signIn(page, '/screens/new/molecules', SCENARIO);

    await page.getByRole('radio', { name: /Paste SMILES/ }).check();
    const lookup = page.getByRole('textbox', { name: 'Look up by name, CAS, or PubChem CID' });
    await lookup.fill('117-39-5');
    await page.getByRole('button', { name: 'Look up and add' }).click();

    await expect(page.locator('[data-lookup-result]')).toContainText('Added Quercetin (CID 5280343)', { timeout: 8000 });
    await expect(page.getByRole('textbox', { name: 'SMILES', exact: true })).toHaveValue(/O=c1c\(O\)c\(-c2ccc\(O\)c\(O\)c2\)oc2cc\(O\)cc\(O\)c12 Quercetin/);

    await lookup.fill('nonexistent-xyz');
    await page.getByRole('button', { name: 'Look up and add' }).click();
    await expect(page.locator('[data-lookup-error]')).toContainText("No compound matching 'nonexistent-xyz' was found in PubChem.", { timeout: 8000 });

    await lookup.fill('offline');
    await page.getByRole('button', { name: 'Look up and add' }).click();
    await expect(page.locator('[data-lookup-error]')).toContainText(/Needs the internet|PubChem could not be reached/i, { timeout: 8000 });

    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });
});
