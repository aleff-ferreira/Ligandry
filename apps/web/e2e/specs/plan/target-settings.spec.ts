// The Target step's settings on the settings pattern (UX_SPEC 4.1, 4.4, 4.7): the pH, the waters and the additives each print the server's default, say Changed,
// reset by the same request the control uses, can be put back (`Restore {previous}`, from the step's own small history, also listed in the settings tray), and Compare
// sets the value beside the default with the server's sentence and, where the server states no consequence, `No estimate for this setting.`
// A receptor with waters and additives is held by this spec (the fake API's has neither), so the requests the page sends are the ones asserted.
// Set LIGANDRY_SHOTS to a folder to leave screenshots of the step in both themes at three widths (for looking at the design; not a visual baseline).
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../../helpers';
import { installDouble } from './double';

const SCENARIO = { state: 'ready' } as const;
const SHOTS = process.env.LIGANDRY_SHOTS ? resolve(process.env.LIGANDRY_SHOTS) : null;
const MINIMAL_PDB = ['ATOM      1  N   ALA A   1      58.990  58.470  49.190  1.00 20.00           N', 'ATOM      2  CA  ALA A   1      60.100  59.200  49.800  1.00 20.00           C', 'END'].join('\n');

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a test document

const receptorDoc = (): Json => ({
  id: 'tgt-cofactor',
  name: 'cofactor_fixture.pdb',
  filename: 'cofactor_fixture.pdb',
  format: 'pdb',
  sha256: 'c0fac70r00000000000000000000000000000000000000000000000000000000',
  size_bytes: 400000,
  atoms: 3184,
  heavy_atoms: 3184,
  hydrogens: 0,
  hydrogens_state: 'absent',
  models: 1,
  model_chosen: 1,
  chains: [{ id: 'A', residues: 212, keep: true, kind: 'protein', gaps: [] }],
  altlocs: [],
  waters: { count: 112, choice: 'remove' },
  hetero: [
    { key: 'GOL', resname: 'GOL', count: 3, atoms: 18, category: 'additive', role_label: 'glycerol', default: 'remove', choice: 'remove', per_engine: [] },
    { key: 'SO4', resname: 'SO4', count: 2, atoms: 10, category: 'additive', role_label: 'sulphate', default: 'remove', choice: 'remove', per_engine: [] },
  ],
  nonstandard_residues: [],
  disulfides: [],
  ph: 7.4,
  ph_used: true,
  histidines: [],
  is_example: false,
  pockets: [],
  used_by: [],
  created_at: '2026-11-06T08:00:00.000Z',
  updated_at: '2026-11-06T08:00:00.000Z',
  source: { kind: 'upload', name: 'cofactor_fixture.pdb' },
  flexibility: 'rigid',
  prepared: null,
  prepare_job: null,
  bounding_box: null,
  center_of_mass: null,
});

/** A receptor that applies the choices it is sent, bumps its ETag and refuses a stale `If-Match`, and records every request. */
async function holdReceptor(page: Page) {
  let doc = receptorDoc();
  let version = 1;
  const patches: { body: Json; ifMatch: string | undefined }[] = [];
  await page.route('**/api/receptors/tgt-cofactor', async (route) => {
    const request = route.request();
    const etag = () => `"r${version}"`;
    const body = () => ({ ...doc, etag: etag() });
    if (request.method() === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', headers: { etag: etag() }, body: JSON.stringify(body()) });
    if (request.method() === 'PATCH') {
      const choices = request.postDataJSON() as Json;
      const ifMatch = request.headers()['if-match'];
      patches.push({ body: choices, ifMatch });
      if (ifMatch !== etag()) return route.fulfill({ status: 412, contentType: 'application/json', body: JSON.stringify({ code: 'E_ETAG', title: 'This protein changed in another tab.' }) });
      if (choices.ph !== undefined) doc = { ...doc, ph: choices.ph };
      if (choices.waters !== undefined) doc = { ...doc, waters: { ...doc.waters, choice: choices.waters } };
      if (choices.hetero) doc = { ...doc, hetero: doc.hetero.map((h: Json) => (choices.hetero[h.key] ? { ...h, choice: choices.hetero[h.key] } : h)) };
      version += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { etag: etag() }, body: JSON.stringify(body()) });
    }
    return route.fallback();
  });
  return { patches, doc: () => doc };
}

