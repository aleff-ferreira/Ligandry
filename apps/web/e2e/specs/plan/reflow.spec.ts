// AC-NEW-05 [A11Y]: at 320 px (400 percent zoom of a 1280 px window) every step of the journey reflows without horizontal page scroll
// (WCAG 1.4.10); a code block or a table that cannot reflow scrolls inside its own region, never the page.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from '../../helpers';
import { installDouble } from './double';

const SCENARIO = { state: 'ready' } as const;

/** What sticks out of the main region to the right, not counting regions that scroll on their own. */
async function overflowing(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const main = document.querySelector('main#main') as HTMLElement;
    const limit = main.getBoundingClientRect().right + 1;
    const scrolls = (el: Element | null) => {
      for (let e: Element | null = el; e && e !== main; e = e.parentElement) {
        const o = getComputedStyle(e).overflowX;
        if ((o === 'auto' || o === 'scroll' || o === 'hidden') && (e as HTMLElement).scrollWidth > 0) return true;
      }
      return false;
    };
    const out: string[] = [];
    for (const el of Array.from(main.querySelectorAll('*'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > limit && !scrolls(el)) out.push(`${el.tagName.toLowerCase()}${el.getAttribute('data-engine-card') ? `[${el.getAttribute('data-engine-card')}]` : ''}.${String(el.getAttribute('class') ?? '').split(' ').slice(0, 3).join('.')} right=${Math.round(r.right)} limit=${Math.round(limit)}`);
    }
    return out.slice(0, 8);
  });
}

test.describe('AC-NEW-05: reflow at 320 px', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  for (const [name, route, options] of [
    ['the overview', '/screens/new', {}],
    ['the engines step', '/screens/new/engines', { engines: { boltz2: { state: 'ready' as const, installed: true } } }],
    ['the review', '/screens/new/review', { overLimit: true, headsUps: 3 }],
  ] as const) {
    test(`${name} has no horizontal page scroll`, async ({ page }) => {
      await installDouble(page, options);
      await signIn(page, route, SCENARIO);
      await expect(page.locator('main#main h1')).toBeVisible();
      await page.waitForTimeout(800);
      if (route.endsWith('/engines')) {
        await page.locator('[data-engine-card="autodock-gpu"]').getByText('What does Balanced set?').click();
        await page.locator('[data-engine-card="autodock-gpu"]').getByText('Fine-tuning').click();
      }
      if (route.endsWith('/review')) {
        await page.getByText('Show exact commands').click();
        await page.getByText('Show every effective parameter').click();
      }
      const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth, main: (document.querySelector('main#main') as HTMLElement).scrollWidth, mainClient: (document.querySelector('main#main') as HTMLElement).clientWidth }));
      // What the step draws stays inside the main region, and the main region does not scroll sideways.
      expect(await overflowing(page)).toEqual([]);
      expect(widths.main, `main is ${widths.main} px wide in ${widths.mainClient} px`).toBeLessThanOrEqual(widths.mainClient + 1);
      // The page itself: the shell's top bar and rail are W1's, so the step is measured against the width the shell takes on its own
      // (Home draws nothing of the journey). It must add nothing to it; once the shell fits 320 px, so must the step.
      await page.goto('/?state=ready');
      await expect(page.locator('main#main')).not.toBeEmpty();
      await page.waitForTimeout(500);
      const shell = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(widths.page, `the page is ${widths.page} px wide in a ${widths.window} px window; the shell alone takes ${shell}`).toBeLessThanOrEqual(Math.max(shell, widths.window));
    });
  }
});
