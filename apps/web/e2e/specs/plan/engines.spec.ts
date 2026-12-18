// NEW.ENGINES (UX_SPEC 4.4) in a real browser, against the contract double. Test titles name the acceptance criteria they prove.
import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../../helpers';
import { unexplainedDisabled } from './disabled';
import { installDouble, type Double } from './double';

const SCENARIO = { state: 'ready' } as const;
const AD = '[data-engine-card="autodock-gpu"]';

async function open(page: Page, options: Parameters<typeof installDouble>[1] = {}): Promise<Double> {
  const double = await installDouble(page, options);
  await signIn(page, '/screens/new/engines', SCENARIO);
  await expect(page.locator(AD)).toBeVisible();
  return double;
}

const lastPatch = (double: Double) => double.find('PATCH', '/api/drafts/').pop();
const patchedEngines = (double: Double) => (lastPatch(double)?.body as { engines?: { id: string; use?: boolean; preset?: string; params?: Record<string, unknown>; seeds?: number[]; device?: string | null; replicates?: number }[] } | undefined)?.engines ?? [];

test.describe('NEW.ENGINES', () => {
  test('an engine without a diagnostic is available by explicit choice, with the evidence label intact', async ({ page }) => {
    const double = await open(page, {
      engines: {
        'vina-gpu': { installed: true, state: 'check_again', usable: true, has_selftest: false, health: { ok: true, missing_libs: [], message: '', version: '2.1' } },
      },
    });
    const card = page.locator('[data-engine-card="vina-gpu"]');
    const box = card.getByRole('checkbox', { name: 'Use this engine' });
    await expect(card).toContainText('No self-test');
    await expect(box).not.toBeChecked();
    await box.check();
    await expect.poll(() => patchedEngines(double).find((entry) => entry.id === 'vina-gpu')?.use).toBe(true);
    await expect(card.locator('[data-not-verified]')).toContainText('no benchmark');
    await expect(card.locator('[data-engine-unavailable]')).toHaveCount(0);
  });

  test('the narrow plan bar preserves every link and leaves room for the active form', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    const bar = page.locator('[data-sentence-bar]');
    const reading = bar.locator('[data-sentence]');
    const last = reading.locator('a').last();
    await expect(last).toBeAttached();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, height] of [[390, 844], [320, 568], [740, 360]] as const) {
      await page.setViewportSize({ width, height });
      await expect(bar).toBeInViewport();
      const controls = bar.locator('[data-sentence-actions] button[data-variant]');
      await expect(controls).toHaveCount(4);
      const boxes = await controls.evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().toJSON()));
      expect(boxes.every((rect) => rect.width >= 44 && rect.height >= 44 && rect.left >= 0 && rect.right <= width)).toBe(true);
      expect(Math.max(...boxes.map((rect) => rect.top)) - Math.min(...boxes.map((rect) => rect.top))).toBeLessThan(4);
      await reading.locator('a').first().focus();
      await last.focus();
      await expect(last).toBeInViewport();
      expect(await reading.evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).overflowY === 'auto')).toBe(true);
    }
  });

  test('draws one card per engine in the fixed order, each with its accent mark and its state', async ({ page }) => {
    await open(page);
    const cards = page.locator('[data-engine-card]');
    await expect(cards).toHaveCount(5);
    expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-engine-card')))).toEqual(['autodock-gpu', 'gnina', 'vina-gpu', 'boltz2', 'dynamicbind']);
    await expect(page.locator(AD)).toContainText('Ready');
    await expect(page.locator(AD)).toContainText('Tries many positions and shapes of each molecule in your pocket and scores them');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('How should we dock?');
  });

  test('AC-NEW-01, AC-NEW.ENGINES-02: the limits on a card are the ones the description carries, not any the page knows', async ({ page }) => {
    await open(page, {
      engines: { 'autodock-gpu': { limits: { max_torsions: 41, max_atoms: 199, max_atom_types: 14, max_grid_points: 255, max_edge_A: null, source: 'probe', engine_version: '1.6.0', checked_at: '2026-10-13T11:04:00.000Z', evidence: 'measured_here' } } },
    });
    const limits = page.locator(`${AD} [data-engine-limits]`);
    await expect(limits).toContainText('41');
    await expect(limits).toContainText('199');
    await expect(limits).not.toContainText('57');
    await expect(limits).not.toContainText('256');
    // Every number opens its provenance, with the date of the probe.
    await limits.getByRole('button').first().click();
    await expect(page.getByText(/Basis: probe:2026-10-13/)).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('AC-NEW.ENGINES-03: Vina-GPU, Boltz-2 and DynamicBind say Not verified, print no time, and link to their install page', async ({ page }) => {
    await open(page);
    for (const id of ['vina-gpu', 'boltz2', 'dynamicbind']) {
      const card = page.locator(`[data-engine-card="${id}"]`);
      await expect(card.getByText('Not verified').first()).toBeVisible();
      await expect(card.getByText('No measured timing estimate for this engine.')).toBeVisible();
      await expect(card.locator('[data-engine-speed], [data-price-tag]')).toHaveCount(0);
      await expect(card.getByRole('link', { name: 'Install this engine' })).toHaveAttribute('href', `/engines/${id}`);
      await expect(card.getByRole('checkbox')).toHaveCount(0);
    }
  });

  test('AC-NEW.ENGINES-01: a preset shows its values; editing one turns the chip to Custom with a diff, and choosing the preset again clears it', async ({ page }) => {
    const double = await open(page);
    const card = page.locator(AD);
    await card.getByText('What does Balanced set?').click();
    await expect(card.locator('[data-preset-values="balanced"]')).toContainText('Search repetitions (runs)');
    await card.getByText('Fine-tuning').click();
    const runs = card.getByRole('textbox', { name: 'Search repetitions (runs)' });
    await expect(runs).toHaveValue('50');
    await runs.fill('80');
    await expect(card.getByRole('radio', { name: 'Custom' })).toBeChecked();
    await expect(card.locator('[data-custom-diff]')).toContainText('Custom: 1 value differs from Balanced.');
    await expect(card.locator('[data-diff-key="nrun"]')).toContainText('80');
    await expect.poll(() => patchedEngines(double).find((e) => e.id === 'autodock-gpu')?.params?.nrun, { timeout: 8000 }).toBe(80);
    await card.getByRole('radio', { name: 'Balanced' }).check();
    await expect(card.locator('[data-custom-diff]')).toHaveCount(0);
    await expect.poll(() => patchedEngines(double).find((e) => e.id === 'autodock-gpu')?.params, { timeout: 8000 }).toEqual({});
  });

  test('O4: choosing Custom effort opens Fine-tuning and surfaces heuristics and nev without extra folds', async ({ page }) => {
    const double = await open(page);
    const card = page.locator(AD);
    const fineTuning = card.locator('[data-advanced="engines:autodock-gpu"] > details');
    await expect(fineTuning).not.toHaveAttribute('open', '');
    await card.getByRole('radio', { name: 'Custom' }).check();
    await expect(fineTuning).toHaveAttribute('open', '');
    await expect(card.getByRole('textbox', { name: 'Search repetitions (runs)' })).toBeVisible();
    const autoBudget = card.getByRole('switch', { name: 'Automatic search budget' });
    await expect(autoBudget).toBeVisible();
    await autoBudget.click();
    await expect(card.getByRole('textbox', { name: 'Hard evaluation limit' })).toBeVisible();
    await expect.poll(() => patchedEngines(double).find((e) => e.id === 'autodock-gpu')?.params?.heuristics, { timeout: 8000 }).toBe(false);
  });

  test('AC-NEW.ENGINES-04: selecting a refinement-only local search with the automatic budget on is blocked, with the one-click fix', async ({ page }) => {
    const double = await open(page);
    const card = page.locator(AD);
    await card.getByText('Fine-tuning').click();
    await card.getByText('More settings').click();
    await card.getByRole('combobox', { name: 'Local-search method' }).selectOption('sd');
    const blockers = card.locator('[data-engine-blockers]');
    await expect(blockers).toContainText('Refinement-only local search is blocked while the automatic budget is on.', { timeout: 8000 });
    // The Plan blocks Start, and the page says so in its bar.
    await expect(page.getByRole('button', { name: /needs you/ })).toContainText('1 needs you');
    await blockers.getByRole('button', { name: 'Switch the automatic budget off and set 2,500,000 evaluations' }).click();
    await expect(blockers).toHaveCount(0, { timeout: 8000 });
    await expect(card.locator('[data-rule="ADG-LS-NOT-DOCKING"]')).toContainText('Refinement only: finds poses about 2.5 kcal/mol worse on average than docking.');
    const params = patchedEngines(double).find((e) => e.id === 'autodock-gpu')?.params;
    expect(params).toMatchObject({ lsmet: 'sd', heuristics: false, nev: 2500000 });
  });

  test('AC-NEW.ENGINES-05: the seed is concrete before Review, recorded, and can be re-rolled or typed', async ({ page }) => {
    const double = await open(page);
    const section = page.locator('[data-section="repeatability"]');
    await expect(section.getByRole('textbox', { name: 'Random seed' })).toHaveValue('8415');
    await expect(section).toContainText('8415 (chosen for you, recorded)');
    await expect(section).toContainText('Docking is random. The seed makes it repeatable.');
    await section.getByRole('textbox', { name: 'Random seed' }).fill('123');
    await expect(section).toContainText('123 (typed by you, recorded)');
    await expect.poll(() => patchedEngines(double).map((e) => e.seeds), { timeout: 8000 }).toEqual([[123], [123]]);
    // The Sentence carries the seed the person chose, as a chosen slot.
    await expect(page.getByRole('region', { name: 'What Ligandry will do, as one sentence' }).getByRole('link', { name: /^123/ })).toHaveAttribute('data-slot-status', 'chosen', { timeout: 8000 });
    await section.getByRole('button', { name: 'Re-roll' }).click();
    await expect.poll(async () => Number(await section.getByRole('textbox', { name: 'Random seed' }).inputValue())).not.toBe(123);
  });

  test('an installation without replicate runs shows how to repeat a screen with another seed', async ({ page }) => {
    await open(page);
    const section = page.locator('[data-section="repeatability"]');
    await expect(section.getByRole('group', { name: 'Replicates' })).toHaveCount(0);
    await expect(section.getByText(/choose Duplicate as draft, and change the seed under Engines/)).toBeVisible();
  });

  test('AC-NEW.ENGINES-06: Boltz-2 selected with no alignment choice leaves the decision open, and the server refuses to start with 409', async ({ page }) => {
    const double = await open(page, { engines: { boltz2: { state: 'ready', installed: true } } });
    const boltz = page.locator('[data-engine-card="boltz2"]');
    await expect(boltz.getByText('Not verified').first()).toBeVisible();
    await boltz.getByRole('checkbox', { name: 'Use this engine' }).check();
    const decisions = page.locator('[data-engine-decisions]');
    await expect(decisions).toContainText('Boltz-2 needs an evolutionary alignment of your protein', { timeout: 8000 });
    await expect(decisions.getByRole('radio')).toHaveCount(3);
    for (const radio of await decisions.getByRole('radio').all()) await expect(radio).not.toBeChecked();

    await page.getByRole('button', { name: 'Continue to Flexibility' }).click();
    await page.goto('/screens/new/review?state=ready');
    const start = page.locator('[data-launch="blocked"]');
    await expect(start).toHaveText('Start blocked: 1 decision to make', { timeout: 8000 });
    await expect(start).toHaveAttribute('aria-disabled', 'true');
    // Whatever the page says, the server is the gate: a direct request is refused with the open Decision.
    const planId = double.lastPlan()?.plan_id ?? '';
    expect(planId).not.toBe('');
    const refusal = await page.evaluate(async (id) => {
      const r = await fetch('/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan_id: id }) });
      return { status: r.status, body: (await r.json()) as { error: { code: string }; current: { decisions: { id: string }[] } } };
    }, planId);
    expect(refusal.status).toBe(409);
    expect(refusal.body.error.code).toBe('DECISIONS_OPEN');
    expect(refusal.body.current.decisions.map((d) => d.id)).toEqual(['dec-msa']);
    expect(double.runs).toHaveLength(0);
  });

  test('combines the results of two engines only when asked: separate by default, or a recipe the server lists', async ({ page }) => {
    const double = await open(page);
    const combine = page.locator('[data-section="combine"]');
    await expect(combine).toContainText('How should results from several engines be combined?');
    await expect(combine.getByRole('radio', { name: 'Show each engine separately' })).toBeChecked();
    await expect(combine).toContainText('Ranks are relative to this screen. They cannot be compared across screens.');
    await combine.getByRole('radio', { name: /AutoDock-GPU with GNINA/ }).check();
    await expect.poll(() => (lastPatch(double)?.body as { consensus?: unknown })?.consensus, { timeout: 8000 }).toMatchObject({ mode: 'recipe', recipe_id: 'dbsa', method: 'minmax' });
    // The old pipeline is shown only under Compatibility, with the reason.
    await combine.getByText('Compatibility').click();
    await expect(combine).toContainText('reproduces the old pipeline, which ranks the weakest predicted binders first');
  });

  test('hardware: a graphics card by name with its free memory, converted to the engine numbering in Show command', async ({ page }) => {
    const double = await open(page);
    const hardware = page.locator('[data-section="hardware"]');
    await expect(hardware).toContainText('Run on: This computer.');
    const select = hardware.getByRole('combobox', { name: 'Graphics card' });
    await expect(select.locator('option')).toHaveText(['The first allowed graphics card', 'RTX 5070 Laptop - 6.9 GB free of 8.0 GB']);
    await select.selectOption('gpu-0');
    await expect.poll(() => patchedEngines(double).map((e) => e.device), { timeout: 8000 }).toEqual(['gpu-0', 'gpu-0']);
    await page.locator(AD).getByRole('button', { name: 'Show command' }).click();
    const pop = page.getByRole('dialog', { name: 'Show command' });
    await expect(pop).toContainText('autodock_gpu_128wi --ffile maps/tr.maps.fld');
    await expect(pop).toContainText('Graphics card RTX 5070 Laptop is passed to AutoDock-GPU as device 1. AutoDock-GPU counts devices from 1.');
  });

  test('works by keyboard alone: the checkbox, the effort radios, the disclosure and the slider', async ({ page }) => {
    const double = await open(page);
    const focusInto = async (selector: string, limit = 80) => {
      for (let i = 0; i < limit; i += 1) {
        await page.keyboard.press('Tab');
        if (await page.evaluate((s) => Boolean(document.activeElement?.matches(s)), selector)) return;
      }
      throw new Error(`Tab never reached ${selector}`);
    };
    await focusInto(`${AD} [role="checkbox"]`);
    await page.keyboard.press('Space');
    await expect(page.locator(AD)).toContainText('This engine is not used in this screen.');
    await page.keyboard.press('Space');
    await expect(page.locator(AD).getByRole('radio', { name: 'Balanced' })).toBeChecked();

    await focusInto(`${AD} input[type="radio"]:checked`);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(AD).getByRole('radio', { name: 'Max accuracy' })).toBeChecked();
    await expect.poll(() => patchedEngines(double).find((e) => e.id === 'autodock-gpu')?.preset, { timeout: 8000 }).toBe('max_accuracy');

    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press('Tab');
      if (await page.evaluate(() => document.activeElement?.tagName === 'SUMMARY' && (document.activeElement.textContent ?? '').includes('Fine-tuning'))) break;
    }
    await page.keyboard.press('Enter');
    await expect(page.locator(AD).getByRole('textbox', { name: 'Search repetitions (runs)' })).toBeVisible();
    await focusInto(`${AD} [role="slider"]`);
    const before = Number(await page.locator(AD).getByRole('textbox', { name: 'Search repetitions (runs)' }).inputValue());
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(AD).getByRole('textbox', { name: 'Search repetitions (runs)' })).toHaveValue(String(before + 1));
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean on the engines step in ${theme}, with the folds open`, async ({ page }) => {
      await withAppearance(page, { theme });
      await open(page, { engines: { boltz2: { state: 'ready', installed: true } } });
      await page.locator(AD).getByText('What does Balanced set?').click();
      await page.locator(AD).getByText('Fine-tuning').click();
      await page.locator(AD).getByText('Ligandry sets these (managed)').click();
      await expect(page.locator(AD).locator('[data-managed-list]')).toBeVisible({ timeout: 8000 });
      await expectNoSeriousAxeViolations(page);
      // AC-NEW-04: a disabled control still needs an explanation.
      expect(await unexplainedDisabled(page)).toEqual([]);
    });
  }
});
