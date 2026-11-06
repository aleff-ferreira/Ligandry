// AC-NEW-04 in a real browser: every control that is disabled, or announced as unavailable, is described by text that is on the page.
// The same rule as `unexplainedDisabledControls` (src/shared/plan/a11y.ts), evaluated inside the page so it sees the real DOM.
import type { Page } from '@playwright/test';

export async function unexplainedDisabled(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const selector = 'button[disabled], input[disabled], select[disabled], textarea[disabled], [aria-disabled="true"]';
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      // A control inside a closed disclosure or hidden panel is not on the page.
      if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) continue;
      const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
      const reason = ids.map((id) => document.getElementById(id)?.textContent?.trim() ?? '').join(' ').trim();
      if (reason === '') out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 60)}"`);
    }
    return out;
  });
}
