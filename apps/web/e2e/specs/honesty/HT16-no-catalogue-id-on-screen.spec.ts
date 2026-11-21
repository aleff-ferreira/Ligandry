// HT16 in the browser (UX_SPEC 13.2, 9.4): no catalogue id is ever shown to a person. The catalogue's domains other than
// ui and errors load with the routes that use them (vite/message-domains.ts, src/shared/messages/domains), so the one
// way for a screen to fail is to ask for words that were not loaded: copy() then returns the id itself, and the person
// reads `plan.review.title`. Unit tests cannot see this (they load every domain), so this walks the BUILT page and looks
// at every visible text and every label, title and placeholder for anything shaped like `domain.id.field`.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from '../../helpers';

const ROUTES = [
  '/',
  '/examples',
  '/screens',
  '/screens/new',
  '/screens/new/target',
  '/screens/new/pocket',
  '/screens/new/molecules',
  '/screens/new/engines',
  '/screens/new/flexibility',
  '/screens/new/review',
  '/screens/run-finished',
  '/screens/run-finished/problems',
  '/screens/run-finished/results',
  '/screens/run-finished/results/benznidazole',
  '/screens/run-finished/consensus',
  '/screens/run-finished/receipts',
  '/screens/run-finished/record',
  '/screens/run-finished/export',
  '/targets',
  '/molecules',
  '/engines',
  '/engines/autodock-gpu',
  '/doctor',
  '/settings/appearance',
  '/settings/computer',
  '/settings/storage',
  '/settings/network',
  '/settings/privacy',
  '/settings/policies',
  '/settings/advanced',
  '/settings/about',
  '/setup/check',
  '/setup/choose',
  '/setup/review',
  '/setup/test',
  '/setup/done',
  '/compare',
];

/** `ui.state.loading`, `plan.review.title`, `install.S05.body`: a catalogue domain, then at least two more segments. */
const ID_SHAPE = /\b(?:ui|errors|install|engines|plan|flex|results)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+/g;

async function leaked(page: Page): Promise<string[]> {
  const found = await page.evaluate(() => {
    const strings: string[] = [document.body.innerText];
    for (const el of Array.from(document.querySelectorAll('[aria-label],[title],[placeholder],[alt]'))) {
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
        const value = el.getAttribute(name);
        if (value) strings.push(value);
      }
    }
    return strings;
  });
  const hits = new Set<string>();
  for (const text of found) for (const match of text.matchAll(ID_SHAPE)) hits.add(match[0]);
  return [...hits];
}

// One test per route, not one loop over all of them: the loop is as slow as every route together (a route with the 3D view draws it in
// software on a CI runner), so a single test timed out at one minute while no route showed an id. Each route has its own minute,
// the runner's workers share them, and a failure names the route.
test.describe('HT16: the interface never shows a catalogue id', () => {
  for (const route of ROUTES) {
    test(`HT16 ${route} shows no id instead of its words`, async ({ page }) => {
      const consoleMissing: string[] = [];
      page.on('console', (message) => {
        const text = message.text();
        if (text.includes('[copy]')) consoleMissing.push(text);
      });
      await signIn(page, route, { state: 'screens' });
      await expect(page.locator('#root')).not.toBeEmpty();
      await page.waitForLoadState('networkidle');
      const ids = await leaked(page);
      expect(ids, `${route} shows a catalogue id instead of words`).toEqual([]);
      expect(consoleMissing, `the catalogue warned:\n  ${consoleMissing.join('\n  ')}`).toEqual([]);
    });
  }
});
