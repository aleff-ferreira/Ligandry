// The gallery matrix of UX_SPEC 13.5: one screenshot per component x state x theme x density, taken in the pinned
// Chromium with animations disabled and reduced motion. Tagged @visual so the everyday suite stays fast. The
// baselines are created by `npm run test:e2e:visual` and change only through a reviewed pull request (13.5).
import { expect, test, type Page } from '@playwright/test';

interface ManifestEntry {
  id: string;
  states: string[];
}

async function manifest(page: Page): Promise<ManifestEntry[]> {
  return page.evaluate(() => (window as unknown as { __ligandryGallery?: ManifestEntry[] }).__ligandryGallery ?? []);
}

for (const theme of ['dark', 'light'] as const) {
  for (const density of ['comfortable', 'compact'] as const) {
    test(`gallery baselines in ${theme} and ${density} @visual`, async ({ page }) => {
      test.slow();
      await page.goto('/__gallery');
      await expect(page.locator('[data-gallery-entry]').first()).toBeVisible();
      const entries = await manifest(page);
      expect(entries.length).toBeGreaterThan(20);
      for (const entry of entries) {
        for (const state of entry.states) {
          await page.goto(`/__gallery?entry=${entry.id}&state=${encodeURIComponent(state)}&theme=${theme}&density=${density}&motion=reduce`);
          const cell = page.locator(`[data-gallery-cell="${entry.id}/${state}"]`);
          await expect(cell).toBeVisible();
          await expect(cell).toHaveScreenshot(`${entry.id}-${state}-${theme}-${density}.png`);
        }
      }
    });
  }
}