async function open(page: Page) {
  await page.route('**/api/receptors/*/structure*', (route) => route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: MINIMAL_PDB }));
  await installDouble(page, { draft: { target: { receptor_id: 'tgt-cofactor' }, molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 } } });
  const held = await holdReceptor(page);
  await signIn(page, '/screens/new/target', SCENARIO);
  await expect(page.locator('[data-setting="target:ph"]')).toBeVisible();
  return held;
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

const ph = (page: Page) => page.locator('[data-setting="target:ph"]');
const waters = (page: Page) => page.locator('[data-setting="target:waters"]');
const additives = (page: Page) => page.locator('[data-setting="target:additives"]');

test.describe('target step settings: default, Changed, Reset, Undo and Compare', () => {
  test('the pH prints the server\'s default, a change is marked, Restore puts the previous value back by the same request', async ({ page }) => {
    const held = await open(page);
    await expect(ph(page).locator('[data-setting-default]')).toContainText('7.4');
    await expect(ph(page).locator('[data-changed-chip]')).toHaveCount(0);
    await ph(page).getByRole('slider').focus();
    await page.keyboard.press('ArrowRight');
    await expect(ph(page).locator('[data-changed-chip]')).toBeVisible();
    await expect.poll(() => held.patches.length).toBe(1);
    expect(held.patches[0]).toEqual({ body: { ph: 7.5 }, ifMatch: '"r1"' });
    await shoot(page, 'target-ph-changed');
    // The step's own Undo: the previous value, in the button, and the same request puts it back (with the ETag the server just gave).
    await ph(page).getByRole('button', { name: 'Restore 7.4' }).click();
    await expect.poll(() => held.patches.length).toBe(2);
    expect(held.patches[1]).toEqual({ body: { ph: 7.4 }, ifMatch: '"r2"' });
    await expect(ph(page).locator('[data-changed-chip]')).toHaveCount(0);
    expect(held.doc().ph).toBe(7.4);
  });

  test('Compare sets the value beside the server\'s default with its sentence, and says there is no estimate where the server states none', async ({ page }) => {
    const held = await open(page);
    await ph(page).getByRole('slider').focus();
    await page.keyboard.press('ArrowRight');
    await expect(ph(page).locator('[data-changed-chip]')).toBeVisible();
    await ph(page).getByRole('button', { name: 'Compare' }).click();
    const body = page.locator('[data-compare-values]');
    await expect(body).toBeVisible();
    await expect(body.locator('[data-compare-default]')).toContainText('7.4');
    await expect(body.locator('[data-compare-yours]')).toContainText('7.5');
    await expect(body).toContainText('Why this is the default:');
    await expect(body).toContainText('No estimate for this setting.');
    await shoot(page, 'target-compare');
    await body.getByRole('button', { name: 'Use the default' }).click();
    await expect.poll(() => held.patches.length).toBe(2);
    expect(held.patches[1]?.body).toEqual({ ph: 7.4 });
  });

  test('the waters and the additives: the default in words, Changed, Reset sends the default, and the tray lists the recent changes with Restore', async ({ page }) => {
    const held = await open(page);
    await expect(waters(page).locator('[data-setting-default]')).toContainText('Remove');
    await waters(page).getByRole('switch').click();
    await expect(waters(page).locator('[data-changed-chip]')).toBeVisible();
    await expect.poll(() => held.patches.length).toBe(1);
    expect(held.patches[0]?.body).toEqual({ waters: 'keep' });

    await additives(page).getByRole('switch').first().click();
    await expect(additives(page).locator('[data-changed-chip]')).toBeVisible();
    await expect.poll(() => held.patches.length).toBe(2);
    expect(held.patches[1]?.body).toEqual({ hetero: { GOL: 'keep' } });
    await shoot(page, 'target-waters-additives');

    // The group has one Reset: every additive back to the default.
    await additives(page).getByRole('button', { name: /^Reset/ }).click();
    await expect.poll(() => held.patches.length).toBe(3);
    expect(held.patches[2]?.body).toEqual({ hetero: { GOL: 'remove', SO4: 'remove' } });
    await expect(additives(page).locator('[data-changed-chip]')).toHaveCount(0);

    // The settings tray lists what is different now and the recent changes to the protein, each with what puts it back.
    await page.getByRole('button', { name: /settings? changed/ }).click();
    const tray = page.getByRole('dialog', { name: 'Settings that differ from the recommended defaults' });
    await expect(tray.locator('[data-change="target:waters"]')).toContainText('Keep as part of the protein');
    const recent = tray.locator('[data-recent-target]');
    await expect(recent).toBeVisible();
    await expect(recent.locator('[data-receptor-edit]').first()).toBeVisible();
    await shoot(page, 'target-tray');
    // Resetting the waters from the tray is the same request as the control's.
    await tray.locator('[data-change="target:waters"]').getByRole('button', { name: /^Reset/ }).click();
    await expect.poll(() => held.patches.length).toBe(4);
    expect(held.patches[3]?.body).toEqual({ waters: 'remove' });
    await expect(waters(page).locator('[data-changed-chip]')).toHaveCount(0);
  });

  test('a stale ETag is the server\'s to refuse: the step does not pretend the change was made', async ({ page }) => {
    const held = await open(page);
    // Another tab changed the protein: the next request carries a stale ETag and the server answers 412.
    await page.route('**/api/receptors/tgt-cofactor', async (route) => {
      if (route.request().method() === 'PATCH') {
        held.patches.push({ body: route.request().postDataJSON() as Json, ifMatch: route.request().headers()['if-match'] });
        return route.fulfill({ status: 412, contentType: 'application/json', body: JSON.stringify({ code: 'E_ETAG', title: 'This protein changed in another tab.' }) });
      }
      return route.fallback();
    });
    await waters(page).getByRole('switch').click();
    await expect.poll(() => held.patches.length).toBeGreaterThan(0);
    // Nothing was recorded as done: no Restore is offered for a change the server refused.
    await expect(waters(page).getByRole('button', { name: /^Restore/ })).toHaveCount(0);
    expect(held.doc().waters.choice).toBe('remove');
  });

  test('preparing the protein polls until finished and updates ETag so immediate settings edits succeed without 412', async ({ page }) => {
    await installDouble(page, {
      draft: {
        target: { receptor_id: 'tgt-cofactor' },
        molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
      },
    });
    await signIn(page, '/screens/new/target', SCENARIO);
    await expect(waters(page)).toBeVisible();

    const prepBtn = page.getByRole('button', { name: 'Prepare protein now' });
    await prepBtn.click();
    await expect(page.getByText(/added hydrogens at pH 7\.4/)).toBeVisible();

    await waters(page).getByRole('switch').click();
    await expect(waters(page).locator('[data-changed-chip]')).toBeVisible();
    await expect(page.getByText(/This target changed|Another tab/i)).toHaveCount(0);
  });
});

