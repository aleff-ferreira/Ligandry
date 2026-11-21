// The Flexibility rules on the settings pattern (UX_SPEC 4.4, 4.7, 5.4; owner W7 and M4): each rule prints its default from the Plan, says Changed, resets
// (button, Alt+Backspace, Compare), compares through the same what-if as every other setting, is one named step of Undo and Redo, and is a row of the settings
// tray with what it was and what it is. The rigid-body acknowledgement is none of this: it is never reset from the tray and never recorded for Undo.
// Set LIGANDRY_SHOTS to a folder to leave screenshots of the step in both themes at three widths (for looking at the design; not a visual baseline).
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expectNoSeriousAxeViolations, withAppearance } from '../../helpers';
import { openStep, patches } from './flex-helpers';

const SHOTS = process.env.LIGANDRY_SHOTS ? resolve(process.env.LIGANDRY_SHOTS) : null;
const rules = (page: Page) => page.locator('[data-rules-panel] button[aria-expanded]');
const rule = (page: Page, option: string) => page.locator(`[data-rule-row="${option}"]`);

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

async function openTray(page: Page) {
  await page.getByRole('button', { name: /settings? changed/ }).click();
  const tray = page.getByRole('dialog', { name: 'Settings that differ from the recommended defaults' });
  await expect(tray).toBeVisible();
  return tray;
}

test.describe('NEW.FLEX rules on the settings pattern', () => {
  test('a rule prints its default, answers at once, says Changed when the Plan says so, and goes back with Reset and with Alt+Backspace', async ({ page }) => {
    const mock = await openStep(page);
    await rules(page).click();
    const amides = rule(page, 'amides');
    await expect(amides.locator('[data-setting-default]')).toContainText('Frozen');
    await expect(amides.locator('[data-changed-chip]')).toHaveCount(0);
    await expect(amides.getByRole('button', { name: 'Reset' })).toHaveCount(0);

    await amides.getByRole('radio', { name: 'Rotate' }).click();
    // The control answers before the Plan is back; the marker waits for the Plan, which is the authority.
    await expect(amides.getByRole('radio', { name: 'Rotate' })).toBeChecked();
    await expect(amides.locator('[data-changed-chip]')).toBeVisible();
    await expect(amides.locator('[data-setting-default]')).toContainText('Frozen');
    await shoot(page, 'flex-rule-changed');

    await amides.getByRole('radio', { name: 'Rotate' }).focus();
    await page.keyboard.press('Alt+Backspace');
    await expect(amides.getByRole('radio', { name: 'Frozen' })).toBeChecked();
    await expect(amides.locator('[data-changed-chip]')).toHaveCount(0);
    await expect.poll(() => patches(mock).length).toBeGreaterThan(1);
    // The reset is a merge patch that removes the key: the server takes the default again.
    expect(patches(mock).at(-1)).toEqual({ flexibility: { amides: null } });
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: all at their defaults');
  });

  test('Compare sets the default beside the value through the same what-if, with what it would do to this set, and Use the default resets', async ({ page }) => {
    const mock = await openStep(page);
    await rules(page).click();
    const amides = rule(page, 'amides');
    await amides.getByRole('radio', { name: 'Rotate' }).click();
    await expect(amides.locator('[data-changed-chip]')).toBeVisible();
    await amides.getByRole('button', { name: 'Compare' }).click();
    const body = page.locator('[data-compare-body]');
    await expect(body).toBeVisible();
    await expect(body.locator('[data-compare-default]')).toContainText('Frozen');
    await expect(body.locator('[data-compare-yours]')).toContainText('Rotate');
    // What the default would do to this set is the server's rule preview, not a number of the page's.
    await expect(body.locator('[data-rule-preview]')).toBeVisible();
    // The same what-if as every other setting: a Plan of this draft with the rule removed, nothing stored.
    await expect.poll(() => mock.calls.filter((c) => c.method === 'POST' && c.path === '/api/plan' && JSON.stringify(c.body).includes('"draft"')).length).toBeGreaterThan(0);
    await shoot(page, 'flex-compare');
    await body.getByRole('button', { name: 'Use the default' }).click();
    await expect(amides.locator('[data-changed-chip]')).toHaveCount(0);
    expect(patches(mock).at(-1)).toEqual({ flexibility: { amides: null } });
  });

  test('every edit of a rule is a named step of Undo and Redo, in the tray and from the keyboard, and the tray lists what it was and what it is', async ({ page }) => {
    const mock = await openStep(page);
    await rules(page).click();
    const amides = rule(page, 'amides');
    await amides.getByRole('radio', { name: 'Rotate' }).click();
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: 1 changed');

    let tray = await openTray(page);
    const entry = tray.locator('[data-change="flexibility:amides"]');
    await expect(entry).toContainText('Amide bonds');
    await expect(entry).toContainText('Frozen');
    await expect(entry).toContainText('Rotate');
    await expect(tray.locator('[data-history-label]')).toContainText('Amide bonds: Frozen to Rotate');
    await shoot(page, 'flex-tray');
    // Undo from the tray puts the default back; Redo makes the choice again.
    await tray.getByRole('button', { name: 'Undo' }).click();
    await expect(amides.getByRole('radio', { name: 'Frozen' })).toBeChecked();
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: all at their defaults');
    // Undo is the whole inverse of the edit: the rule goes, and the `custom` mode that choosing it made goes with it.
    expect(patches(mock).at(-1)).toEqual({ flexibility: { amides: null, mode: null } });
    await tray.getByRole('button', { name: 'Redo' }).click();
    await expect(amides.getByRole('radio', { name: 'Rotate' })).toBeChecked();
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: 1 changed');
    await page.keyboard.press('Escape');

    // The keyboard does the same, outside a field.
    await page.getByRole('heading', { level: 1 }).click();
    await page.keyboard.press('Control+z');
    await expect(amides.getByRole('radio', { name: 'Frozen' })).toBeChecked();
    await page.keyboard.press('Control+Shift+z');
    await expect(amides.getByRole('radio', { name: 'Rotate' })).toBeChecked();

    // A Reset from the tray is a step of its own, and it can be undone too.
    tray = await openTray(page);
    await tray.locator('[data-change="flexibility:amides"]').getByRole('button', { name: 'Reset Amide bonds' }).click();
    await expect(amides.getByRole('radio', { name: 'Frozen' })).toBeChecked();
    await expect(tray.locator('[data-history-label]')).toContainText('Amide bonds: Rotate to Frozen');
    await tray.getByRole('button', { name: 'Undo' }).click();
    await expect(amides.getByRole('radio', { name: 'Rotate' })).toBeChecked();
  });

  test('resetting every rule from the page is one named step that Undo takes back, and the line Undo is the history\'s own', async ({ page }) => {
    const mock = await openStep(page);
    await rules(page).click();
    await rule(page, 'amides').getByRole('radio', { name: 'Rotate' }).click();
    await rule(page, 'esters').getByRole('radio', { name: 'Frozen' }).click();
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: 2 changed');
    await page.getByRole('button', { name: 'Set every rule back to its default' }).click();
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: all at their defaults');
    const line = page.locator('[data-undo]');
    await expect(line).toContainText('The rules are back at their defaults.');
    await line.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: 2 changed');
    await expect(rule(page, 'amides').getByRole('radio', { name: 'Rotate' })).toBeChecked();
    expect(JSON.stringify(mock.draft())).toContain('"esters":"frozen"');
  });

  test('a rigid-body choice is never a step of Undo, never reset from the tray, and a rule edit before it can still be undone without touching it', async ({ page }) => {
    const mock = await openStep(page, { features: { fixed_shape_mode: true } });
    await rules(page).click();
    await rule(page, 'amides').getByRole('radio', { name: 'Rotate' }).click();
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: 1 changed');
    // The acknowledgement is its own dialog, and it is the only way to a rigid body.
    const cards = page.locator('[data-mode-cards]');
    await cards.getByRole('radio', { name: /Rigid body \(your choice\)/ }).click();
    const dialog = page.getByRole('dialog', { name: /as rigid bodies\?/ });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('checkbox').click();
    await dialog.getByRole('button', { name: /^Dock \d+ molecules as rigid bodies$/ }).click();
    await expect(page.locator('[data-flex-headline] [data-stamp="rigid_body"]')).toBeVisible();
    const tray = await openTray(page);
    // The newest step of Undo is still the rule, not the rigid choice; and no entry of the tray offers to reset the mode.
    await expect(tray.locator('[data-history-label]')).toContainText('Amide bonds: Frozen to Rotate');
    await expect(tray.locator('[data-change="flexibility:mode"]').getByRole('button', { name: /^Reset/ })).toHaveCount(0);
    await tray.getByRole('button', { name: 'Undo' }).click();
    await expect(rule(page, 'amides').getByRole('radio', { name: 'Frozen' })).toBeChecked();
    // Undoing the rule left the acknowledged choice exactly as it was.
    await expect(page.locator('[data-flex-headline] [data-stamp="rigid_body"]')).toBeVisible();
    const draft = mock.draft() as { flexibility: { mode?: string; ack?: unknown } };
    expect(draft.flexibility.mode).toBe(['r', 'igid'].join(''));
    expect(draft.flexibility.ack).toBeTruthy();
  });

  test('the glossary help beside a rule opens its one plain sentence on focus', async ({ page }) => {
    await openStep(page);
    await rules(page).click();
    await rule(page, 'amides').getByRole('button', { name: /^Explain/ }).focus();
    await expect(page.getByText(/amide/i).last()).toBeVisible();
  });
});

