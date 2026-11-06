// Shared by the NEW.FLEX specs (stream W7): open the step against the stateful mock, and read what a person reads.
import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { signIn, type Scenario } from '../../helpers';
import { installFlexMock, type FlexMock, type MockOptions } from './flex-mock';

export const STEP = '/screens/new/flexibility';

/** Installs the mock, signs in and waits until the headline of the step has been drawn from a Plan. */
export async function openStep(page: Page, options: MockOptions = {}, route: string = STEP, scenario: Scenario = { state: 'draft_decisions' }): Promise<FlexMock> {
  const mock = await installFlexMock(page, options);
  await signIn(page, route, scenario);
  if (route.startsWith(STEP)) await expect(page.locator('[data-headline-text]')).toBeVisible();
  return mock;
}

/** The text a person reads in an element: the words that are visible, not the ones only a screen reader gets. */
export async function visibleText(locator: Locator): Promise<string> {
  return locator.evaluate((el) => {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.sr-only').forEach((n) => n.remove());
    return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
  });
}

export const ledgerRow = (page: Page, name: string): Locator => page.locator(`[data-ledger-row="${name}"]`);

/** Opens the drawer of a molecule from the ledger and waits for its audit to be drawn. */
export async function openDrawer(page: Page, name: string): Promise<Locator> {
  await ledgerRow(page, name).getByRole('button', { name: `Open the audit of ${name}` }).click();
  const drawer = page.locator(`[data-audit-drawer="${name}"]`);
  await expect(drawer.locator('[data-audit-header]')).toBeVisible();
  return drawer;
}

/** The PATCH bodies the page sent to the draft, in order. */
export const patches = (mock: FlexMock): Record<string, unknown>[] => mock.calls.filter((c) => c.method === 'PATCH').map((c) => c.body as Record<string, unknown>);
