// Accessibility checks (UX_SPEC 9.1, 13.6): axe-core on every route x theme x density, zero serious or critical.
// The helper fails with the rule id, the impact and the first node, so a failure names the component to fix.
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export interface AxeOptions {
  /** A region to scope the scan to; the default is the whole page. */
  include?: string;
  /** Rules to leave out, each with the reason it is excluded; the list must stay empty or be argued in review. */
  disableRules?: { id: string; why: string }[];
}

export async function axeViolations(page: Page, options: AxeOptions = {}) {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']);
  if (options.include) builder = builder.include(options.include);
  if (options.disableRules?.length) builder = builder.disableRules(options.disableRules.map((r) => r.id));
  const results = await builder.analyze();
  return results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

/** Asserts no serious or critical violation, printing what to fix (13.6). */
export async function expectNoSeriousAxeViolations(page: Page, options: AxeOptions = {}): Promise<void> {
  const violations = await axeViolations(page, options);
  const report = violations
    .map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes[0]?.target.join(' ')}\n    ${v.nodes[0]?.failureSummary?.split('\n').join(' ')}`)
    .join('\n  ');
  expect(violations.length, violations.length === 0 ? 'no serious or critical violations' : `axe found ${violations.length}:\n  ${report}`).toBe(0);
}
