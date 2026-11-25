// The charts of RESULTS, CONSENSUS and RUN in the built page (UX_SPEC 6.1, 6.3, 8.8, 8.10): the score landscape with its
// brush, live count and typed twin; the free-bonds scatter and the agreement section with their keyboard ways in; the
// funnel; no overflow on a phone; forced colours get textures; reduced motion gets stillness. Axe-clean throughout.
import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousAxeViolations, open, signIn } from '../../helpers';

const RESULTS = '/screens/run-finished/results';

/** The pixel box of the filter lane's plot (46 px of labels on the left, 16 px on the right at desktop widths). */
async function plotBox(page: Page) {
  const svg = page.locator('[data-lane-primary] svg[data-score-histogram="chart"]');
  const box = await svg.boundingBox();
  if (!box) throw new Error('the filter lane has no box');
  return { x: box.x + 46, y: box.y + 22, w: box.width - 46 - 16, h: box.height - 22 - 40 };
}

test.describe('Score landscape', () => {
  test('one lane per engine with its unit and direction, the control labelled, axe-clean', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    const asked = page.waitForRequest((r) => r.url().includes('/results/aggregates'));
    await open(page, RESULTS, { state: 'screens' });
    // The page names the sections it draws and the N of the overlap (API_CONTRACT 8.10).
    const query = new URL((await asked).url()).searchParams;
    expect(query.get('charts')).toBe('distribution,size,agreement,matrix,overlap');
    expect(query.get('top_n')).toBe('20');
    const lanes = page.locator('[data-landscape-lane]');
    await expect(lanes).toHaveCount(2);
    await expect(page.locator('[data-landscape-head="ad"]')).toContainText('kcal/mol · lower is better');
    await expect(page.locator('[data-landscape-head="gn"]')).toContainText('higher is better');
    await expect(page.locator('[data-landscape-lane="gn"] [data-control-line]')).toContainText('Control (4.9)');
    // The control that falls outside the scale says so instead of being clamped silently.
    await expect(page.locator('[data-landscape-lane="ad"] [data-control-line]')).toContainText('is off this scale');
    await expectNoSeriousAxeViolations(page);
  });

  test('dragging across the chart updates the live count and the fields, and filters the table when released', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, RESULTS, { state: 'screens' });
    await expect(page.locator('[data-landscape-bar]').first()).toBeVisible();
    const before = await page.locator('[data-result-row]').count();
    const p = await plotBox(page);
    await page.mouse.move(p.x + p.w * 0.12, p.y + p.h / 2);
    await page.mouse.down();
    await page.mouse.move(p.x + p.w * 0.4, p.y + p.h / 2, { steps: 6 });
    // While the button is still down the count already speaks.
    await expect(page.locator('[data-live-count="selected"]')).toContainText(/\d+ of \d+ molecules · −?\d/);
    await page.mouse.move(p.x + p.w * 0.62, p.y + p.h / 2, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByLabel('Min score')).not.toHaveValue('');
    await expect(page.getByLabel('Max score')).not.toHaveValue('');
    await expect(page.locator('[data-active-filter]')).toBeVisible();
    await expect.poll(() => page.locator('[data-result-row]').count()).toBeLessThan(before);
    expect(page.url()).toContain('filter=');
    // The reset puts everything back.
    await page.getByRole('button', { name: 'Show the full range' }).click();
    await expect(page.getByLabel('Min score')).toHaveValue('');
    await expect.poll(() => page.locator('[data-result-row]').count()).toBe(before);
    await expectNoSeriousAxeViolations(page);
  });

  test('the handles are sliders: arrow keys move one bin, Escape clears, and typed values show a live count with Min above Max caught', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, RESULTS, { state: 'screens' });
    const min = page.getByRole('slider', { name: 'Range start' });
    await min.focus();
    const start = Number(await min.getAttribute('aria-valuenow'));
    await page.keyboard.press('ArrowRight');
    expect(Number(await min.getAttribute('aria-valuenow'))).toBeGreaterThan(start);
    await expect(page.locator('[data-live-count="selected"]')).toBeVisible();
    // The typed twin follows the handle.
    await expect(page.getByLabel('Min score')).not.toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-live-count="idle"]')).toBeVisible();

    await page.getByLabel('Min score').fill('-6');
    await page.getByLabel('Max score').fill('-8');
    await expect(page.getByText('Min is above Max.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Filter range' })).toBeDisabled();
    await expect(page.getByText('Fix the range first.')).toBeVisible();
    await page.getByRole('button', { name: 'Swap them' }).click();
    await expect(page.getByText('Min is above Max.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Filter range' })).toBeEnabled();
  });

  test('the table twin lists every lane with its units, and a phone gets one column with no sideways scroll', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, '/', { state: 'screens' });
    await open(page, RESULTS, { state: 'screens' });
    await expect(page.locator('[data-landscape-lane]').first()).toBeVisible();
    const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth, main: document.querySelector('main#main')!.scrollWidth, mainClient: document.querySelector('main#main')!.clientWidth }));
    expect(overflow.doc).toBeLessThanOrEqual(overflow.win);
    expect(overflow.main).toBeLessThanOrEqual(overflow.mainClient + 1);
    const svgWidth = await page.locator('[data-lane-primary] svg').evaluate((el) => el.getBoundingClientRect().width);
    expect(svgWidth).toBeLessThanOrEqual(390);
    await page.getByRole('radio', { name: 'Table' }).first().click();
    await expect(page.getByRole('table', { name: 'Score distribution: AutoDock-GPU' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Score distribution: GNINA' })).toBeVisible();
    // Scoped to the page: at 390 px the top bar's breadcrumb link is squeezed below the 24 px target (a shell matter).
    await expectNoSeriousAxeViolations(page, { include: '[data-results-page]' });
  });
});

