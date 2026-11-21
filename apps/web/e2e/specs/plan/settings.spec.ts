// The settings pattern in a real browser, against the contract double (UX_SPEC 4.4, 4.7, 4.8): a default is visible with its unit and its source,
// a changed value is marked, shows in the settings tray and moves the live cost line, Compare asks the server what the default would cost, Reset
// and Undo take a change back, an invalid value says what is wrong next to the field with the fix beside it and blocks Continue with its reason.
// Set LIGANDRY_SHOTS to a folder to leave screenshots of each state there (for looking at the design; not a visual baseline).
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../../helpers';
import { installDouble, type Double } from './double';

const SCENARIO = { state: 'ready' } as const;
const AD = '[data-engine-card="autodock-gpu"]';
const SHOTS = process.env.LIGANDRY_SHOTS ? resolve(process.env.LIGANDRY_SHOTS) : null;

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

async function open(page: Page, route = '/screens/new/engines', options: Parameters<typeof installDouble>[1] = {}): Promise<Double> {
  const double = await installDouble(page, options);
  await signIn(page, route, SCENARIO);
  await expect(page.locator(AD)).toBeVisible();
  return double;
}

const runs = (page: Page) => page.locator(AD).getByRole('textbox', { name: 'Search repetitions (runs)' });
const row = (page: Page) => page.locator(`${AD} [data-field="nrun"]`);
const patched = (double: Double) => double.find('PATCH', '/api/drafts/').map((r) => r.body as { engines?: { id: string; params?: Record<string, unknown> }[] });
const adRuns = (double: Double) => patched(double).map((b) => b.engines?.find((e) => e.id === 'autodock-gpu')?.params?.nrun);

async function openTuning(page: Page): Promise<void> {
  await page.locator(AD).getByText('Fine-tuning').click();
  await expect(runs(page)).toBeVisible();
}

async function openTray(page: Page) {
  await page.getByRole('button', { name: /settings? changed/ }).click();
  const tray = page.getByRole('dialog', { name: 'Settings that differ from the recommended defaults' });
  await expect(tray).toBeVisible();
  return tray;
}

