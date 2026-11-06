// One state of UX_SPEC 3.7 as a test (UX_SPEC 13.4, the installer matrix): the host fixture and the fault arrange the
// documents, the page is opened the way a person opens it, and the spec asserts the exact title and body copy, the
// buttons that are present (and the ones that must not be), and the plan effect of pressing them: what the page asks
// the server for next. The copy below is the specification's own text, not read back from the catalogue, so a wrong
// catalogue entry fails here as loudly as a wrong page.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signIn, type HostFixture } from '../../helpers';
import { MockApi } from './mock';
import { NARROW, sidewaysTrouble } from './reflow';

export interface Ctx {
  page: Page;
  mock: MockApi;
  /** The state card (`section[data-state-id]`), or the element named by `cardSelector`. */
  card: Locator;
}

export interface CardExpectation {
  title: string;
  body?: string;
  /** Other final-copy lines inside the card. */
  lines?: string[];
  buttons?: string[];
  /** Buttons that must not be there. */
  without?: string[];
}

export interface StateSpec {
  id: string;
  slug: string;
  host: HostFixture;
  /** The acceptance ids this state proves; they lead the test titles (UX_SPEC 13.1). */
  acs: string[];
  route: string;
  /** The simulated host the fake API answers for the parts of the page this file does not mock. */
  fault?: string;
  arrange: (mock: MockApi) => void;
  card?: CardExpectation;
  cardSelector?: string;
  /** Checks that go with the copy: the rows, the verdict, what must not have been called. */
  check?: (ctx: Ctx) => Promise<void>;
  effects?: { name: string; arrange?: (mock: MockApi) => void; run: (ctx: Ctx) => Promise<void> }[];
}

async function open(page: Page, spec: StateSpec, arrange: (mock: MockApi) => void): Promise<Ctx> {
  const mock = new MockApi(spec.host);
  arrange(mock);
  await mock.attach(page);
  await signIn(page, spec.route, { host: spec.host, state: 'fresh' });
  const card = page.locator(spec.cardSelector ?? `section[data-state-id="${spec.id}"]`).first();
  return { page, mock, card };
}

const COMPONENT_IDS = ['autodock-gpu', 'cuda-dnn', 'cuda-core', 'rdkit-meeko', 'autogrid4', 'sample-data'];

/** A person reads "AutoDock-GPU", never `autodock-gpu`: an id belongs in a command, a path or a log, which are set in monospace. */
export async function expectNoIds(page: Page): Promise<void> {
  const leaks = await page.evaluate((ids) => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || el.closest('code, pre, textarea, kbd, samp, script, style, .mono, [data-last-line], [data-folder]')) continue;
      // The title of a part may carry its short name in brackets, as the specification writes it: "GPU libraries (cuda-dnn)".
      const text = (node.textContent ?? '').replace(/\(([a-z0-9-]+)\)/g, '');
      for (const id of ids) if (text.includes(id)) found.push(`${id} in "${text.trim().slice(0, 90)}"`);
    }
    return found;
  }, COMPONENT_IDS);
  expect(leaks, 'a part is named by its id on screen').toEqual([]);
}

export async function expectCard(card: Locator, want: CardExpectation): Promise<void> {
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading', { name: want.title, exact: true })).toBeVisible();
  if (want.body !== undefined) await expect(card.getByText(want.body, { exact: true })).toBeVisible();
  for (const line of want.lines ?? []) await expect(card.getByText(line).first()).toBeVisible();
  for (const name of want.buttons ?? []) await expect(card.getByRole('button', { name, exact: true }), `button ${name}`).toBeVisible();
  for (const name of want.without ?? []) await expect(card.getByRole('button', { name, exact: true }), `no button ${name}`).toHaveCount(0);
}

export function defineState(spec: StateSpec): void {
  const lead = `${spec.acs.join(' ')} ${spec.id}`;
  test.describe(`${spec.id} ${spec.slug} (${spec.host})`, () => {
    test(`${lead}: shows its final copy and its buttons`, async ({ page }) => {
      const ctx = await open(page, spec, spec.arrange);
      if (spec.card) await expectCard(ctx.card, spec.card);
      await spec.check?.(ctx);
      await expectNoIds(page);
    });
    // The same copy and the same buttons on a phone: nothing is dropped, nothing scrolls sideways (UX_SPEC 9.2).
    test(`${lead}: says the same at 360 px, with nothing scrolling sideways`, async ({ page }) => {
      await page.setViewportSize(NARROW);
      const ctx = await open(page, spec, spec.arrange);
      if (spec.card) await expectCard(ctx.card, spec.card);
      await spec.check?.(ctx);
      expect(await sidewaysTrouble(page)).toEqual([]);
    });
    for (const effect of spec.effects ?? []) {
      test(`${lead}: ${effect.name}`, async ({ page }) => {
        const ctx = await open(page, spec, (mock) => {
          spec.arrange(mock);
          effect.arrange?.(mock);
        });
        await effect.run(ctx);
      });
    }
  });
}
