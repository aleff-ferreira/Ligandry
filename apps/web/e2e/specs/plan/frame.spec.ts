// The frame every step of the new-screen journey shares (UX_SPEC 4.0, 2.8, owner W6), driven in a real browser against the
// contract double (double.ts): autosave, the Plan loop, the conflict, the keyboard, and axe in both themes.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../../helpers';
import { unexplainedDisabled } from './disabled';
import { installDouble } from './double';

const SCENARIO = { state: 'ready' } as const;

test.describe('NEW.* frame', () => {
  test('AC-NEW-02: reloading a step restores the draft, and browser Back never discards a draft or a Decision', async ({ page }) => {
    const double = await installDouble(page, {
      overLimit: true,
      draft: { name: 'Kept screen', decisions: { 'dec-over-limit': { option: 'skip_ad', reason: null, at: '2026-10-13T12:00:00.000Z' } } },
    });
    await signIn(page, '/screens/new/engines', SCENARIO);
    const name = page.getByRole('textbox', { name: 'Screen name' });
    await expect(name).toHaveValue('Kept screen');
    await page.reload();
    await expect(name).toHaveValue('Kept screen');

    await page.getByRole('link', { name: /Review and start/ }).first().click();
    await expect(page).toHaveURL(/\/screens\/new\/review(\?.*)?$/);
    await expect(page.locator('[data-decision-card="dec-over-limit"][data-answered]')).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/screens\/new\/engines(\?.*)?$/);
    await expect(name).toHaveValue('Kept screen');
    await page.goForward();
    await expect(page.locator('[data-decision-card="dec-over-limit"][data-answered]')).toBeVisible();
    // Nothing was created and nothing was thrown away on the way.
    expect(double.find('POST', '/api/drafts')).toHaveLength(0);
    expect(double.drafts.size).toBe(1);
    expect(Object.keys([...double.drafts.values()][0]?.decisions ?? {})).toEqual(['dec-over-limit']);
  });

  test('a visit that edits nothing leaves nothing behind; the first edit creates the draft; later edits are merge patches with If-Match', async ({ page }) => {
    const double = await installDouble(page, { draft: false });
    await signIn(page, '/screens/new/engines', SCENARIO);
    await expect(page.getByText('Nothing is saved yet. Your first choice starts the draft.').first()).toBeVisible();
    await expect(page.getByText('Your choices will appear here as one sentence.')).toBeVisible();
    await page.waitForTimeout(1200);
    expect(double.find('POST', '/api/drafts')).toHaveLength(0);
    expect(double.find('POST', '/api/plan')).toHaveLength(0);

    // The first edit: stop using GNINA.
    const gnina = page.locator('[data-engine-card="gnina"]').getByRole('checkbox', { name: 'Use this engine' });
    await expect(gnina).toBeChecked();
    await gnina.uncheck();
    await expect.poll(() => double.find('POST', '/api/drafts').length).toBe(1);
    await expect(page.locator('[data-draft-status="saved"]')).toBeVisible({ timeout: 8000 });
    await expect(gnina).not.toBeChecked();

    // A second edit goes as a merge patch with the version it was made against.
    await page.getByRole('textbox', { name: 'Screen name' }).fill('My second edit');
    await expect.poll(() => double.find('PATCH', '/api/drafts/').length, { timeout: 8000 }).toBeGreaterThanOrEqual(2);
    const patches = double.find('PATCH', '/api/drafts/');
    const last = patches[patches.length - 1];
    expect(last?.body).toEqual({ name: 'My second edit' });
    expect(last?.headers['if-match']).toMatch(/^"v\d+"$/);
    // The Plan was asked for with the draft id and its hash, not with a copy of the draft.
    const plan = double.find('POST', '/api/plan').pop();
    expect(Object.keys(plan?.body as object).sort()).toEqual(['draft_hash', 'draft_id']);
  });

  test('says Draft saved with the time, keeps what was typed when Ligandry does not answer, and tries again on its own', async ({ page }) => {
    const double = await installDouble(page);
    await signIn(page, '/screens/new/engines', SCENARIO);
    await expect(page.locator('[data-draft-status="saved"]')).toHaveText(/^Draft saved \d{2}:\d{2}$/);
    double.failSaves(1);
    await page.getByRole('textbox', { name: 'Screen name' }).fill('Typed while the server is away');
    await expect(page.getByText('Not saved: Ligandry is not responding. Your last change is kept in this tab.')).toBeVisible({ timeout: 8000 });
    await expect(page.getByRole('textbox', { name: 'Screen name' })).toHaveValue('Typed while the server is away');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    // The reconnect backoff of 2.9 sends it again without being asked.
    await expect(page.locator('[data-draft-status="saved"]')).toBeVisible({ timeout: 10000 });
    expect([...double.drafts.values()][0]?.name).toBe('Typed while the server is away');
  });

  test('says why a save failed and offers a visible retry that sends the kept change again', async ({ page }) => {
    const double = await installDouble(page);
    await signIn(page, '/screens/new/engines', SCENARIO);
    await expect(page.locator('[data-draft-status="saved"]')).toBeVisible();
    double.failSaves(1, 'server');
    await page.getByRole('textbox', { name: 'Screen name' }).fill('Kept in this tab');
    const failed = page.locator('[data-draft-status="failed"]');
    await expect(failed).toContainText('Not saved.', { timeout: 8000 });
    await expect(failed).toContainText('Your last change is kept in this tab.');
    await expect(page.getByRole('textbox', { name: 'Screen name' })).toHaveValue('Kept in this tab');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('[data-draft-status="saved"]')).toBeVisible({ timeout: 8000 });
    expect([...double.drafts.values()][0]?.name).toBe('Kept in this tab');
  });

  test('offers See differences, Keep mine and Take theirs when the draft changed in another tab', async ({ page }) => {
    const double = await installDouble(page);
    await signIn(page, '/screens/new/engines', SCENARIO);
    await expect(page.locator('[data-draft-status="saved"]')).toBeVisible();
    double.saveFromOtherTab({ name: 'Their name' });
    await page.getByRole('textbox', { name: 'Screen name' }).fill('My name');
    await expect(page.getByText('This draft changed in another tab.')).toBeVisible({ timeout: 8000 });
    await page.getByRole('button', { name: 'See differences' }).click();
    const table = page.getByRole('table', { name: 'See differences' });
    await expect(table).toContainText('"Their name"');
    await expect(table).toContainText('"My name"');
    await page.getByRole('button', { name: 'Keep mine' }).click();
    await expect(page.locator('[data-draft-status="saved"]')).toBeVisible({ timeout: 8000 });
    expect([...double.drafts.values()][0]?.name).toBe('My name');
  });

  test('O8e: Untitled screen appears as placeholder so clicking and typing replaces it instead of appending', async ({ page }) => {
    const double = await installDouble(page);
    await signIn(page, '/screens/new/engines', SCENARIO);
    const nameInput = page.getByRole('textbox', { name: 'Screen name' });
    await expect(nameInput).toHaveValue('');
    await expect(nameInput).toHaveAttribute('placeholder', 'Untitled screen');
    await nameInput.click();
    await nameInput.pressSequentially('26_Nov');
    await expect(nameInput).toHaveValue('26_Nov');
    await expect.poll(() => [...double.drafts.values()][0]?.name, { timeout: 8000 }).toBe('26_Nov');
  });

  test('AC-NEW-03: the primary button names the next step, and Alt+Right and Alt+Left move between steps', async ({ page }) => {
    await installDouble(page);
    await signIn(page, '/screens/new/engines', SCENARIO);
    await expect(page.getByRole('button', { name: 'Continue to Flexibility' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Next$/ })).toHaveCount(0);
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page).toHaveURL(/\/screens\/new\/flexibility(\?.*)?$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/screens\/new\/engines(\?.*)?$/);
    await page.getByRole('button', { name: 'Continue to Flexibility' }).click();
    await expect(page).toHaveURL(/\/screens\/new\/flexibility(\?.*)?$/);
    await page.goto('/screens/new/review?state=ready');
    await expect(page.getByRole('region', { name: 'What Ligandry will do, as one sentence' })).toBeVisible();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page).toHaveURL(/\/screens\/new\/flexibility(\?.*)?$/);
  });

  test('the Sentence bar is the Plan sentence, always visible, and a slot of this step focuses its control', async ({ page }) => {
    await installDouble(page);
    await signIn(page, '/screens/new/engines', SCENARIO);
    const bar = page.getByRole('region', { name: 'What Ligandry will do, as one sentence' });
    await expect(bar).toContainText('Docking 1,198 molecules');
    await expect(bar).toBeInViewport();
    await page.locator('main#main').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(bar).toBeInViewport();
    await bar.getByRole('link', { name: /GNINA \(Balanced\)/ }).click();
    await expect(page.locator('[data-engine-card="gnina"] input[type="checkbox"], [data-engine-card="gnina"] button[role="checkbox"]').first()).toBeFocused();
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean on the frame in ${theme}`, async ({ page }) => {
      await withAppearance(page, { theme });
      await installDouble(page, { overLimit: true, headsUps: 2 });
      await signIn(page, '/screens/new/engines', SCENARIO);
      await expect(page.locator('[data-engine-card="autodock-gpu"]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      expect(await unexplainedDisabled(page)).toEqual([]);
      await page.getByRole('button', { name: /needs you/i }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      expect(await unexplainedDisabled(page)).toEqual([]);
    });
  }
});