test.describe('target step settings: accessibility', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean with a changed pH, Compare open and the tray open, in ${theme}`, async ({ page }) => {
      await withAppearance(page, { theme });
      await open(page);
      await ph(page).getByRole('slider').focus();
      await page.keyboard.press('ArrowRight');
      await expect(ph(page).locator('[data-changed-chip]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      await ph(page).getByRole('button', { name: 'Compare' }).click();
      await expect(page.locator('[data-compare-values]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /settings? changed/ }).click();
      await expect(page.getByRole('dialog', { name: 'Settings that differ from the recommended defaults' })).toBeVisible();
      await expectNoSeriousAxeViolations(page);
    });
  }

  test('axe is clean on the target settings @forced-colors', async ({ page }) => {
    await open(page);
    await waters(page).getByRole('switch').click();
    await expect(waters(page).locator('[data-changed-chip]')).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  });

  test('the glossary help beside the pH opens its one plain sentence on focus', async ({ page }) => {
    await open(page);
    await ph(page).getByRole('button', { name: /^Explain/ }).focus();
    await expect(page.getByText(/acidic|charge/i).last()).toBeVisible();
  });
});

test.describe('screenshots for looking at the design', () => {
  test.skip(!SHOTS, 'set LIGANDRY_SHOTS to take them');
  for (const theme of ['dark', 'light'] as const) {
    for (const [width, height, size] of [[1440, 900, 'desktop'], [820, 1180, 'tablet'], [390, 844, 'phone']] as const) {
      test(`${theme}, ${size}`, async ({ page }) => {
        await withAppearance(page, { theme });
        await page.setViewportSize({ width, height });
        await open(page);
        await waters(page).getByRole('switch').click();
        await ph(page).getByRole('slider').focus();
        await page.keyboard.press('ArrowRight');
        await expect(ph(page).locator('[data-changed-chip]')).toBeVisible();
        await ph(page).scrollIntoViewIfNeeded();
        await shoot(page, `target-${theme}-${size}-settings`);
        await page.getByRole('button', { name: /settings? changed/ }).click();
        await shoot(page, `target-${theme}-${size}-tray`);
      });
    }
  }
});
