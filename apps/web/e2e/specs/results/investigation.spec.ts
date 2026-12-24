// The molecule page as one investigation (UX_SPEC 6.4, 6.5), in a real browser with the sample receptor and the real contacts of the sample
// pose: the one 3D view that the Pose and Contacts tabs share, the residue that is in front in the table, the map and the view at once, and
// the line and the label that the view draws only where its files give the server's distance.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_ROOT } from '../../helpers/fake-api';
import { expectNoSeriousAxeViolations, signIn } from '../../helpers';

const SCENARIO = { state: 'screens' } as const;
const TR = readFileSync(resolve(FAKE_ROOT, '../../ligandry/samples/tr.pdb'), 'utf8');
// The contacts of the first sample pose on the sample receptor, as the server's own functions find them (within 4.5 A).
const SAMPLE = JSON.parse(readFileSync(resolve(FAKE_ROOT, 'e2e/fixtures/contacts-sample.json'), 'utf8')) as {
  method: string;
  note: string;
  residues: Array<{ min_distance_A: number }>;
  pairs: Array<{ distance_angstrom: number }>;
};

async function open(page: Page): Promise<void> {
  await page.route('**/api/receptors/*/structure*', (route) => route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: TR }));
  await page.route('**/api/runs/*/receptor', (route) => route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: TR }));
  await page.route('**/api/runs/*/results/*/contacts*', (route) => {
    const url = new URL(route.request().url());
    const cutoff = Number(url.searchParams.get('cutoff_A') ?? 4);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        pose_id: url.searchParams.get('pose_id'),
        cutoff_A: cutoff,
        method: SAMPLE.method,
        note: SAMPLE.note,
        residues: SAMPLE.residues.filter((r) => r.min_distance_A <= cutoff),
        pairs: SAMPLE.pairs.filter((p) => p.distance_angstrom <= cutoff),
      }),
    });
  });
  await signIn(page, '/screens/run-finished/results/benznidazole', SCENARIO);
  await page.locator('[data-viewer-stage][data-gl="ready"]').waitFor({ timeout: 60_000 });
}

test.describe('the molecule page as one investigation', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the Contacts tab shows the very same 3D view, beside the map and the table', async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      (window as unknown as { __stage: Element | null }).__stage = document.querySelector('[data-viewer-stage]');
    });
    await page.getByRole('tab', { name: 'Contacts' }).click();
    await expect(page.locator('[data-contact-row="B:TYR110"]').first()).toBeVisible();
    const same = await page.evaluate(() => (window as unknown as { __stage: Element | null }).__stage === document.querySelector('[data-viewer-stage]'));
    expect(same, 'the view is not made again when the tab changes').toBe(true);
    const view = await page.locator('[data-viewer-stage]').boundingBox();
    const map = await page.locator('[data-pocket-diagram-2d]').boundingBox();
    expect(view && map && view.x + view.width <= map.x + 1, 'the view stands beside the map').toBe(true);
    await expect(page.locator('[data-viewer-stage]')).toHaveAttribute('data-gl', 'ready');
  });

  test('stepping to the next molecule keeps the same 3D view, and its camera, while the numbers of the next one come', async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      (window as unknown as { __stage: Element | null }).__stage = document.querySelector('[data-viewer-stage]');
    });
    await page.getByRole('button', { name: /^Next/ }).first().click();
    await expect(page.getByRole('heading', { name: 'nifurtimox' })).toBeVisible();
    await expect(page.locator('[data-viewer-stage][data-gl="ready"]')).toBeVisible();
    const same = await page.evaluate(() => (window as unknown as { __stage: Element | null }).__stage === document.querySelector('[data-viewer-stage]'));
    expect(same, 'the canvas, the context and the camera are the same ones').toBe(true);
  });

  test('a residue picked in the table is in front in the map and in the view, and the view says its contact', async ({ page }) => {
    await open(page);
    await page.getByRole('tab', { name: 'Contacts' }).click();
    const row = page.locator('[data-contact-row="B:TYR110"]').first();
    await row.hover();
    await expect(row).toHaveAttribute('data-spot', '');
    await expect(page.locator('[data-diagram-residue="B:TYR110"]')).toHaveAttribute('data-active', 'true');
    await row.getByRole('button', { name: 'B:TYR110' }).click();
    await page.mouse.move(2, 2);
    // The nearest pair of the residue, between the atoms of the files whose distance is the server's: the label names both atoms and the number.
    await expect(page.locator('[data-viewer-contact]')).toBeVisible();
    await expect(page.locator('[data-viewer-contact]')).toHaveText(/^B:TYR110 OH to \w+: 2\.75 Å$/);
    // Its table lists every pair of its atoms with the pose's, nearest first.
    const rows = page.locator('[data-contact-row="B:TYR110"]');
    expect(await rows.count()).toBeGreaterThan(1);
    expect(await rows.first().textContent()).toContain('OH ·');
    await expect(page.locator('[data-diagram-anchor="B:TYR110"]')).toBeVisible();
  });

  test('the table and the map are reachable and operable by keyboard alone, and axe finds nothing serious', async ({ page }) => {
    await open(page);
    await page.getByRole('tab', { name: 'Contacts' }).click();
    const first = page.locator('[data-contact-row] button').first();
    await first.focus();
    const residue = await first.textContent();
    // Focus is the pointer for the other two views.
    await expect(page.locator(`[data-diagram-residue="${residue}"]`)).toHaveAttribute('data-active', 'true');
    await page.keyboard.press('Enter');
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    await expectNoSeriousAxeViolations(page);
  });
});
