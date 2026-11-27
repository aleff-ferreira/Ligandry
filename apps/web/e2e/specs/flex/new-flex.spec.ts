// NEW.FLEX on the mock tier (UX_SPEC 5.5, 5.12; stream W7). Each test title names the acceptance criterion or honesty test it
// proves. The server is a stateful stand-in (flex-mock.ts) whose molecules and audits are the fake API's golden ones:
// benznidazole 5, muscone 14 with TORSDOF 0, the 15-mer 62 over the limit, a rigid-converter PDBQT.
import { expect, test } from '@playwright/test';
import { open } from '../../helpers';
import { ledgerRow, openDrawer, openStep, patches, visibleText } from './flex-helpers';

test.describe('NEW.FLEX', () => {
  test('AC-NEW.FLEX-01 the default mode is flexible and the third card is disabled with a reason while fixed_shape_mode is false', async ({ page }) => {
    await openStep(page);
    const cards = page.locator('[data-mode-cards]');
    await expect(cards.getByRole('radio', { name: /Let every free bond move/ })).toBeChecked();
    await expect(cards.getByText('Recommended', { exact: true })).toBeVisible();
    const rigid = cards.getByRole('radio', { name: /Rigid body \(your choice\)/ });
    await expect(rigid).toBeDisabled();
    // The reason is text beside the card, linked to the control (2.8), never a tooltip.
    const reason = page.locator('[data-plan-field="flexibility:rigid"] [data-why-not]');
    await expect(reason).toHaveText('Not available yet in this version');
    const id = await rigid.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    await expect(page.locator(`[id="${id}"]`)).toHaveText('Not available yet in this version');
    await expect(cards.getByText('Not recommended for screening')).toBeVisible();
    await expect(page.locator('[data-rigid-on]')).toHaveCount(0);
  });

  test('AC-NEW.FLEX-02 the headline sentence appears on this page and on Review with identical text', async ({ page }) => {
    const mock = await openStep(page);
    const plan = (await mock.plan()) as { flexibility: { headline_plain: string } };
    const here = await visibleText(page.locator('[data-headline-text]'));
    expect(here).toBe(plan.flexibility.headline_plain.replace(/\s+/g, ' ').trim());
    await open(page, '/screens/new/review', { state: 'draft_decisions' });
    const there = page.locator('[data-what-stays-fixed] [data-sentence]');
    await expect(there).toBeVisible();
    expect(await visibleText(there)).toBe(here);
  });

  test('AC-NEW.FLEX-03 and HT03 a PDBQT made with a rigid converter yields RIGID_BODY, one Decision, a disabled Start with "1 decision to make first", and a server 409', async ({ page }) => {
    const mock = await openStep(page, { set: 'supplied' });
    // The ledger row says the file came prepared; its audit raises the block.
    const drawer = await openDrawer(page, 'supplied-rigid');
    await expect(drawer.locator('[data-flag="RIGID_BODY"][data-severity="block"]')).toBeVisible();
    await expect(drawer.locator('[data-flag="SUPPLIED_FILE_UNAUDITED"]')).toBeVisible();
    await page.keyboard.press('Escape');
    // One Decision, pinned above the ledger, and no way to dock it rigid without the acknowledgement.
    await expect(page.locator('[data-needs-you-section] [data-decision-card]')).toHaveCount(1);
    await expect(page.locator('[data-decision-card="dec-supplied"]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Needs you (1)' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Continue to Review and start/ })).toBeDisabled();
    await expect(page.getByText('1 decision to make first').first()).toBeVisible();
    // Review: Start is blocked and says why in words.
    await open(page, '/screens/new/review', { state: 'draft_decisions' });
    const launch = page.locator('[data-launch="blocked"]');
    await expect(launch).toHaveAttribute('aria-disabled', 'true');
    // Review's own label counts the decisions the server holds for the `draft_decisions` scenario that this navigation opens (five, by
    // design: it is the scenario of the decision tests), so it reads `Start blocked: N decisions to make`; the step's Continue above
    // counted the one decision of this test's stateful stand-in. What matters here is that Start is blocked and says why in words.
    await expect(launch).toContainText(/Start blocked: \d+ decisions? to make/);
    // The server refuses the same plan: 409 DECISIONS_OPEN (U8, HT08).
    const status = await page.evaluate(async () => (await fetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plan_id: 'x' }) })).status);
    expect(status).toBe(409);
    expect(mock.calls.some((c) => c.method === 'POST' && c.path === '/api/runs')).toBe(true);
  });

  test('AC-NEW.FLEX-04 the distribution rules sit at the engines\' limits from the description', async ({ page }) => {
    const mock = await openStep(page, { limitOverride: 41 });
    expect(mock.facts.max_torsions).toBe(41);
    const chart = page.locator('[data-chart]');
    await expect(chart).toBeVisible();
    // A rule per selected engine that has a limit, drawn at the limit's place on the axis the chart itself prints.
    const rule = chart.locator('[data-rule="autodock-gpu"] line');
    await expect(rule).toHaveCount(1);
    const x = Number(await rule.getAttribute('x1'));
    const ticks = await chart.locator('text.num').evaluateAll((els) => els.map((e) => ({ v: Number((e.textContent ?? '').replace(/,/g, '')), x: Number(e.getAttribute('x')) })));
    const axis = ticks.filter((t) => t.x > 40 && !Number.isNaN(t.v)).sort((a, b) => a.v - b.v);
    const lo = axis[0]!;
    const hi = axis[axis.length - 1]!;
    const expected = lo.x + ((mock.facts.max_torsions - lo.v) / (hi.v - lo.v)) * (hi.x - lo.x);
    expect(Math.abs(x - expected)).toBeLessThan(1);
    // The same limit printed with its source and date, and the caution rule from the quality band.
    const line = page.locator('[data-limit-line="autodock-gpu"]');
    await expect(line).toContainText(String(mock.facts.max_torsions));
    await expect(line).toContainText('probed on this computer');
    await expect(page.locator('[data-limits-note]')).toContainText('checked');
    await expect(chart.locator('[data-rule="caution"][data-dashed]')).toHaveCount(1);
    // GNINA has no known limit: it is said, never guessed.
    await expect(page.locator('[data-limit-line="gnina"]')).toContainText('No limit is known for GNINA');
    // The table twin carries the same numbers.
    await page.locator('[data-dist-table] summary').click();
    await expect(page.locator('[data-dist-table] table')).toBeVisible();
  });

  test('AC-NEW.FLEX-05 and FX-12 a molecule whose preparation fails is shown as failed with the worker\'s reason, and no rigid file exists for it', async ({ page }) => {
    await openStep(page);
    const row = ledgerRow(page, 'bad-smiles');
    await expect(row).toHaveAttribute('data-prep-failed', 'true');
    await expect(row.locator('[data-prep-error]')).toContainText('Could not be prepared: RDKit could not embed this molecule');
    await expect(row.locator('[data-figure-state="failed"]')).toContainText('RDKit could not embed this molecule');
    await expect(row.locator('[data-flex-badge="rigid"]')).toHaveCount(0);
    const drawer = await openDrawer(page, 'bad-smiles');
    await expect(drawer.locator('[data-prep-failed]')).toContainText('RDKit could not embed this molecule');
    await expect(drawer.locator('[data-flag="PREP_FAILED"][data-severity="fail"]')).toBeVisible();
    await drawer.getByRole('tab', { name: 'File' }).click();
    await expect(drawer.getByText('No prepared file is kept for this molecule.')).toBeVisible();
    await page.keyboard.press('Escape');
    // The Decision offers Re-prepare and Leave out, never a rigid fallback.
    const card = page.locator('[data-decision-card="dec-prep-failed"]');
    await card.getByRole('button', { name: 'Open' }).click().catch(() => undefined);
    const options = await page.locator('[data-decision-card="dec-prep-failed"] input[type="radio"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(options).toEqual(['reprepare', 'leave_out']);
  });

  test('AC-NEW.FLEX-06 and HT07 after "I understand" on a heads-up the flag remains in the drawer, the ledger row, the export, and after a reload', async ({ page }) => {
    await openStep(page);
    const row = ledgerRow(page, 'peptide-15mer');
    await expect(row.locator('[data-flag="HIGH_TORSIONS"]')).toBeVisible();
    const drawer = await openDrawer(page, 'peptide-15mer');
    const card = drawer.locator('[data-flag="HIGH_TORSIONS"]');
    await card.getByRole('button', { name: /^I understand/ }).click();
    await expect(card).toHaveAttribute('data-understood', 'true');
    await expect(card.getByText('Understood. The flag stays in the ledger, the badge and the export.')).toBeVisible();
    await expect(card).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(row.locator('[data-flag="HIGH_TORSIONS"]')).toBeVisible();
    // The export carries it.
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export audit' }).click();
    const file = await (await download).createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of file) chunks.push(chunk as Buffer);
    const doc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { kind: string; ligands: { name: string; flags: string[] }[]; not_sampled: string };
    expect(doc.kind).toBe('ligandry.flex.audit');
    expect(doc.ligands.find((l) => l.name === 'peptide-15mer')?.flags).toContain('HIGH_TORSIONS');
    expect(doc.not_sampled).toContain('What these engines do not explore.');
    // A reload keeps the flag (server state) and remembers that it was read.
    await page.reload();
    await expect(ledgerRow(page, 'peptide-15mer').locator('[data-flag="HIGH_TORSIONS"]')).toBeVisible();
    const again = await openDrawer(page, 'peptide-15mer');
    await expect(again.locator('[data-flag="HIGH_TORSIONS"]')).toHaveAttribute('data-understood', 'true');
  });

  test('HT05 muscone shows 14 free bonds, not the 0 of its TORSDOF line, with TORSDOF_MISMATCH and the +4.18 term', async ({ page }) => {
    await openStep(page);
    await expect(ledgerRow(page, 'muscone').locator('[data-col="free"] [data-figure-state]')).toContainText('14');
    const drawer = await openDrawer(page, 'muscone');
    await expect(drawer.locator('[data-audit-free]')).toHaveText('14 free bonds');
    await expect(drawer.locator('[data-audit-penalty]')).toContainText('+4.18');
    await expect(drawer.locator('[data-flag="TORSDOF_MISMATCH"][data-severity="info"]')).toBeVisible();
    await drawer.getByRole('tab', { name: 'Counts' }).click();
    await expect(drawer.getByText("Meeko's own TORSDOF line says 0; the engine uses the 14 BRANCH lines, so 14 is what is docked and charged for.")).toBeVisible();
    await expect(drawer.locator('[data-count-row="branch"]')).toContainText('14');
    await expect(drawer.locator('[data-count-row="torsdof"]')).toContainText('0');
    // GNINA keeps the ring fixed: said by the engine's own words on the Engines tab.
    await drawer.getByRole('tab', { name: 'Engines' }).click();
    await expect(drawer.locator('[data-engine-row="gnina"]')).toContainText('honoured with change');
  });

  test('HT06 and U10 a rigid-body choice needs the acknowledgement, then the stamp is on the page, in the Review and in the export', async ({ page }) => {
    const mock = await openStep(page, { features: { fixed_shape_mode: true } });
    const cards = page.locator('[data-mode-cards]');
    const rigid = cards.getByRole('radio', { name: /Rigid body \(your choice\)/ });
    await expect(rigid).toBeEnabled();
    // Opening the dialog sets nothing.
    await rigid.click();
    const dialog = page.getByRole('dialog', { name: 'Dock 6 molecules as rigid bodies?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Keep bonds free (recommended)' })).toBeFocused();
    const confirm = dialog.getByRole('button', { name: 'Dock 6 molecules as rigid bodies' });
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByText('Tick the box above to confirm you understand.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(cards.getByRole('radio', { name: /Let every free bond move/ })).toBeChecked();
    expect(patches(mock).some((p) => JSON.stringify(p).includes(['r', 'igid'].join('')))).toBe(false);
    // Confirming records the acknowledgement and makes the choice.
    await rigid.click();
    await dialog.getByLabel('Reason (saved with the screen, optional)').fill('fragments I placed myself');
    await dialog.getByRole('checkbox').click();
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-flex-headline] [data-stamp="rigid_body"]')).toBeVisible();
    await expect(cards.getByRole('radio', { name: /Rigid body \(your choice\)/ })).toBeChecked();
    await expect(page.locator('[data-rigid-on]')).toContainText('You chose to dock 6 molecules as rigid bodies');
    const draft = mock.draft() as { acks: { ack: string; molecules: number; reason: string | null; text_version: string }[]; flexibility: { ack: { molecules: number } } };
    expect(draft.acks).toHaveLength(1);
    expect(draft.acks[0]).toMatchObject({ ack: 'user', molecules: 6, reason: 'fragments I placed myself', text_version: '1' });
    expect(draft.flexibility.ack.molecules).toBe(6);
    // Every row carries the tag.
    await expect(ledgerRow(page, 'benznidazole').locator('[data-flex-badge="rigid"]')).toContainText('Rigid body (your choice)');
    // The export carries the stamp.
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export audit' }).click();
    const chunks: Buffer[] = [];
    for await (const chunk of await (await download).createReadStream()) chunks.push(chunk as Buffer);
    expect((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { stamp: string }).stamp).toBe('rigid_body');
    // Review shows it too.
    await open(page, '/screens/new/review', { state: 'draft_decisions' });
    await expect(page.locator('[data-what-stays-fixed] [data-stamp="rigid_body"]')).toBeVisible();
    // And one click goes back.
    await open(page, '/screens/new/flexibility', { state: 'draft_decisions' });
    await page.locator('[data-switch-back]').click();
    await expect(page.locator('[data-flex-headline] [data-stamp="rigid_body"]')).toHaveCount(0);
    await expect(cards.getByRole('radio', { name: /Let every free bond move/ })).toBeChecked();
  });

  test('HT18 and U2 an error handler or a retry never changes a count', async ({ page }) => {
    await openStep(page, { failLedger: 1 });
    // The ledger failed once: it says so, offers Try again, and shows no count at all instead of a zero.
    const section = page.locator('[data-ledger]');
    await expect(section.getByRole('alert')).toContainText('The molecules could not be read.');
    await expect(section.locator('[data-figure-state]')).toHaveCount(0);
    const headline = await visibleText(page.locator('[data-headline-text]'));
    await section.getByRole('button', { name: 'Try again' }).click();
    await expect(ledgerRow(page, 'benznidazole').locator('[data-figure-state="value"]').first()).toBeVisible();
    // The counts after the retry are the server's: 5 free bonds for benznidazole, 14 for muscone, 62 for the 15-mer.
    for (const [name, n] of [['benznidazole', '5'], ['muscone', '14'], ['peptide-15mer', '62']] as const) {
      await expect(ledgerRow(page, name).locator('[data-col="free"] [data-figure-state]')).toContainText(n);
    }
    expect(await visibleText(page.locator('[data-headline-text]'))).toBe(headline);
  });

  test('HT18 and U2 a Plan that cannot be computed keeps the last counts on screen and says so', async ({ page }) => {
    const mock = await openStep(page);
    const before = await visibleText(page.locator('[data-headline-text]'));
    await page.locator('[data-rules-panel] button[aria-expanded]').click();
    await mock.plan(); // the model is alive
    // The next recomputation fails: the page keeps the Plan it has.
    mock.options.failPlan = 1;
    await page.getByRole('radio', { name: 'Frozen' }).first().waitFor();
    const row = page.locator('[data-rule-row="polar_h_rotors"]');
    await row.getByRole('radio', { name: 'Frozen' }).click();
    await expect(page.locator('[data-plan-updating], [data-sentence-bar]').first()).toBeVisible();
    await expect.poll(async () => (await visibleText(page.locator('[data-headline-text]'))).includes('free to bend')).toBe(true);
    expect(await visibleText(page.locator('[data-headline-text]'))).toContain(before.slice(0, 40));
    await expect(ledgerRow(page, 'benznidazole').locator('[data-col="free"] [data-figure-state]')).toContainText('5');
  });

  test('O6 ChemistryPanel surfaces drawn_neutral > 0 and X-LIG-PROTONATION notice on NEW.FLEX', async ({ page }) => {
    await openStep(page, { drawnNeutral: 2 });
    const chargeRow = page.locator('[data-chemistry] [data-chem-row="charge"]');
    await expect(chargeRow).toBeVisible();
    await expect(chargeRow).toContainText('2 molecules have an acid or amine drawn neutral. They will be docked neutral.');
  });
});