test.describe('settings: defaults, changes, reset, compare, undo and the live cost', () => {
  test('a default is shown with its unit and source; a change marks the row, moves the live cost, and is listed in the tray', async ({ page }) => {
    const double = await open(page);
    await openTuning(page);
    await expect(row(page).locator('[data-setting-default]')).toContainText(/50\s*runs/);
    await expect(row(page).locator('[data-setting-meta]')).toContainText('Balanced preset');
    await expect(row(page)).toHaveAttribute('data-changed', 'false');
    await expect(row(page).getByRole('button', { name: /^Reset/ })).toHaveCount(0);

    const time = page.locator('[data-live-preview] [data-preview="time"]');
    await expect(time).toBeVisible();
    const before = await time.innerText();
    await runs(page).fill('80');
    await expect(row(page)).toHaveAttribute('data-changed', 'true');
    await expect(row(page).locator('[data-changed-chip]')).toBeVisible();
    await expect(page.locator(`${AD} [data-advanced-changed]`)).toHaveCount(0); // open: the rows themselves show the change
    // The live cost line follows: the double's toy model scales the time with the runs. The new number arrives after the server answered.
    await expect.poll(async () => time.innerText(), { timeout: 10_000 }).not.toBe(before);
    await expect.poll(() => adRuns(double), { timeout: 8000 }).toContain(80);
    await shoot(page, 'engines-changed');

    const tray = await openTray(page);
    const entry = tray.locator('[data-change="engines:autodock-gpu:nrun"]');
    await expect(entry).toContainText('Search repetitions (runs)');
    await expect(entry).toContainText(/50\s*runs/);
    await expect(entry).toContainText(/80\s*runs/);
    await shoot(page, 'tray-open');
  });

  test('a changed advanced value is never hidden: shut, the fold counts it and lists it with its own Reset', async ({ page }) => {
    await open(page);
    await openTuning(page);
    await runs(page).fill('70');
    await page.locator(AD).getByText('Fine-tuning').click(); // shut again
    const panel = page.locator(`${AD} [data-advanced]`);
    await expect(panel.locator('[data-changed-count-chip]')).toContainText('1 changed');
    await expect(panel.locator('[data-advanced-changed]')).toContainText('Search repetitions (runs)');
    await expect(panel.locator('[data-advanced-changed]')).toContainText(/70\s*runs/);
    await shoot(page, 'fold-shut');
    await panel.locator('[data-advanced-changed]').getByRole('button', { name: /Reset Search repetitions/ }).click();
    await expect(panel.locator('[data-advanced-changed]')).toHaveCount(0);
  });

  test('Reset one, Reset all, and Undo and Redo (also by keyboard outside text fields) take changes back and forward', async ({ page }) => {
    const double = await open(page);
    await openTuning(page);
    await runs(page).fill('80');
    await expect(row(page)).toHaveAttribute('data-changed', 'true');
    // Alt+Backspace inside the row resets that setting.
    await runs(page).focus();
    await page.keyboard.press('Alt+Backspace');
    await expect(row(page)).toHaveAttribute('data-changed', 'false');
    await expect(runs(page)).toHaveValue('50');

    // Undo (the button in the tray) brings the 80 back; Redo resets again.
    let tray = await openTray(page);
    await tray.getByRole('button', { name: 'Undo' }).click();
    await expect(row(page)).toHaveAttribute('data-changed', 'true');
    await expect(runs(page)).toHaveValue('80');
    await tray.getByRole('button', { name: 'Redo' }).click();
    await expect(row(page)).toHaveAttribute('data-changed', 'false');
    await page.keyboard.press('Escape');

    // Reset all: one step of history, taken back by Ctrl+Z when the focus is not in a field.
    await runs(page).fill('90');
    await expect(row(page)).toHaveAttribute('data-changed', 'true');
    tray = await openTray(page);
    await tray.getByRole('button', { name: 'Reset all to recommended' }).click();
    await expect(tray.locator('[data-changes-none]')).toBeVisible();
    await expect(row(page)).toHaveAttribute('data-changed', 'false');
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { level: 1 }).click();
    await page.keyboard.press('Control+z');
    await expect(row(page)).toHaveAttribute('data-changed', 'true');
    await expect(runs(page)).toHaveValue('90');
    await page.keyboard.press('Control+Shift+z');
    await expect(row(page)).toHaveAttribute('data-changed', 'false');
    // Every change reached the server as a patch of the draft; the last one is the reset.
    await expect.poll(() => adRuns(double).at(-1), { timeout: 8000 }).toBeUndefined();
  });

  test('Compare asks the server what the default would cost and sets it beside what the value costs now', async ({ page }) => {
    const double = await open(page);
    await openTuning(page);
    await runs(page).fill('80');
    await expect(page.locator('[data-live-preview][data-updating="false"]')).toBeVisible({ timeout: 10_000 });
    await row(page).getByRole('button', { name: 'Compare' }).click();
    const body = page.locator('[data-compare-body]');
    await expect(body).toBeVisible();
    await expect(body.locator('[data-compare-default]')).toContainText(/50\s*runs/);
    await expect(body.locator('[data-compare-yours]')).toContainText(/80\s*runs/);
    const timeRow = body.locator('[data-compare-row="time"]');
    await expect(timeRow).toBeVisible({ timeout: 10_000 });
    await expect(timeRow.locator('td').first()).not.toHaveText(await timeRow.locator('td').nth(1).innerText());
    // The question about an inline draft is a preview: the server stores no Plan and starts no audit for it (API_CONTRACT 7.2).
    const inline = double.find('POST', '/api/plan').filter((r) => Boolean((r.body as { draft?: unknown } | null)?.draft));
    expect(inline.length).toBeGreaterThan(0);
    expect(inline.every((r) => (r.body as { preview?: boolean }).preview === true), 'a Compare must be a preview').toBe(true);
    await shoot(page, 'compare');
    await body.getByRole('button', { name: 'Use the default' }).click();
    await expect(row(page)).toHaveAttribute('data-changed', 'false');
    await expect(runs(page)).toHaveValue('50');
  });

  test('an invalid value says what is wrong next to the field, offers the fix, is not written to the draft, and blocks Continue with its reason', async ({ page }) => {
    const double = await open(page);
    await openTuning(page);
    await runs(page).fill('5000');
    await expect(row(page)).toContainText(/Search repetitions \(runs\) must be at most 1000\s*runs\./);
    await expect(runs(page)).toHaveAttribute('aria-invalid', 'true');
    const summary = page.locator('[data-error-summary]');
    await expect(summary).toContainText('1 setting needs a fix');
    await expect(summary.getByRole('button', { name: /Search repetitions \(runs\): / })).toBeVisible();
    // Continue is disabled, and its reason is text beside it (2.8).
    const next = page.getByRole('button', { name: /Continue to Flexibility/ });
    await expect(next).toBeDisabled();
    await expect(page.getByText('Fix 1 setting first.')).toBeVisible();
    await shoot(page, 'invalid');
    // The draft never saw 5000.
    await page.waitForTimeout(1500);
    expect(adRuns(double)).not.toContain(5000);

    // The error summary leads to the field; the fix writes the value the schema allows.
    await summary.getByRole('button', { name: /Search repetitions \(runs\): / }).click();
    await expect(runs(page)).toBeFocused();
    await row(page).getByRole('button', { name: /^Use 1000/ }).click();
    await expect(summary).toHaveCount(0);
    await expect(next).toBeEnabled();
    await expect.poll(() => adRuns(double), { timeout: 8000 }).toContain(1000);
  });

  test('recovery: the last good value can be restored, and nothing typed is ever lost from the draft', async ({ page }) => {
    const double = await open(page);
    await openTuning(page);
    await runs(page).fill('80');
    await expect.poll(() => adRuns(double), { timeout: 8000 }).toContain(80);
    await runs(page).fill('0');
    await expect(row(page)).toContainText(/must be at least 1\s*runs\./);
    await row(page).getByRole('button', { name: /^Restore 80/ }).click();
    await expect(row(page).locator('[role="alert"]')).toHaveCount(0);
    await expect(runs(page)).toHaveValue('80');
    // The draft still holds 80 (the invalid 0 was never sent).
    expect(adRuns(double)).not.toContain(0);
  });

  test('under reduced motion nothing slides or scales when a value changes, and the changed marker is a static underline @motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await openTuning(page);
    await runs(page).fill('80');
    await expect(row(page)).toHaveAttribute('data-changed', 'true');
    const moving = await page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.playState === 'running')
        .flatMap((a) => Object.keys(((a.effect as KeyframeEffect | null)?.getKeyframes() ?? [])[0] ?? {}))
        .filter((k) => ['transform', 'translate', 'rotate', 'scale'].includes(k)),
    );
    expect(moving).toEqual([]);
    const underline = await page.evaluate(() => {
      const chip = document.querySelector('[data-field="nrun"] [data-changed-chip]');
      return chip ? getComputedStyle(chip, '::after').height : null;
    });
    expect(underline === null || underline === '2px' || underline === 'auto').toBe(true);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean with a changed value, the tray open and Compare open, in ${theme}`, async ({ page }) => {
      await withAppearance(page, { theme });
      await open(page);
      await openTuning(page);
      await runs(page).fill('80');
      await expect(row(page)).toHaveAttribute('data-changed', 'true');
      await expectNoSeriousAxeViolations(page);
      await row(page).getByRole('button', { name: 'Compare' }).click();
      await expect(page.locator('[data-compare-body]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      await page.keyboard.press('Escape');
      await openTray(page);
      await expectNoSeriousAxeViolations(page);
      await shoot(page, `tray-${theme}`);
    });
  }

  test('axe is clean with an invalid value and the error summary @forced-colors', async ({ page }) => {
    await open(page);
    await openTuning(page);
    await runs(page).fill('5000');
    await expect(page.locator('[data-error-summary]')).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  });

  test('reflows to a phone: the settings, the cost line and the tray stay reachable without sideways scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await openTuning(page);
    await runs(page).fill('80');
    await expect(row(page)).toHaveAttribute('data-changed', 'true');
    const overflow = await page.evaluate(() => document.querySelector('main')?.scrollWidth !== document.querySelector('main')?.clientWidth);
    expect(overflow).toBe(false);
    await shoot(page, 'phone');
    const tray = await openTray(page);
    await expect(tray).toBeVisible();
    await shoot(page, 'phone-tray');
  });
});

const MINIMAL_PDB = ['ATOM      1  N   ALA A   1      58.990  58.470  49.190  1.00 20.00           N', 'ATOM      2  CA  ALA A   1      60.100  59.200  49.800  1.00 20.00           C', 'END'].join('\n');

test.describe('settings on the other steps: the box, the molecules', () => {
  test('the padding and the grid spacing carry their default, Changed, Reset and the same check against the server\'s range', async ({ page }) => {
    await page.route('**/api/receptors/*/structure*', (route) => route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: MINIMAL_PDB }));
    const double = await installDouble(page, {
      draft: {
        target: { receptor_id: 'tgt-tr' },
        pocket: { box: { center: [58.99, 58.47, 49.19], size: [30, 26.25, 26.25] }, spacing: 0.375, padding: 4, source: { way: 'ligand', detail: 'ATP' }, pocket_id: null, reference_file_id: null },
        molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
      },
    });
    await signIn(page, '/screens/new/pocket', SCENARIO);
    const padding = page.locator('[data-setting="pocket:padding"]');
    await expect(padding).toBeVisible();
    await expect(padding.locator('[data-setting-default]')).toContainText(/4\.0\s*Å/);
    await expect(padding).toHaveAttribute('data-changed', 'false');

    await padding.getByRole('textbox', { name: 'Padding' }).fill('12');
    await expect(padding).toHaveAttribute('data-changed', 'true');
    await expect.poll(() => double.find('PATCH', '/api/drafts/').map((r) => (r.body as { pocket?: { padding?: number } }).pocket?.padding), { timeout: 8000 }).toContain(12);
    await shoot(page, 'pocket-changed');

    // The range is the server's (BOX-PADDING, 0 to 20 Å); the browser answers before the round trip, and the fix is beside the field.
    await padding.getByRole('textbox', { name: 'Padding' }).fill('25');
    await expect(padding).toContainText(/Padding must be at most 20\.0\s*Å\./);
    await padding.getByRole('button', { name: /^Use 20\.0/ }).click();
    await expect(padding.getByRole('textbox', { name: 'Padding' })).toHaveValue('20.0');

    await padding.getByRole('button', { name: /Reset Padding/ }).click();
    await expect(padding).toHaveAttribute('data-changed', 'false');

    // The spacing lives under Fine print and resets the same way.
    await page.getByText('Fine print').click();
    const spacing = page.locator('[data-setting="pocket:spacing"]');
    await expect(spacing.locator('[data-setting-default]')).toContainText(/0\.375\s*Å/);
    await spacing.getByRole('slider').focus();
    await page.keyboard.press('ArrowRight');
    await expect(spacing).toHaveAttribute('data-changed', 'true');
    await page.keyboard.press('Alt+Backspace');
    await expect(spacing).toHaveAttribute('data-changed', 'false');
  });

  test('the starting 3D shape shows its default and goes back to it', async ({ page }) => {
    await installDouble(page, {
      draft: { target: { receptor_id: 'tgt-tr' }, molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'rebuild_all', shape_seed: 42 } },
    });
    await signIn(page, '/screens/new/molecules', SCENARIO);
    const meta = page.locator('[data-planfield-shape], [data-plan-field="molecules:shape"]').locator('[data-setting-meta]');
    await expect(meta).toContainText('Keep the 3D shape from my file');
    await expect(meta.locator('[data-changed-chip]')).toBeVisible();
    await meta.getByRole('button', { name: /Reset Starting 3D shape/ }).click();
    await expect(page.getByRole('radio', { name: /Keep the 3D shape from my file/ })).toBeChecked();
    await expect(meta.locator('[data-changed-chip]')).toHaveCount(0);
    await shoot(page, 'molecules-shape');
  });
});

// Screenshots of the engines step with a changed value, the tray and an invalid value in both themes at three widths, for looking at the design
// (LIGANDRY_SHOTS=<folder>); not a visual baseline and skipped otherwise.
test.describe('screenshots for looking at the design', () => {
  test.skip(!SHOTS, 'set LIGANDRY_SHOTS to take them');
  for (const theme of ['dark', 'light'] as const) {
    for (const [width, height, name] of [[1440, 900, 'desktop'], [820, 1180, 'tablet'], [390, 844, 'phone']] as const) {
      test(`${theme}, ${name}`, async ({ page }) => {
        await withAppearance(page, { theme });
        await page.setViewportSize({ width, height });
        await open(page);
        await openTuning(page);
        await runs(page).fill('80');
        await expect(row(page)).toHaveAttribute('data-changed', 'true');
        await row(page).scrollIntoViewIfNeeded();
        await shoot(page, `view-${theme}-${name}-changed`);
        await openTray(page);
        await shoot(page, `view-${theme}-${name}-tray`);
        await page.keyboard.press('Escape');
        const repeat = page.locator('[data-section="repeatability"]');
        await repeat.getByRole('textbox', { name: 'Random seed' }).fill('123');
        await page.locator('[data-section="hardware"]').getByRole('combobox', { name: 'Graphics card' }).selectOption('gpu-0');
        await expect(repeat.locator('[data-setting-meta]')).toBeVisible();
        await repeat.scrollIntoViewIfNeeded();
        await shoot(page, `view-${theme}-${name}-repeatability`);
        await runs(page).fill('5000');
        await expect(page.locator('[data-error-summary]')).toBeVisible();
        await shoot(page, `view-${theme}-${name}-invalid`);
      });
    }
  }
});
