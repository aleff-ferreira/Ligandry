// NEW.FLEX flows on the mock tier (UX_SPEC 5.4 to 5.8; stream W7): the rules, the freeze assistant, the drawer, the Decisions,
// the sampled audit, the GNINA file, the keyboard, and the accessibility runs of 13.6 (both themes, forced colours).
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, withAppearance } from '../../helpers';
import { ledgerRow, openDrawer, openStep, patches, STEP } from './flex-helpers';

test.describe('NEW.FLEX flows', () => {
  test('a rule shows what it would do to this set, edits the draft, and the plan counts the changed rules', async ({ page }) => {
    const mock = await openStep(page);
    await page.locator('[data-rules-panel] button[aria-expanded]').click();
    const row = page.locator('[data-rule-row="amides"]');
    await expect(row).toContainText('Amide bonds are planar in reality.');
    await expect(row.locator('[data-rule-preview]')).toContainText('Releasing: +1 free bonds across 1 molecules.');
    await expect(row.locator('[data-rule-preview]')).toContainText('No molecule moves over a limit.');
    await row.getByRole('radio', { name: 'Rotate' }).click();
    await expect.poll(() => patches(mock).length).toBeGreaterThan(0);
    expect(patches(mock)[0]).toMatchObject({ flexibility: { amides: 'flexible', mode: 'custom' } });
    // The plan recomputed: the header counts the rule, the molecule has one more free bond and the flag of 5.7 appears.
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: 1 changed');
    await expect(row.locator('[data-changed-chip]')).toBeVisible();
    await expect(row.locator('[data-setting-default]')).toContainText('Frozen');
    await expect(ledgerRow(page, 'benznidazole').locator('[data-col="free"]')).toContainText('6');
    await expect(ledgerRow(page, 'benznidazole').locator('[data-flag="AMIDES_FLEXIBLE"]')).toBeVisible();
    await expect(page.getByRole('radio', { name: /Keep some bonds fixed/ })).toBeChecked();
    // Reset puts the rule back, and the mode card goes back with the one that says nothing is changed.
    await row.getByRole('button', { name: 'Reset' }).click();
    await expect(page.locator('[data-rules-panel]')).toContainText('Rules: all at their defaults');
    await expect(ledgerRow(page, 'benznidazole').locator('[data-col="free"]')).toContainText('5');
  });

  test('the freeze-to-fit assistant proposes with a live counter and applies only on a click (5.7)', async ({ page }) => {
    const mock = await openStep(page);
    const card = page.locator('[data-decision-card="dec-over-limit"]');
    await card.getByRole('radio', { name: /Freeze bonds so it fits/ }).check();
    await card.getByRole('button', { name: /Apply: Freeze bonds so it fits/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Freeze bonds so peptide-15mer fits AutoDock-GPU' });
    await expect(sheet).toBeVisible();
    const counter = sheet.locator('[data-assistant-counter]');
    await expect(counter).toContainText('62');
    await expect(counter).toContainText('does not fit yet');
    // Nothing is applied by proposing: the draft is untouched until the click.
    await sheet.getByRole('button', { name: /^Preview OH and NH hydrogens/ }).click();
    await expect(counter).toContainText('fits', { timeout: 5000 });
    await expect(counter).toContainText('55');
    expect(patches(mock).filter((p) => 'flexibility' in p)).toHaveLength(0);
    await sheet.getByRole('button', { name: 'Apply to this molecule' }).click();
    await expect(sheet).toHaveCount(0);
    await expect.poll(() => patches(mock).length).toBeGreaterThan(0);
    expect(patches(mock).at(-1)).toMatchObject({ flexibility: { mode: 'custom', ligands: { 'peptide-15mer': { freeze: [{ kind: 'named', rule: 'polar_h' }] } } } });
    // The molecule fits now: its Decision is gone, its count is 55 and the badge says what you did.
    await expect(page.locator('[data-decision-card="dec-over-limit"]')).toHaveCount(0);
    await expect(ledgerRow(page, 'peptide-15mer').locator('[data-col="free"]')).toContainText('55');
  });

  test('the drawer is addressed by ?ligand=, so a link opens it, Escape closes it and a reload keeps it', async ({ page }) => {
    await openStep(page, {}, `${STEP}?ligand=benznidazole&state=draft_decisions`, {});
    const drawer = page.locator('[data-audit-drawer="benznidazole"]');
    await expect(drawer.locator('[data-audit-header]')).toBeVisible();
    await expect(drawer.locator('[data-audit-free]')).toHaveText('5 free bonds');
    await expect(page).toHaveURL(/ligand=benznidazole/);
    await page.reload();
    await expect(page.locator('[data-audit-drawer="benznidazole"] [data-audit-header]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-audit-drawer="benznidazole"]')).toHaveCount(0);
    await expect(page).not.toHaveURL(/ligand=/);
    // A molecule that is not in this screen is a 404, never another molecule's audit (6.4).
    await page.goto(`${STEP}?ligand=nobody&state=draft_decisions`);
    await expect(page.getByText('That molecule is not in this screen.')).toBeVisible();
  });

  test('a long audit is waited for: the server answers 202 with a job, the drawer says so and then shows the audit', async ({ page }) => {
    await openStep(page, { audit202: true });
    await ledgerRow(page, 'muscone').getByRole('button', { name: 'Open the audit of muscone' }).click();
    await expect(page.locator('[data-audit-drawer="muscone"] [data-audit-header]')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-audit-drawer="muscone"] [data-audit-free]')).toHaveText('14 free bonds');
  });

  test('the drawer freezes one bond: Keep fixed edits the molecule, whose badge then says how many you froze', async ({ page }) => {
    const mock = await openStep(page);
    const drawer = await openDrawer(page, 'benznidazole');
    const row = drawer.locator('[data-bond-row="7-8"]');
    await expect(row).toContainText('Free');
    await row.getByRole('button', { name: /^Keep fixed/ }).click();
    await expect.poll(() => patches(mock).length).toBeGreaterThan(0);
    const sent = patches(mock).at(-1) as { flexibility: { ligands: { benznidazole: { freeze: { kind: string; a: number; b: number; ligand: string; input_sha: string }[] } } } };
    expect(sent.flexibility.ligands.benznidazole.freeze[0]).toMatchObject({ kind: 'pair', a: 7, b: 8, ligand: 'benznidazole', input_sha: 'a1b2c3d4' });
    await expect(drawer.locator('[data-audit-free]')).toHaveText('4 free bonds');
    await expect(drawer.locator('[data-bond-row="7-8"]')).toContainText('Fixed by you');
    await expect(drawer.locator('[data-bond-row="7-8"]').getByRole('button', { name: /^Let it move/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ledgerRow(page, 'benznidazole').locator('[data-flex-badge="custom"]')).toContainText('1 frozen by you');
    // Letting it move again removes the rule.
    const again = await openDrawer(page, 'benznidazole');
    await again.locator('[data-bond-row="7-8"]').getByRole('button', { name: /^Let it move/ }).click();
    await expect(again.locator('[data-audit-free]')).toHaveText('5 free bonds');
  });

  test('a Decision is answered with the card, recorded in the draft, and the ledger follows', async ({ page }) => {
    const mock = await openStep(page);
    const card = page.locator('[data-decision-card="dec-engine-cannot-honour"]');
    await card.getByRole('radio', { name: /Run GNINA with these rings fixed/ }).check();
    await card.getByRole('button', { name: /^Apply: / }).click();
    await expect.poll(() => patches(mock).length).toBeGreaterThan(0);
    expect(patches(mock).at(-1)).toMatchObject({ decisions: { 'dec-engine-cannot-honour': { option: 'run_with_change', reason: null } } });
    await expect(page.locator('[data-decision-card="dec-engine-cannot-honour"][data-answered]')).toBeVisible();
    await expect(ledgerRow(page, 'muscone').locator('[data-engine-status="gnina:changed"]')).toContainText('ring fixed in GNINA');
    await expect(page.getByRole('heading', { name: 'Needs you (3)' })).toBeVisible();
  });

  test('"Dock as is" needs the acknowledgement, answers with the server\'s own option and records the acknowledgement once', async ({ page }) => {
    const mock = await openStep(page, { set: 'supplied', features: { fixed_shape_mode: true } });
    const card = page.locator('[data-decision-card="dec-supplied"]');
    await card.getByRole('radio', { name: /Dock as is/ }).check();
    await expect(card.getByText('Needs your acknowledgement').first()).toBeVisible();
    await card.getByRole('button', { name: /^Acknowledge: / }).click();
    const dialog = page.getByRole('dialog', { name: 'Dock 1 molecule as a rigid body?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('checkbox').click();
    await dialog.getByRole('button', { name: 'Dock 1 molecule as a rigid body' }).click();
    await expect.poll(() => patches(mock).length).toBeGreaterThan(0);
    const sent = patches(mock).at(-1) as { decisions: Record<string, { option: string }>; acks: { molecules: number }[]; flexibility?: unknown };
    expect(sent.decisions['dec-supplied']?.option).toBe('as_supplied');
    expect(sent.acks).toHaveLength(1);
    expect(sent.acks[0]?.molecules).toBe(1);
    // The page wrote no mode of its own: the choice is the option the server named.
    expect(JSON.stringify(sent.flexibility ?? {})).not.toContain(['r', 'igid'].join(''));
  });

  test('a sample was checked: the page says how much, and offers the remainder policy with no option preselected (4.6)', async ({ page }) => {
    const mock = await openStep(page, { sampled: true });
    const section = page.locator('[data-sampled-audit]');
    await expect(section.locator('[data-sampled-text]')).toHaveText('We checked a stratified sample of 1 of 6 molecules (seed 7). The rest are checked as they are prepared.');
    const radios = section.getByRole('radio');
    await expect(radios).toHaveCount(2);                                                    // the two answers a screen carries out; none waits for a Decision (F257)
    for (let i = 0; i < 2; i += 1) await expect(radios.nth(i)).not.toBeChecked();
    await expect(section.getByText('Start stays blocked until you choose.')).toBeVisible();
    await expect(ledgerRow(page, 'muscone').locator('[data-col="free"]')).toContainText('waiting for the audit');
    await section.getByRole('radio', { name: /skip them and list them/ }).check();
    await expect.poll(() => patches(mock).length).toBeGreaterThan(0);
    expect(patches(mock).at(-1)).toMatchObject({ over_limit_remainder: 'skip_and_list' });
  });

  test('the GNINA file switch reads the plan and edits the draft (FX-16)', async ({ page }) => {
    const mock = await openStep(page);
    const box = page.locator('[data-gnina-switch]');
    await expect(box).toContainText('GNINA reads the SDF and decides its own rotatable bonds, so its count here is an estimate.');
    await expect(page.locator('[data-engine-cell="gnina"] [data-reads-file="sdf"]')).toBeVisible();
    const toggle = box.getByRole('switch');
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect.poll(() => patches(mock).length).toBeGreaterThan(0);
    expect(patches(mock).at(-1)).toMatchObject({ flexibility: { gnina_input: 'pdbqt' } });
    await expect(toggle).toBeChecked();
    await expect(page.locator('[data-engine-cell="gnina"] [data-reads-file="pdbqt"]')).toBeVisible();
  });

  test('the distribution filters the ledger, and the table twin does the same by keyboard', async ({ page }) => {
    await openStep(page);
    await page.locator('[data-dist-table] summary').click();
    await page.locator('[data-bin-row="0-4"]').getByRole('button', { name: /Show/ }).click();
    await expect(page.locator('[data-dist-filtered]')).toContainText('Showing the molecules with 0 to 4 free bonds.');
    // Two molecules have fewer than five free bonds: adamantane and the rigid-converter file, which came with none.
    await expect(page.locator('[data-ledger-row]')).toHaveCount(2);
    await expect(ledgerRow(page, 'adamantane')).toBeVisible();
    await expect(ledgerRow(page, 'supplied-rigid')).toBeVisible();
    await page.locator('[data-dist-filtered]').getByRole('button', { name: 'Show every molecule' }).click();
    await expect(page.locator('[data-ledger-row]')).toHaveCount(6);
  });

  test('the ledger follows the grid pattern: one tab stop, arrows move, Enter opens the drawer, Space selects', async ({ page }) => {
    await openStep(page);
    const rows = page.locator('[data-ledger-row]');
    await expect(rows).toHaveCount(6);
    // One tab stop in the whole grid: the active row. The buttons and figures inside rows are not in the tab order.
    expect(await page.locator('[data-ledger-row][tabindex="0"]').count()).toBe(1);
    expect(await page.locator('[data-ledger-row] button[tabindex="0"], [data-ledger-row] a[tabindex="0"]').count()).toBe(0);
    await rows.first().focus();
    await page.keyboard.press('ArrowDown');
    await expect(rows.nth(1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('Space');
    await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Export audit of 1 selected molecule' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-audit-drawer]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-audit-drawer]')).toHaveCount(0);
  });

  test('keyboard only: choose a mode card, change a rule, read a molecule and keep a bond fixed, with no pointer (13.6)', async ({ page }) => {
    const mock = await openStep(page);
    // The mode cards are one radio group: an arrow key chooses the next card, and choosing Keep some bonds fixed opens the rules.
    await page.getByRole('radio', { name: /Let every free bond move/ }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('radio', { name: /Keep some bonds fixed/ })).toBeChecked();
    await expect(page.locator('[data-rules-body]')).toBeVisible();
    await expect.poll(() => patches(mock).length).toBeGreaterThan(0);
    expect(patches(mock)[0]).toMatchObject({ flexibility: { mode: 'custom' } });
    // A rule is a segmented radio group of its own: Space chooses the segment that has the focus.
    const rotate = page.locator('[data-rule-row="amides"]').getByRole('radio', { name: 'Rotate' });
    await rotate.focus();
    await page.keyboard.press('Space');
    await expect.poll(() => patches(mock).some((p) => JSON.stringify(p).includes('"amides":"flexible"'))).toBe(true);
    // The ledger row opens the drawer with Enter, the bond's own button keeps it fixed, Escape closes, and focus comes back.
    const row = ledgerRow(page, 'benznidazole');
    await row.focus();
    await page.keyboard.press('Enter');
    const drawer = page.locator('[data-audit-drawer="benznidazole"]');
    await expect(drawer.locator('[data-audit-header]')).toBeVisible();
    await drawer.locator('[data-bond-row="7-8"]').getByRole('button', { name: /^Keep fixed/ }).focus();
    await page.keyboard.press('Enter');
    await expect(drawer.locator('[data-bond-row="7-8"]')).toContainText('Fixed by you');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(page.locator('[data-ledger-row="benznidazole"] [data-flex-badge="custom"]')).toContainText('frozen by you');
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-ledger-row]')?.getAttribute('data-ledger-row') ?? null)).toBe('benznidazole');
  });

  test('a blocking flag in the drawer takes the person to its Decision, and the focus stays there rather than going back to the ledger', async ({ page }) => {
    await openStep(page);
    const drawer = await openDrawer(page, 'peptide-15mer');
    await drawer.getByRole('button', { name: 'Decide under Needs you' }).first().click();
    await expect(page.locator('[data-audit-drawer]')).toHaveCount(0);
    await expect(page).not.toHaveURL(/ligand=/);
    // Give the ledger the time it would need to take the focus back, then look at where the focus is.
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => document.activeElement?.closest('[data-needs-you-section]') !== null)).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.closest('[data-ledger-row]') ?? null)).toBeNull();
  });

  test('Tab is never trapped: it walks the whole drawer and comes round, and no number takes the focus into a popover (WCAG 2.1.2)', async ({ page }) => {
    await openStep(page);
    await openDrawer(page, 'benznidazole');
    const visited: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press('Tab');
      visited.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el) return 'none';
          if (el.closest('[data-radix-popper-content-wrapper]')) return 'popover';
          return `${el.tagName.toLowerCase()}:${el.getAttribute('aria-label') ?? (el.textContent ?? '').trim().slice(0, 30)}:${el.closest('[role="dialog"]') ? 'dialog' : 'outside'}`;
        }),
      );
    }
    expect(visited).not.toContain('popover');
    expect(visited.every((v) => v.endsWith(':dialog'))).toBe(true);
    // The modal drawer holds the focus, and the loop has more than one stop: it comes back to where it started.
    expect(new Set(visited).size).toBeGreaterThan(8);
    expect(visited.some((v) => v.startsWith('button:Close the panel'))).toBe(true);
    expect(visited.indexOf(visited[0] as string, 1)).toBeGreaterThan(0);
  });

  test('Tab walks the whole page down to the step buttons without being taken into a popover, with the table and the rules open (WCAG 2.1.2)', async ({ page }) => {
    await openStep(page);
    await page.locator('[data-dist-table] summary').click();
    await page.locator('[data-rules-panel] button[aria-expanded]').click();
    let reached = false;
    let inPopover = false;
    let stops = 0;
    for (let i = 0; i < 220 && !reached; i += 1) {
      await page.keyboard.press('Tab');
      const where = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return { popover: Boolean(el?.closest('[data-radix-popper-content-wrapper]')), end: el?.tagName === 'BUTTON' && (el?.textContent ?? '').trim() === 'Back' };
      });
      stops += 1;
      inPopover ||= where.popover;
      reached = where.end;
    }
    expect(inPopover).toBe(false);
    expect(reached, `Tab went ${stops} times and never reached the Back button of the step`).toBe(true);
  });

  test('U14 the protein is stated as held still and nothing on the page offers to move it', async ({ page }) => {
    await openStep(page, { features: { fixed_shape_mode: true } });
    await expect(page.locator('[data-headline-facts]')).toContainText('Protein: The protein is held rigid.');
    const names = await page.locator('[data-flexibility-page]').evaluate((root) => {
      const out: string[] = [];
      for (const el of root.querySelectorAll('button, a[href], input, select, textarea, [role="radio"], [role="switch"], [role="checkbox"], [role="tab"], [role="combobox"]')) {
        const labelled = el.getAttribute('aria-label') ?? (el.id ? (document.querySelector(`label[for="${el.id}"]`)?.textContent ?? '') : '') ?? '';
        out.push(`${labelled} ${el.textContent ?? ''} ${el.closest('label')?.textContent ?? ''}`.replace(/\s+/g, ' ').trim());
      }
      return out;
    });
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((n) => /receptor|side[- ]?chain|induced|flexible protein|flexible residue/i.test(n))).toEqual([]);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean on NEW.FLEX in ${theme}, with the rules open and the drawer open`, async ({ page }) => {
      await withAppearance(page, { theme });
      await openStep(page);
      await page.locator('[data-rules-panel] button[aria-expanded]').click();
      await expect(page.locator('[data-rule-preview]').first()).toContainText('Releasing');
      await expectNoSeriousAxeViolations(page);
      await openDrawer(page, 'benznidazole');
      await expectNoSeriousAxeViolations(page);
      await page.getByRole('tab', { name: 'Counts' }).click();
      await expectNoSeriousAxeViolations(page);
      await page.getByRole('tab', { name: 'Engines' }).click();
      await expectNoSeriousAxeViolations(page);
    });
  }

  test('axe is clean on the acknowledgement and the freeze assistant @light', async ({ page }) => {
    await openStep(page, { features: { fixed_shape_mode: true } });
    await page.getByRole('radio', { name: /Rigid body \(your choice\)/ }).click();
    await expect(page.getByRole('dialog', { name: /rigid bod/ })).toBeVisible();
    await expectNoSeriousAxeViolations(page);
    await page.keyboard.press('Escape');
    const card = page.locator('[data-decision-card="dec-over-limit"]');
    await card.getByRole('radio', { name: /Freeze bonds so it fits/ }).check();
    await card.getByRole('button', { name: /Apply: Freeze bonds so it fits/ }).click();
    await expect(page.locator('[data-freeze-assistant]')).toBeVisible();
    await page.getByRole('button', { name: /^Preview OH and NH hydrogens/ }).click();
    await expect(page.locator('[data-assistant-counter]')).toContainText('fits');
    await expectNoSeriousAxeViolations(page);
  });

  test('under forced colours the bond encoding falls back to line style and glyphs, and axe is clean @forced-colors', async ({ page }) => {
    await openStep(page);
    const drawer = await openDrawer(page, 'benznidazole');
    const svg = drawer.locator('[data-molecule-drawing="audit"] svg').first();
    await expect(svg).toBeVisible();
    // Free and frozen differ by weight and by glyph, which forced colours leave alone.
    const free = drawer.locator('[data-bond][data-state="free"] [data-role="stroke"]').first();
    const frozen = drawer.locator('[data-bond][data-state="frozen"] [data-role="stroke"]').first();
    const width = async (l: typeof free) => Number(await l.evaluate((el) => getComputedStyle(el).strokeWidth.replace('px', '')));
    expect(await width(free)).toBeGreaterThan(await width(frozen));
    await expect(drawer.locator('[data-bond][data-state="free"] [data-glyph="free"]').first()).toBeVisible();
    await expect(drawer.locator('[data-bond][data-state="frozen"] [data-glyph="frozen"]').first()).toBeVisible();
    // One entry per encoding the drawing wears: the four roles, and the plain bond when the molecule has bonds that carry no role (5.6).
    const wearsPlain = (await drawer.locator('[data-bond][data-state="plain"]').count()) > 0;
    await expect(drawer.locator('[data-drawing-legend] [data-legend]')).toHaveCount(wearsPlain ? 5 : 4);
    await expectNoSeriousAxeViolations(page);
  });

  test('reduced motion: the page and the drawer animate nothing that moves @motion', async ({ page }) => {
    await openStep(page);
    await openDrawer(page, 'muscone');
    const moving = await page.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll('[data-flexibility-page] *, [data-audit-drawer] *')) {
        const s = getComputedStyle(el);
        const durations = s.animationDuration.split(',').map((d) => parseFloat(d));
        if (s.animationName !== 'none' && durations.some((d) => d > 0.001)) out.push(`${el.tagName}.${s.animationName}`);
      }
      return out;
    });
    expect(moving).toEqual([]);
  });
});
