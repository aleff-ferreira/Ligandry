// NEW.REVIEW (UX_SPEC 4.6) in a real browser, against the contract double. Test titles name the acceptance criteria and the
// honesty tests (HT08, HT09, HT10, HT12) they prove.
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../../helpers';
import * as f from '../../../src/shared/plan/fixtures';
import { unexplainedDisabled } from './disabled';
import { installDouble, type Double } from './double';

const SCENARIO = { state: 'ready' } as const;
const BAR = 'region[name="What Ligandry will do, as one sentence"]';

async function open(page: Page, options: Parameters<typeof installDouble>[1] = {}): Promise<Double> {
  const double = await installDouble(page, options);
  await signIn(page, '/screens/new/review', SCENARIO);
  await expect(page.getByRole('heading', { name: 'Here is exactly what Ligandry will do', level: 1 })).toBeVisible();
  return double;
}
const start = (page: Page) => page.locator('[data-launch]').first();
const bar = (page: Page) => page.getByRole('region', { name: 'What Ligandry will do, as one sentence' });
const post = (double: Double, path: string) => double.find('POST', path);

test.describe('NEW.REVIEW', () => {
  test('lays the page out in the order of the specification, with the Sentence first and the launch bar last', async ({ page }) => {
    await open(page);
    const sections = await page.locator('[data-review-section]').evaluateAll((els) => els.map((e) => e.getAttribute('data-review-section')));
    expect(sections).toEqual(['sentence', 'readiness', 'needs', 'heads-up', 'will-happen', 'stays-fixed', 'cost', 'reproducibility', 'trust']);
    await expect(page.locator('[data-review-section="sentence"]')).toContainText('Plan');
    await expect(page.locator('[data-review-section="sentence"]')).toContainText('sealed when you press Start');
    await expect(page.locator('[data-review-section="readiness"] [data-readiness-item]')).toHaveCount(8);
    await expect(start(page)).toHaveText('Start screening 1,198 molecules · 2 engines · about 3 h 20 min to 3 h 53 min');
  });

  test('AC-NEW.REVIEW-01 (HT08): with an open Decision Start is disabled, pressing it leads to the Decision, and the server answers 409 DECISIONS_OPEN', async ({ page }) => {
    const double = await open(page, { overLimit: true });
    const button = start(page);
    await expect(button).toHaveAttribute('data-launch', 'blocked');
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await expect(button).toHaveText('Start blocked: 1 decision to make');
    await expect(page.locator('[data-block-reasons]')).toContainText('1 decision to make');
    // AC-NEW-04: the button announced as unavailable is described by the reasons beside it, which are text on the page.
    await expect(button).toHaveAccessibleDescription(/1 decision to make/);

    // Pressing it moves focus to the first open Decision (L5) and starts nothing.
    await button.click({ force: true });
    await expect(page.locator('[data-decision-card="dec-over-limit"] input[type="radio"]').first()).toBeFocused();
    expect(post(double, '/api/runs')).toHaveLength(0);

    // A direct request is refused by the server with the Decision, whatever the page does.
    const planId = double.lastPlan()?.plan_id ?? '';
    const refusal = await page.evaluate(async (id) => {
      const r = await fetch('/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan_id: id }) });
      return { status: r.status, body: (await r.json()) as { error: { code: string }; current: { decisions: { id: string }[] } } };
    }, planId);
    expect(refusal.status).toBe(409);
    expect(refusal.body.error.code).toBe('DECISIONS_OPEN');
    expect(refusal.body.current.decisions.map((d) => d.id)).toEqual(['dec-over-limit']);
    expect(double.runs).toHaveLength(0);
  });

  test('answers a Decision in place, then Start names the skip count (AC-NEW.REVIEW-03) and starts the plan it showed', async ({ page }) => {
    const double = await open(page, { overLimit: true });
    const card = page.locator('[data-decision-card="dec-over-limit"]');
    const apply = card.getByRole('button', { name: 'Apply my choice' });
    await expect(apply).toBeDisabled();
    await expect(card).toContainText('Choose one of the options first.');
    for (const radio of await card.getByRole('radio').all()) await expect(radio).not.toBeChecked();
    await card.getByRole('radio', { name: /Skip 3 molecules for AutoDock-GPU/ }).check();
    await card.getByRole('button', { name: 'Apply: Skip 3 molecules for AutoDock-GPU' }).click();

    await expect(start(page)).toHaveText('Start screening 1,198 molecules (3 will be skipped for AutoDock-GPU)', { timeout: 8000 });
    await expect(start(page)).toHaveAttribute('data-launch', 'ready_skips');
    // The answer stays visible as a chip, with its time, and the Sentence says what was chosen.
    await expect(page.locator('[data-decision-card="dec-over-limit"][data-answered]')).toContainText('Skip 3 molecules for AutoDock-GPU');
    await expect(bar(page)).toContainText('Over-limit molecules: skipped for AutoDock-GPU (your choice).');

    const shown = double.lastPlan()?.plan_id;
    await start(page).click();
    await expect(page).toHaveURL(/\/screens\/run000000001/);
    expect(double.runs).toEqual([{ id: 'run000000001', plan_id: shown }]);
    expect(post(double, '/api/runs')[0]?.body).toEqual({ plan_id: shown });
  });

  test('AC-NEW.REVIEW-02 (HT09): when the protein file changes after the Plan, Start returns 409 PLAN_STALE and the page shows the diff, then starts the new plan once it is read', async ({ page }) => {
    const double = await open(page);
    await expect(start(page)).toHaveAttribute('data-launch', 'ready');
    const old = double.lastPlan()?.plan_id;
    double.invalidateInputs();
    await start(page).click();

    const banner = page.getByText('The plan changed. Review the changes.').first();
    await expect(banner).toBeVisible();
    await expect(page.locator('[data-plan-diff]')).toContainText('The protein file tr.pdb changed after this plan was made.');
    await expect(page.getByText('Changed since you looked: the protein file')).toBeVisible();
    await expect(start(page)).toHaveAttribute('data-launch', 'stale');
    await expect(start(page)).toBeDisabled();
    await expect(page.getByText('Read what changed below, then confirm it.')).toBeVisible();
    await expect(start(page)).toHaveAccessibleDescription('Read what changed below, then confirm it.');
    expect(double.runs).toHaveLength(0);

    await page.getByRole('button', { name: 'I have read the changes' }).click();
    await expect(start(page)).toHaveAttribute('data-launch', 'ready');
    await start(page).click();
    await expect(page).toHaveURL(/\/screens\/run000000001/);
    expect(double.runs).toHaveLength(1);
    expect(double.runs[0]?.plan_id).not.toBe(old);
  });

  test('AC-NEW.REVIEW-02 by keyboard alone: the refusal moves focus to the confirmation, Enter confirms, and Ctrl+Enter starts the plan that was read', async ({ page }) => {
    const double = await open(page);
    await expect(start(page)).toHaveAttribute('data-launch', 'ready');
    double.invalidateInputs();
    await page.keyboard.press('Control+Enter');
    const confirm = page.getByRole('button', { name: 'I have read the changes' });
    await expect(confirm).toBeFocused();
    expect(double.runs).toHaveLength(0);
    await page.keyboard.press('Enter');
    await expect(start(page)).toHaveAttribute('data-launch', 'ready');
    await expect(start(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/screens\/run000000001/);
    expect(double.runs).toHaveLength(1);
  });

  test('AC-NEW.REVIEW-01 (inline): a Decision the page did not know about is shown with the 409 DECISIONS_OPEN, with focus on it, and nothing started', async ({ page }) => {
    const double = await open(page);
    await expect(start(page)).toHaveAttribute('data-launch', 'ready');
    // Another session opened a Decision after this plan was made: the server refuses, the plan the page holds still says ready.
    double.refuseNextStart([f.msaDecision()]);
    await start(page).click();

    const banner = page.getByRole('alert').filter({ hasText: '1 decision to make first' });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Ligandry did not start. Answer each one below, then press Start again.');
    const card = page.locator('[data-decision-card="dec-msa"]');
    await expect(card).toContainText('Boltz-2 needs an evolutionary alignment of your protein');
    await expect(card.getByRole('radio')).toHaveCount(3);
    for (const radio of await card.getByRole('radio').all()) await expect(radio).not.toBeChecked();
    await expect(card.getByRole('radio').first()).toBeFocused();
    await expect(page).toHaveURL(/\/screens\/new\/review/);
    expect(double.runs).toHaveLength(0);
    expect(post(double, '/api/runs')).toHaveLength(1);
  });

  test('AC-NEW.REVIEW-04 (HT10): the Sentence on Review is the plan sentence, word for word, and the same one the bar shows', async ({ page }) => {
    const double = await open(page);
    // The page shows its heading before the plan is drawn; the Sentence is the plan's, so wait for it.
    const full = page.locator('[data-review-section="sentence"] [data-sentence]');
    await expect(full).toBeVisible({ timeout: 8000 });
    const plan = double.lastPlan();
    expect(plan).not.toBeNull();
    const text = async (locator: typeof full) => (await locator.evaluate((el) => Array.from(el.childNodes).map((n) => (n.nodeType === 3 ? n.textContent : (n as HTMLElement).firstElementChild?.textContent ?? n.textContent)).join('')));
    expect((await text(full)).replace(/\s+/g, ' ')).toBe((plan?.sentence_plain ?? '').replace(/\s+/g, ' '));
    expect((await text(bar(page).locator('[data-sentence]'))).replace(/\s+/g, ' ')).toBe((plan?.sentence_plain ?? '').replace(/\s+/g, ' '));
    await expect(page.locator('[data-sentence-plain]')).toHaveText(plan?.sentence_plain ?? '');
  });

  test('AC-NEW.REVIEW-05 (HT12): an exported script contains every edited value', async ({ page }) => {
    const double = await installDouble(page);
    await signIn(page, '/screens/new/engines', SCENARIO);
    const ad = page.locator('[data-engine-card="autodock-gpu"]');
    await ad.getByText('Fine-tuning').click();
    await ad.getByRole('textbox', { name: 'Search repetitions (runs)' }).fill('80');
    await ad.getByText('More settings').click();
    await ad.getByRole('combobox', { name: 'Local-search method' }).selectOption('sw');
    await page.locator('[data-section="repeatability"]').getByRole('textbox', { name: 'Random seed' }).fill('123');
    await expect(page.locator('[data-draft-status="saved"]')).toBeVisible({ timeout: 8000 });
    await page.getByRole('link', { name: /Review and start/ }).first().click();
    await expect(start(page)).toHaveAttribute('data-launch', 'ready', { timeout: 8000 });

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export as script', exact: true }).click()]);
    expect(download.suggestedFilename()).toMatch(/^ligandry-.*\.sh$/);
    const script = await readFile((await download.path()) as string, 'utf8');
    expect(script).toContain('--nrun 80');
    expect(script).toContain('--lsmet sw');
    expect(script).toContain('--seed 123');
    expect(post(double, '/api/export/script').pop()?.body).toEqual({ plan_id: double.lastPlan()?.plan_id, format: 'bash' });
  });

  test('AC-NEW.REVIEW-06: with a sampled audit Start waits for the remainder radio, which has no preselection, and the answer appears in the Sentence', async ({ page }) => {
    const double = await open(page, { sampled: true });
    const remainder = page.locator('[data-remainder]');
    await expect(remainder).toContainText('We checked a stratified sample of 500 of 16,212 molecules (seed 7). The rest are checked as they are prepared.');
    await expect(start(page)).toHaveText('Start blocked: 1 question about the molecules not checked yet');
    const radios = remainder.getByRole('radio');
    await expect(radios).toHaveCount(2);                                                    // the two answers a screen carries out; none waits for a Decision (F257)
    for (const radio of await radios.all()) await expect(radio).not.toBeChecked();
    await start(page).click({ force: true });
    await expect(radios.first()).not.toBeChecked();
    expect(post(double, '/api/runs')).toHaveLength(0);

    await remainder.getByRole('radio', { name: 'skip them and list them' }).check();
    await expect(start(page)).toHaveAttribute('data-launch', 'ready', { timeout: 8000 });
    await expect(bar(page)).toContainText('Molecules over the limit found later: skipped and listed (your choice).');
    expect((double.drafts.values().next().value as { over_limit_remainder: string }).over_limit_remainder).toBe('skip_and_list');
  });

  test('AC-NEW.REVIEW-07: heads-ups are grouped by cause, at most five show with a count of the rest, and a blocker is never hidden', async ({ page }) => {
    await open(page, { headsUps: 7, draft: { engines: [{ id: 'autodock-gpu', use: true, preset: 'balanced', params: { lsmet: 'sd' }, workers: null, batch_size: null, timeout_s: null, device: null, seeds: [], replicates: 1 }, { id: 'gnina', use: true, preset: 'balanced', params: {}, workers: null, batch_size: null, timeout_s: null, device: null, seeds: [], replicates: 1 }] } });
    await expect(page.locator('[data-heads-ups] [data-notice]')).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Show 2 more causes' })).toBeVisible();
    // The blocker is above them, in Needs you, whatever the number of heads-ups.
    const problem = page.locator('[data-problems] [data-notice="ADG-LS-HEUR"]');
    await expect(problem).toBeVisible();
    await expect(problem).toContainText('Refinement-only local search is blocked while the automatic budget is on.');
    expect(await problem.evaluate((el, other) => Boolean(el.compareDocumentPosition(document.querySelector(other) as Element) & Node.DOCUMENT_POSITION_FOLLOWING), '[data-heads-ups]')).toBe(true);
    await page.getByRole('button', { name: 'Show 2 more causes' }).click();
    await expect(page.locator('[data-heads-ups] [data-notice]')).toHaveCount(7);
    // Acknowledging hides one for this session and says it stays in every export.
    await page.locator('[data-heads-ups] [data-notice]').first().getByRole('button', { name: 'I understand' }).click();
    await expect(page.locator('[data-heads-ups] [data-notice]')).toHaveCount(6);
    await expect(page.getByText(/1 heads-up is hidden for this session/)).toBeVisible();
  });

  test('says Checking the plan while the plan is being computed, and cannot be started until it is', async ({ page }) => {
    const double = await open(page, { overLimit: true });
    double.delayPlans(1500);
    const card = page.locator('[data-decision-card="dec-over-limit"]');
    await card.getByRole('radio', { name: /Skip 3 molecules everywhere/ }).check();
    await card.getByRole('button', { name: 'Apply: Skip 3 molecules everywhere' }).click();
    await expect(start(page)).toHaveAttribute('data-launch', 'computing', { timeout: 8000 });
    await expect(start(page)).toHaveText('Checking the plan...');
    await expect(start(page)).toBeDisabled();
    // AC-NEW-04: while the plan is computed Start, Export as script and Try 5 molecules first all wait, and each says why in text.
    await expect(start(page)).toHaveAccessibleDescription('The plan is being checked again after your last change.');
    await expect(page.getByRole('button', { name: 'Try 5 molecules first' })).toBeDisabled();
    expect(await unexplainedDisabled(page)).toEqual([]);
    await expect(start(page)).toHaveAttribute('data-launch', 'ready_skips', { timeout: 10000 });
    await expect(start(page)).toHaveText('Start screening 1,198 molecules (skipped: 3 for AutoDock-GPU, 3 for GNINA)');
  });

  test('Ctrl+Enter starts the screen when it is ready, and does nothing while it is blocked', async ({ page }) => {
    const blocked = await open(page, { overLimit: true });
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(300);
    expect(blocked.runs).toHaveLength(0);
  });

  test('Ctrl+Enter starts a ready screen', async ({ page }) => {
    const double = await open(page);
    await expect(start(page)).toHaveAttribute('data-launch', 'ready');
    await page.keyboard.press('Control+Enter');
    await expect(page).toHaveURL(/\/screens\/run000000001/);
    expect(double.runs).toHaveLength(1);
  });

  test('Try 5 molecules first makes a normal screen of a random subset from the same plan, with its seed recorded', async ({ page }) => {
    const double = await open(page);
    await page.getByRole('button', { name: 'Try 5 molecules first' }).click();
    await expect(page).toHaveURL(/\/screens\/run000000001/);
    const created = post(double, '/api/drafts')[0]?.body as { name: string; molecules: { selection: { kind: string; n: number; seed: number } } };
    expect(created.name).toBe('Untitled screen (pilot of 5)');
    expect(created.molecules.selection).toMatchObject({ kind: 'random', n: 5 });
    expect(Number.isInteger(created.molecules.selection.seed)).toBe(true);
    expect(double.drafts.size).toBe(2);
    // The screen of the plan on view was not started.
    expect(double.runs).toHaveLength(1);
  });

  test('shows the exact commands, every effective parameter with where it came from, and the Methods paragraph', async ({ page }) => {
    await open(page);
    await page.getByText('Show exact commands').click();
    await expect(page.getByLabel('Command for AutoDock-GPU', { exact: true })).toContainText('autodock_gpu_128wi --ffile maps/tr.maps.fld');
    await page.getByText('Show every effective parameter').click();
    await expect(page.locator('[data-effective-params="autodock-gpu"] [data-param="nrun"]')).toContainText('preset');
    await expect(page.locator('[data-effective-params="autodock-gpu"] [data-param="seed"]')).toContainText('set by Ligandry, read-only');
    await page.getByText('Methods paragraph', { exact: true }).click();
    await expect(page.locator('[data-methods]')).toContainText('Molecules were prepared with Meeko 0.8.0');
    await expect(page.getByRole('button', { name: 'Copy the Methods paragraph' })).toBeVisible();
  });

  test('trust checks are optional, off by default, and saved in the draft when chosen', async ({ page }) => {
    const double = await open(page);
    const checks = page.locator('[data-trust-checks]');
    for (const box of await checks.getByRole('checkbox').all()) await expect(box).not.toBeChecked();
    await checks.getByRole('checkbox', { name: /Re-dock the reference molecule first/ }).check();
    await checks.getByRole('checkbox', { name: /Dock the .* control.* first/ }).check();
    await checks.getByRole('checkbox', { name: 'Random pilot of 50 (seed 7)' }).check();
    await expect.poll(() => (double.drafts.values().next().value as { trust_checks: unknown }).trust_checks, { timeout: 8000 }).toEqual({ redock: true, controls_first: true, pilot: { n: 50, seed: 7 } });
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean on the review in ${theme}, with decisions, heads-ups and the folds open`, async ({ page }) => {
      await withAppearance(page, { theme });
      await open(page, { overLimit: true, headsUps: 3 });
      await page.getByText('Show exact commands').click();
      await page.getByText('Show every effective parameter').click();
      await page.getByText('Methods paragraph', { exact: true }).click();
      await expect(page.locator('[data-methods]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      // AC-NEW-04: Start is blocked by the open Decision and says why; Apply my choice waits for an option and says why.
      await expect(page.locator('[data-launch="blocked"]')).toBeVisible();
      expect(await unexplainedDisabled(page)).toEqual([]);
    });
  }

  // The exact commands are long single lines: in a narrow window they overflow their box in any font, so the box is a
  // scrollable region and must be reachable by keyboard (WCAG 2.1.1, axe: scrollable-region-focusable). A wide window
  // hides this when the command happens to fit, which is how it first slipped through on one machine and failed on another.
  test('axe stays clean when the exact commands overflow their box (a narrow window)', async ({ page }) => {
    await page.setViewportSize({ width: 480, height: 900 });
    await open(page);
    await page.getByText('Show exact commands').click();
    const command = page.locator('pre[aria-label^="Command for"]').first();
    await expect(command).toBeVisible();
    expect(await command.evaluate((el) => el.scrollWidth > el.clientWidth), 'the command must overflow, or this test proves nothing').toBe(true);
    await expectNoSeriousAxeViolations(page);
    await command.focus();
    await expect(command).toBeFocused();
  });
});

void BAR;