test.describe('Score against free bonds', () => {
  test('a dot picked by keyboard marks its table row, and the pick can be cleared', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, RESULTS, { state: 'screens' });
    await expect(page.getByRole('heading', { name: 'Score against free bonds' })).toBeVisible();
    await expect(page.locator('[data-reference-label]')).toContainText('0.30 kcal/mol per free bond');
    // The reference slope never appears without what it rests on (L3).
    await expect(page.getByText(/by itself\. Basis: the torsional free-energy coefficient of the AutoDock4 scoring function, per free bond/)).toBeVisible();
    const scatter = page.getByRole('group', { name: /^Score against free bonds\./ });
    await expect(scatter.getByText('Estimated free energy of binding (kcal/mol)', { exact: true })).toBeVisible();
    const dots = scatter.getByRole('listbox');
    await dots.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-picked]')).toBeVisible();
    const name = await page.locator('[data-picked]').getAttribute('data-picked');
    await expect(page.locator(`[data-result-row="${name}"]`)).toHaveAttribute('data-selected', 'true');
    await page.getByRole('button', { name: 'Clear the pick' }).click();
    await expect(page.locator('[data-result-row][data-selected="true"]')).toHaveCount(0);
  });
});

test.describe('A server that sends no molecule names', () => {
  /** The same answer with every name taken out: the numbers stay, the way to match a dot to a molecule goes. */
  async function withoutNames(page: Page) {
    await page.route('**/api/runs/*/results/aggregates*', async (route) => {
      const response = await route.fetch();
      const doc = await response.json();
      for (const size of Object.values(doc.size ?? {}) as { names: unknown }[]) size.names = null;
      for (const pair of doc.agreement ?? []) pair.names = null;
      if (doc.overlap) doc.overlap.members = null;
      await route.fulfill({ response, json: doc });
    });
  }

  test('Results says so in words and a dot picks no row', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await withoutNames(page);
    await open(page, RESULTS, { state: 'screens' });
    await expect(page.locator('[data-no-names]')).toContainText('sent no molecule names with the dots');
    const dots = page.getByRole('listbox', { name: /Score against free bonds/ });
    await dots.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-picked]')).toHaveCount(0);
    await expect(page.locator('[data-result-row][data-selected="true"]')).toHaveCount(0);
    await expectNoSeriousAxeViolations(page, { include: '[data-results-page]' });
  });

  test('Consensus says so for the agreement scatter and for the overlap groups', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await withoutNames(page);
    await open(page, '/screens/run-finished/consensus', { state: 'screens' });
    await expect(page.locator('[data-no-names]')).toContainText('sent no molecule names with the dots');
    const tables = page.getByRole('radio', { name: 'Table' });
    await tables.last().click();
    await expect(page.getByText('The server sent no molecule names for these groups, only how many each holds.')).toBeVisible();
  });
});

