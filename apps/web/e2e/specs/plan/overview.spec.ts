// NEW.OVERVIEW (UX_SPEC 4.0, 4.7) in a real browser, against the contract double.
import { expect, test } from '@playwright/test';
import { defaultParseSearch } from '@tanstack/react-router';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../../helpers';
import { unexplainedDisabled } from './disabled';
import { installDouble } from './double';

const SCENARIO = { state: 'ready' } as const;

test.describe('NEW.OVERVIEW', () => {
  test('draws six cards, one per step, each with its status, a one-line summary and Open', async ({ page }) => {
    await installDouble(page);
    await signIn(page, '/screens/new', SCENARIO);
    const cards = page.locator('[data-overview-card]');
    await expect(cards).toHaveCount(6);
    expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-overview-card')))).toEqual(['target', 'pocket', 'molecules', 'engines', 'flexibility', 'review']);
    await expect(page.locator('[data-overview-card="target"]')).toContainText('tr.pdb, chains A and B');
    await expect(page.locator('[data-overview-card="target"]')).toContainText('Done');
    await expect(page.locator('[data-overview-card="review"]')).toContainText('Everything needed is chosen. Review it, then start.');
    for (const card of await cards.all()) await expect(card.getByRole('button', { name: /^Open / })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Run the Example instead' })).toHaveAttribute('href', '/examples');
  });

  test('AC-NEW.OVERVIEW-01: every card opens its step with its draft intact', async ({ page }) => {
    const double = await installDouble(page, { draft: { name: 'Overview draft' } });
    await signIn(page, '/screens/new', SCENARIO);
    for (const [step, path] of [['Protein', 'target'], ['Pocket', 'pocket'], ['Molecules', 'molecules'], ['Engines', 'engines'], ['Flexibility', 'flexibility'], ['Review and start', 'review']] as const) {
      await page.goto('/screens/new?state=ready');
      await expect(page.locator('[data-overview-card]').first()).toBeVisible();
      await page.getByRole('button', { name: `Open ${step}` }).click();
      await expect(page).toHaveURL(new RegExp(`/screens/new/${path}(\\?.*)?$`));
    }
    // The pages that draw inside the frame show the same draft, by name, and nothing was created or lost on the way.
    for (const path of ['engines', 'review']) {
      await page.goto(`/screens/new/${path}?state=ready`);
      await expect(page.getByRole('textbox', { name: 'Screen name' })).toHaveValue('Overview draft');
    }
    expect(double.drafts.size).toBe(1);
    expect(double.find('POST', '/api/drafts')).toHaveLength(0);
    expect(double.find('PATCH', '/api/drafts/')).toHaveLength(0);
  });

  test('opens a step from the card without a reload: the draft in memory stays', async ({ page }) => {
    await installDouble(page, { draft: { name: 'In memory' } });
    await signIn(page, '/screens/new', SCENARIO);
    await expect(page.locator('[data-overview-card]').first()).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { __kept: string }).__kept = 'same document';
    });
    await page.getByRole('button', { name: 'Open Engines' }).click();
    await expect(page.locator('[data-engine-card="autodock-gpu"]')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __kept?: string }).__kept)).toBe('same document');
  });

  test('AC-NEW.OVERVIEW-02: Review opens with nothing chosen and lists what is missing, with links', async ({ page }) => {
    const double = await installDouble(page, { draft: false });
    await signIn(page, '/screens/new/review', SCENARIO);
    await expect(page.getByText('Nothing is chosen yet. This is what a screen needs; each line opens the step that fills it.')).toBeVisible();
    const items = page.locator('[data-readiness-item]');
    await expect(items).toHaveCount(5);
    for (const item of await items.all()) await expect(item).toContainText('Not started');
    for (const [name, path] of [['Protein', 'target'], ['Pocket', 'pocket'], ['Molecules', 'molecules'], ['Engines', 'engines'], ['Flexibility', 'flexibility']] as const) {
      await expect(page.locator('[data-readiness]').getByRole('link', { name })).toHaveAttribute('href', `/screens/new/${path}`);
    }
    // Looking at it created nothing.
    expect(double.drafts.size).toBe(0);
    expect(double.find('POST', '/api/drafts')).toHaveLength(0);
    await page.locator('[data-readiness]').getByRole('link', { name: 'Pocket' }).click();
    await expect(page).toHaveURL(/\/screens\/new\/pocket$/);
  });

  test('Guide me walks the first step that is not done', async ({ page }) => {
    const draftId = '123456789012';
    const double = await installDouble(page, { draft: { id: draftId } });
    double.setReadiness('molecules', 'missing');
    await signIn(page, '/screens/new', SCENARIO);
    await expect(page.locator('[data-overview-card="molecules"]')).toContainText('Not started', { timeout: 8000 });
    await page.getByRole('button', { name: 'Guide me' }).click();
    await expect(page).toHaveURL((url) => {
      const search = defaultParseSearch(url.search) as { draft?: unknown };
      return url.pathname === '/screens/new/molecules' && search.draft === draftId;
    });
  });

  test('Guide me starts at the protein when nothing exists yet', async ({ page }) => {
    await installDouble(page, { draft: false });
    await signIn(page, '/screens/new', SCENARIO);
    await expect(page.getByRole('button', { name: 'Guide me' })).toBeVisible();
    await page.getByRole('button', { name: 'Guide me' }).click();
    await expect(page).toHaveURL(/\/screens\/new\/target$/);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean on the overview in ${theme}`, async ({ page }) => {
      await withAppearance(page, { theme });
      await installDouble(page, { overLimit: true });
      await signIn(page, '/screens/new', SCENARIO);
      await expect(page.locator('[data-overview-card]').first()).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      expect(await unexplainedDisabled(page)).toEqual([]);
    });
  }
});
