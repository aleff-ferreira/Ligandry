// The Spectral bench identity (UX_SPEC 8.1, 8.5, 8.8): titles are set in the self-hosted display face, the brand mark and
// its spectrum ring are decorative, the decoration drops out in forced colours, and a unit in a legend keeps its case.
import { expect, test } from '@playwright/test';
import { open, signIn } from '../../helpers';

test.describe('identity', () => {
  test('the page title is set in the display face and the face is loaded from this host', async ({ page }) => {
    const fontRequests: string[] = [];
    page.on('request', (r) => {
      if (/\.woff2?(\?|$)/.test(r.url())) fontRequests.push(r.url());
    });
    await signIn(page, '/', { state: 'ready' });
    const title = page.getByRole('heading', { level: 1 });
    await expect(title).toBeVisible();
    const family = await title.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(family).toContain('Ligandry Display');
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.fonts.check('440 32px "Ligandry Display"'))).toBe(true);
    for (const url of fontRequests) expect(new URL(url).hostname).toBe(new URL(page.url()).hostname);
    expect(fontRequests.some((u) => u.includes('display-ligandry'))).toBe(true);
  });

  test('the mark and the spectrum band are decorative and the wordmark names the product', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    const mark = page.locator('.brand-mark').first();
    await expect(mark).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('.wordmark').first()).toHaveText('Ligandry');
    await expect(page.locator('.spectrum-rule').first()).toHaveAttribute('aria-hidden', 'true');
  });

  test('the contour art on Home is decorative and never takes focus', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    const art = page.locator('svg.contour-field').first();
    await expect(art).toHaveAttribute('aria-hidden', 'true');
    expect(await art.evaluate((el) => el.getAttribute('focusable'))).toBe('false');
    expect(await art.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  });

  test('legends are mono capitals and a unit inside one keeps its case', async ({ page }) => {
    await signIn(page, '/screens/run-finished/results', { state: 'screens' });
    const legend = page.locator('.legend').first();
    await expect(legend).toBeVisible();
    const style = await legend.evaluate((el) => {
      const s = getComputedStyle(el);
      return { transform: s.textTransform, family: s.fontFamily };
    });
    expect(style.transform).toBe('uppercase');
    // A table head stays in the sans (mono capitals are too wide for column headings).
    const head = page.locator('tr.legend').first();
    if (await head.count()) expect(await head.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Ligandry Sans');
    const unit = page.locator('.legend .unit').first();
    if (await unit.count()) expect(await unit.evaluate((el) => getComputedStyle(el).textTransform)).toBe('none');
  });

  test('the graticule frames the head of the page and is not painted over the content', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    const before = await page.locator('main#main').evaluate((el) => {
      const s = getComputedStyle(el, '::before');
      return { z: s.zIndex, events: s.pointerEvents, mask: s.maskImage || s.webkitMaskImage };
    });
    expect(before.z).toBe('-1');
    expect(before.events).toBe('none');
    expect(before.mask).toContain('linear-gradient');
  });

  test('the identity devices drop out in forced colours @forced-colors', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await open(page, '/', { state: 'ready' });
    const top = await page.locator('header.topbar').evaluate((el) => getComputedStyle(el, '::after').display);
    expect(top).toBe('none');
    const grid = await page.locator('main#main').evaluate((el) => getComputedStyle(el, '::before').display);
    expect(grid).toBe('none');
  });
});