test.describe('NEW.FLEX rules: accessibility', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean with a changed rule, Compare open and the tray open, in ${theme}`, async ({ page }) => {
      await withAppearance(page, { theme });
      await openStep(page);
      await rules(page).click();
      const amides = rule(page, 'amides');
      await amides.getByRole('radio', { name: 'Rotate' }).click();
      await expect(amides.locator('[data-changed-chip]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      await amides.getByRole('button', { name: 'Compare' }).click();
      await expect(page.locator('[data-compare-body]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      await page.keyboard.press('Escape');
      await openTray(page);
      await expectNoSeriousAxeViolations(page);
    });
  }

  test('axe is clean on the rules with a changed value @forced-colors', async ({ page }) => {
    await openStep(page);
    await rules(page).click();
    await rule(page, 'esters').getByRole('radio', { name: 'Frozen' }).click();
    await expect(rule(page, 'esters').locator('[data-changed-chip]')).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  });
});

test.describe('screenshots for looking at the design', () => {
  test.skip(!SHOTS, 'set LIGANDRY_SHOTS to take them');
  for (const theme of ['dark', 'light'] as const) {
    for (const [width, height, size] of [[1440, 900, 'desktop'], [820, 1180, 'tablet'], [390, 844, 'phone']] as const) {
      test(`${theme}, ${size}`, async ({ page }) => {
        await withAppearance(page, { theme });
        await page.setViewportSize({ width, height });
        await openStep(page);
        await rules(page).click();
        await rule(page, 'amides').getByRole('radio', { name: 'Rotate' }).click();
        await expect(rule(page, 'amides').locator('[data-changed-chip]')).toBeVisible();
        await rule(page, 'amides').scrollIntoViewIfNeeded();
        await shoot(page, `flex-${theme}-${size}-rules`);
        await openTray(page);
        await shoot(page, `flex-${theme}-${size}-tray`);
      });
    }
  }
});
