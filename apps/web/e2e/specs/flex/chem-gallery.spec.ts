// The gallery entries of the chemistry components (stream W7, UX_SPEC 8.13): each renders every state in both themes and both
// densities, and axe finds nothing serious in any of them. Run against the dev server (the only place /__gallery exists).
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations } from '../../helpers';

const ENTRIES = ['MoleculeDrawing', 'BondList', 'FlexBadge', 'FlexHeadline', 'RigidAcknowledgement', 'FreezeAssistant', 'FlexAuditPanel', 'PocketDiagram2D'] as const;

interface ManifestEntry {
  id: string;
  owner: string;
  states: string[];
}

test('the eight chemistry components are in the gallery, each with its states @gallery', async ({ page }) => {
  await page.goto('/__gallery');
  const manifest = await page.evaluate(() => (window as unknown as { __ligandryGallery?: ManifestEntry[] }).__ligandryGallery ?? []);
  const mine = manifest.filter((e) => e.owner === 'W7').map((e) => e.id);
  expect(mine.sort()).toEqual([...ENTRIES].sort());
  for (const entry of manifest.filter((e) => e.owner === 'W7')) expect(entry.states.length, `${entry.id} has no state`).toBeGreaterThanOrEqual(1);
});

for (const id of ENTRIES) {
  for (const theme of ['dark', 'light'] as const) {
    for (const density of ['comfortable', 'compact'] as const) {
      test(`${id} renders every state in ${theme} and ${density}, and axe is clean @gallery`, async ({ page }) => {
        await page.goto(`/__gallery?entry=${id}&theme=${theme}&density=${density}`);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const manifest = await page.evaluate(() => (window as unknown as { __ligandryGallery?: ManifestEntry[] }).__ligandryGallery ?? []);
        const entry = manifest.find((e) => e.id === id);
        expect(entry, `${id} is not in the gallery`).toBeTruthy();
        await expect(page.locator(`[data-gallery-entry="${id}"] [data-gallery-cell]`)).toHaveCount(entry?.states.length ?? -1);
        await expectNoSeriousAxeViolations(page);
      });
    }
  }
}
