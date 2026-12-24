// The gallery is a deliverable of M0 (UX_SPEC 12): every component of 8.13 renders in both themes and both densities
// and axe is clean on the whole page. The list of entries is read from the page itself (`__ligandryGallery`), so the
// test can never drift from what the gallery renders. Tagged @gallery: it runs against the dev server, the only place
// /__gallery exists (the production bundle never carries it, 2.3).
import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousAxeViolations } from '../../helpers';

interface ManifestEntry {
  id: string;
  group: string;
  owner: string;
  states: string[];
}

async function manifest(page: Page): Promise<ManifestEntry[]> {
  return page.evaluate(() => (window as unknown as { __ligandryGallery?: ManifestEntry[] }).__ligandryGallery ?? []);
}

test('every entry is listed, has states and renders @gallery', async ({ page }) => {
  // It waits for the dev server to compile every entry's modules on first use: 48 s on the baseline and 55 s on this branch at a load
  // of 75 on the machine, against the 60 s of an ordinary test, so it gets three times as long.
  test.slow();
  await page.goto('/__gallery');
  const entries = await manifest(page);
  expect(entries.length).toBeGreaterThan(20);
  await expect(page.locator('[data-gallery-entry]')).toHaveCount(entries.length);
  for (const entry of entries) {
    expect(entry.states.length, `${entry.id} has no state`).toBeGreaterThan(0);
    expect(entry.owner, `${entry.id} names no owner`).not.toBe('');
    await expect(page.locator(`[data-gallery-entry="${entry.id}"]`)).toBeVisible();
    for (const state of entry.states) {
      await expect(page.locator(`[data-gallery-cell="${entry.id}/${state}"]`)).toHaveCount(1);
    }
  }
});

for (const theme of ['dark', 'light'] as const) {
  for (const density of ['comfortable', 'compact'] as const) {
    test(`renders in ${theme} and ${density} with no serious axe violation @gallery`, async ({ page }) => {
      await page.goto(`/__gallery?theme=${theme}&density=${density}`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('html')).toHaveAttribute('data-density', density);
      expect(await page.locator('[data-gallery-cell]').count()).toBeGreaterThan(60);
      await expectNoSeriousAxeViolations(page);
    });
  }
}

test('a single cell can be addressed, which is what the visual baselines do @gallery', async ({ page }) => {
  await page.goto('/__gallery?entry=Figure&state=zero&theme=light&density=compact');
  await expect(page.locator('[data-gallery-cell]')).toHaveCount(1);
  await expect(page.locator('[data-gallery-cell="Figure/zero"]')).toBeVisible();
});
