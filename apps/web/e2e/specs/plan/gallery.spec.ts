// The gallery entries of the plan module (UX_SPEC 8.13, 10.3 rule 7): every one renders in every state, in both themes, both
// densities and under reduced motion, and axe finds nothing serious. Tagged @gallery: it runs against the dev server.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations } from '../../helpers';

const ENTRIES = ['Sentence', 'DecisionCard', 'DecisionInbox', 'NoticeRow', 'PriceTag', 'QuantityFigure', 'WhyNot', 'Policy', 'Disclosure', 'SchemaForm', 'ManagedList', 'SettingMeta', 'SettingRow', 'AdvancedPanel', 'ErrorSummary', 'PreviewStrip'];

interface Manifest {
  id: string;
  owner: string;
  states: string[];
}

test('every entry of the plan module is in the gallery, owned by W6, with its states @gallery', async ({ page }) => {
  await page.goto('/__gallery');
  const manifest = await page.evaluate(() => (window as unknown as { __ligandryGallery?: Manifest[] }).__ligandryGallery ?? []);
  for (const id of ENTRIES) {
    const entry = manifest.find((m) => m.id === id);
    expect(entry, `${id} is not in the gallery`).toBeTruthy();
    expect(entry?.owner).toBe('W6');
    expect(entry?.states.length).toBeGreaterThan(0);
    for (const state of entry?.states ?? []) await expect(page.locator(`[data-gallery-cell="${id}/${state}"]`)).toHaveCount(1);
  }
});

for (const theme of ['dark', 'light'] as const) {
  for (const density of ['comfortable', 'compact'] as const) {
    test(`the entries of the plan module have no serious axe violation in ${theme} and ${density} @gallery`, async ({ page }) => {
      for (const id of ENTRIES) {
        await page.goto(`/__gallery?entry=${id}&theme=${theme}&density=${density}`);
        await expect(page.locator(`[data-gallery-entry="${id}"]`)).toBeVisible();
        await expectNoSeriousAxeViolations(page);
      }
    });
  }
}

test('the Sentence cells carry the status words in text, never only the underline @gallery', async ({ page }) => {
  await page.goto('/__gallery?entry=Sentence&theme=light&motion=reduce');
  const cell = page.locator('[data-gallery-cell="Sentence/decision-open"]');
  await expect(cell.getByRole('link', { name: /3 molecules/ })).toHaveAttribute('data-slot-status', 'decision');
  await expect(cell).toContainText('a Decision is open');
});