test.describe('Engine agreement', () => {
  test('the matrix prints a value in every cell, the scatter shows the picked pair, the overlap has its words', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished/consensus', { state: 'screens' });
    await expect(page.getByRole('heading', { name: 'Do the engines agree?' })).toBeVisible();
    await expect(page.locator('[data-rho]').first()).toContainText(/\d\.\d\d|n\/a/);
    await expect(page.getByRole('heading', { name: 'GNINA against AutoDock-GPU' })).toBeVisible();
    await expect(page.getByText('Rank in AutoDock-GPU (1 = best)', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Which molecules do the engines both like?' })).toBeVisible();
    // The pair's own Spearman and count sit beside its title; the overlap table names the molecules of each group.
    await expect(page.getByText(/Spearman 1\.00 · 5 molecules/)).toBeVisible();
    await page.getByRole('radio', { name: 'Table' }).last().click();
    await expect(page.getByRole('table', { name: 'Which molecules do the engines both like?' })).toContainText('benznidazole, fexinidazole, muscone, nifurtimox, supplied-rigid');
    await page.getByRole('radio', { name: 'Chart' }).last().click();
    await expectNoSeriousAxeViolations(page);
  });
});

test.describe('Run instruments', () => {
  test('the funnel counts every stage and keeps the server sentence for screen readers', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await open(page, '/screens/run-finished', { state: 'screens' });
    const funnel = page.locator('[data-funnel]');
    await expect(funnel).toContainText('Input');
    await expect(funnel.locator('.sr-only')).toContainText('Input 12 · Prepared 11 · Docked 10 · Failed 1 · Skipped 1');
    await expect(page.locator('[data-engine-lane="autodock-gpu"]')).toContainText('10');
    await expectNoSeriousAxeViolations(page);
  });

  test('a lane that is running says so with the running mark and no other loop @motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signIn(page, '/', { state: 'running' });
    await open(page, '/screens/run-running', { state: 'running' });
    await expect(page.locator('[data-engine-lane="autodock-gpu"]')).toBeVisible();
    await page.waitForTimeout(600);
    const moving = await page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.playState === 'running')
        .map((a) => ((a.effect as KeyframeEffect | null)?.getKeyframes() ?? []).flatMap((f) => Object.keys(f)))
        .flat()
        .filter((k) => k === 'transform' || k === 'translate' || k === 'scale' || k === 'rotate'),
    );
    expect(moving).toEqual([]);
  });
});

test.describe('Charts without colour or motion', () => {
  test('under forced colours the bars become textures and the colour fill is gone @forced-colors', async ({ page }) => {
    const forced = await page.evaluate(() => matchMedia('(forced-colors: active)').matches);
    test.skip(!forced, 'this check runs in the forced-colors project');
    await signIn(page, '/', { state: 'screens' });
    await open(page, RESULTS, { state: 'screens' });
    const bar = page.locator('[data-landscape-lane="ad"] [data-landscape-bar]').first();
    await expect(bar).toBeVisible();
    const displays = await bar.locator('rect').evaluateAll((rects) => rects.map((r) => getComputedStyle(r).display));
    expect(displays).toEqual(['none', 'block']);
  });

  test('under reduced motion no chart animates a transform @motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signIn(page, '/', { state: 'screens' });
    for (const route of [RESULTS, '/screens/run-finished/consensus']) {
      await open(page, route, { state: 'screens' });
      await page.waitForTimeout(500);
      const moving = await page.evaluate(() =>
        document
          .getAnimations()
          .filter((a) => a.playState === 'running')
          .flatMap((a) => ((a.effect as KeyframeEffect | null)?.getKeyframes() ?? []).flatMap((f) => Object.keys(f)))
          .filter((k) => k === 'transform' || k === 'translate' || k === 'scale' || k === 'rotate'),
      );
      expect(moving, route).toEqual([]);
    }
  });
});
