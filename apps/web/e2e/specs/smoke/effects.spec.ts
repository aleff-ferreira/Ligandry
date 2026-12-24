// The tier of the surfaces (shared/shell/effects.ts): a browser that paints in software gets the light tier, the address can ask for either one,
// and the colours of the surfaces are the same in both.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from '../../helpers';

const ROUTE = '/screens/new/engines';

/** The widest blur, in px, among the shadows of the first element that matches. */
async function widestBlur(page: Page, selector: string): Promise<number> {
  return page.locator(selector).first().evaluate((node) => {
    const shadow = getComputedStyle(node).boxShadow;
    if (shadow === 'none') return 0;
    // A computed shadow reads `rgba(0, 0, 0, 0.5) 1px 2px 3px 0px inset`: offsets, then blur, then spread, after the colour.
    return Math.max(
      ...shadow.split(/,(?![^(]*\))/).map((layer) => Number.parseFloat((layer.replace(/(?:rgba?|color)\([^)]*\)/g, '').match(/-?[\d.]+px/g) ?? [])[2] ?? '0')),
    );
  });
}

const colours = (page: Page) =>
  page.evaluate(() => {
    const read = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const style = getComputedStyle(node);
      return [style.backgroundColor, style.color, style.borderTopColor].join(' | ');
    };
    return ['.panel', '.app-top', '.app-rail', 'button'].map(read);
  });

test.describe('the tier of the surfaces', () => {
  test('a browser that draws in software gets the light tier: no blurred shadow on a panel, and the finding is kept', async ({ page }) => {
    await signIn(page, ROUTE, { state: 'ready' });
    // The test browser draws with SwiftShader: its renderer says so as soon as the page is idle.
    await expect(page.locator('html')).toHaveAttribute('data-effects', 'light', { timeout: 30_000 });
    await expect(page.locator('.panel').first()).toBeVisible();
    expect(await widestBlur(page, '.panel')).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => localStorage.getItem('ligandry.effects'))).toBe('light');
    // The next visit is drawn light from the first picture, before the page has looked at anything.
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-effects', 'light');
  });

  test('the address asks for the full tier, and the panel then throws the soft shadow of the lamp', async ({ page }) => {
    await signIn(page, ROUTE, { state: 'ready' });
    await page.goto(`${ROUTE}?effects=full`);
    // The full bench has no word of its own on <html>: it is the page as it was before the tiers.
    await expect(page.locator('.panel').first()).toBeVisible();
    await expect(page.locator('html')).not.toHaveAttribute('data-effects', /.*/);
    // A panel stands 7 px over the bench: its last slice of shadow is blurred over 15 px.
    expect(await widestBlur(page, '.panel')).toBeGreaterThanOrEqual(10);
    // A visit that asked is not kept: without the question the tier is the one the browser's renderer gives.
    expect(await page.evaluate(() => localStorage.getItem('ligandry.effects'))).not.toBe('full');
  });

  test('the colours of the surfaces and of the text on them are the same in both tiers', async ({ page }) => {
    await signIn(page, ROUTE, { state: 'ready' });
    await page.goto(`${ROUTE}?effects=full`);
    await expect(page.locator('.panel').first()).toBeVisible();
    const full = await colours(page);
    await page.goto(`${ROUTE}?effects=light`);
    await expect(page.locator('.panel').first()).toBeVisible();
    expect(await colours(page)).toEqual(full);
    expect(full.filter(Boolean).length).toBeGreaterThan(2);
  });

  test('the blurred backdrop of the viewer\'s panels belongs to the full tier', async ({ page }) => {
    await signIn(page, ROUTE, { state: 'ready' });
    const backdrop = () =>
      page.evaluate(() => {
        document.getElementById('zz-glass')?.remove();
        const node = document.createElement('div');
        node.id = 'zz-glass';
        node.className = 'bg-glass';
        document.body.append(node);
        return getComputedStyle(node).backdropFilter;
      });
    await page.goto(`${ROUTE}?effects=full`);
    await expect(page.locator('.panel').first()).toBeVisible();
    expect(await backdrop()).toContain('blur(10px)');
    await page.goto(`${ROUTE}?effects=light`);
    await expect(page.locator('html')).toHaveAttribute('data-effects', 'light');
    expect(await backdrop()).toBe('none');
  });
});
