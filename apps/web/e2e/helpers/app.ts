// Driving the interface from a spec (UX_SPEC 13.1): signing in the way the real bootstrap does, opening a route in a
// chosen scenario, choosing the theme and density, and the keyboard-only helpers of 9.1.
import { expect, type Locator, type Page } from '@playwright/test';
import { scenarioQuery, type Scenario } from './fake-api';

/** A one-time setup token, in the shape the launcher prints (32 hex characters, UX_SPEC 3.5). */
export function token(): string {
  return Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
}

/**
 * Signs in exactly as the product does (2.4, 3.5): the token travels only in the URL fragment, the page exchanges it
 * once at `POST /api/session` and removes it with `history.replaceState`. The helper waits for that call, so a spec
 * never races the bootstrap.
 */
/** A route with the scenario's query added; a route that already has a query (`?pose=...`) keeps it and gains the scenario after an `&`. */
export function withScenario(route: string, scenario: Scenario = {}): string {
  const query = scenarioQuery(scenario);
  return route.includes('?') && query ? `${route}&${query.slice(1)}` : `${route}${query}`;
}

export async function signIn(page: Page, route = '/', scenario: Scenario = {}): Promise<void> {
  const session = page.waitForResponse((r) => r.url().includes('/api/session') && r.request().method() === 'POST');
  await page.goto(`${withScenario(route, scenario)}#t=${token()}`);
  await session;
  await expect(page.locator('#root')).not.toBeEmpty();
}

/** Opens a route in a scenario without the sign-in dance (the cookie is already set in this context). */
export async function open(page: Page, route: string, scenario: Scenario = {}): Promise<void> {
  await page.goto(withScenario(route, scenario));
  await expect(page.locator('#root')).not.toBeEmpty();
}

/** Sets the appearance the way the Settings page does, before the app reads it (per-viewer storage, 10.5). */
export async function withAppearance(
  page: Page,
  appearance: { theme?: 'dark' | 'light' | 'auto'; density?: 'comfortable' | 'compact'; layout?: 'guided' | 'workbench'; home?: 'next_step' | 'bridge'; motion?: 'auto' | 'reduce' },
): Promise<void> {
  // The record is the server's (7.4): without this the app would read the server copy and drop the local choice.
  await page.request.put('/api/settings', { data: { appearance } });
  await page.addInitScript((a) => {
    const state = {
      state: {
        appearance: {
          theme: 'auto',
          layout: 'guided',
          home: 'next_step',
          density: 'comfortable',
          motion: 'auto',
          text_size_pct: 100,
          patterns: false,
          more_contrast: false,
          single_key_shortcuts: true,
          ...a,
        },
        showProvenance: false,
        expertControls: false,
        railCollapsed: false,
        marginOpen: true,
        inspectorOpen: true,
      },
      version: 1,
    };
    try {
      window.localStorage.setItem('ligandry.ui', JSON.stringify(state));
    } catch {
      /* a browser without storage still renders (10.5) */
    }
  }, appearance);
}

/** The route's main region, which every page fills. */
export function main(page: Page): Locator {
  return page.locator('main#main');
}

/** Tab until the predicate holds, so a keyboard-only run can assert it reached a control (9.1 2.1.1). */
export async function tabUntil(page: Page, predicate: (selector: string) => boolean, limit = 60): Promise<string> {
  for (let i = 0; i < limit; i += 1) {
    await page.keyboard.press('Tab');
    const described = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el) return '';
      const label = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 60) ?? '';
      return `${el.tagName.toLowerCase()}|${el.getAttribute('data-testid') ?? ''}|${label}`;
    });
    if (predicate(described)) return described;
  }
  throw new Error(`nothing matched after ${limit} presses of Tab`);
}

/** Every focusable control must show a focus ring (8.2 rule 3): the outline is never removed. */
export async function focusRingVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return false;
    const style = getComputedStyle(el);
    return style.outlineStyle !== 'none' || style.boxShadow !== 'none';
  });
}
