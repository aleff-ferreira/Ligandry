// The Settings pages on the settings pattern (UX_SPEC 4.4, 4.7, 7.4), against the fake API, which holds one settings document per session, serves the
// server's defaults (GET /api/defaults, API_CONTRACT 4.25) and follows RFC 7396 on PUT: a `null` leaf is removed, so the default applies again. What is proved
// here is what the person sees AND what the server holds: every Reset is one PUT whose body carries `null`, and the answer is the default.
// Set LIGANDRY_SHOTS to a folder to leave screenshots of each page in both themes at three widths (for looking at the design; not a visual baseline).
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../../helpers';

const SCENARIO = { state: 'ready' } as const;
const SHOTS = process.env.LIGANDRY_SHOTS ? resolve(process.env.LIGANDRY_SHOTS) : null;

type Json = Record<string, unknown>;

/** The bodies of every PUT /api/settings this page sends, in order. */
function recordPuts(page: Page): Json[] {
  const bodies: Json[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/settings') bodies.push(request.postDataJSON() as Json);
  });
  return bodies;
}

const serverSettings = async (page: Page): Promise<Json> => (await (await page.request.get('/api/settings')).json()) as Json;
const serverDefault = async (page: Page, id: string): Promise<unknown> => ((await (await page.request.get('/api/defaults')).json()) as { settings: Record<string, { value: unknown }> }).settings[id]?.value;
const row = (page: Page, id: string) => page.locator(`[data-setting="${id}"]`);
const summary = (page: Page) => page.locator('[data-settings-summary]');

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: false });
}

test.describe('settings pages: defaults, Changed, Reset, Restore and Reset all', () => {
  test('Computer: a change is marked, Reset is one PUT with a null leaf, the server answers with its default, and the page follows', async ({ page }) => {
    const puts = recordPuts(page);
    await signIn(page, '/settings/computer', SCENARIO);
    const def = (await serverDefault(page, 'computer.cpu_thread_limit')) as number;
    const threads = row(page, 'threads');
    await expect(threads.locator('[data-setting-default]')).toContainText(`${def}`);
    await expect(threads).toHaveAttribute('data-changed', 'false');
    await expect(summary(page)).toContainText('Every setting on this page is at its default.');

    await page.getByRole('textbox', { name: 'CPU thread limit' }).fill('2');
    await expect(threads).toHaveAttribute('data-changed', 'true');
    await expect(summary(page)).toContainText('1 setting differs from the defaults.');
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0]).toEqual({ computer: { cpu_thread_limit: 2 } });
    expect(((await serverSettings(page)).computer as Json).cpu_thread_limit).toBe(2);
    await shoot(page, 'computer-changed');

    await threads.getByRole('button', { name: 'Reset CPU thread limit to its default' }).click();
    await expect.poll(() => puts.length).toBe(2);
    // The request carries `null` for the leaf and nothing else: that is how the server drops a stored value.
    expect(puts[1]).toEqual({ computer: { cpu_thread_limit: null } });
    await expect(threads).toHaveAttribute('data-changed', 'false');
    await expect(page.getByRole('textbox', { name: 'CPU thread limit' })).toHaveValue(`${def}`);
    expect(((await serverSettings(page)).computer as Json).cpu_thread_limit).toBe(def);
    await expect(summary(page)).toContainText('Every setting on this page is at its default.');
  });

  test('a reset can be put back: Restore writes the previous value again', async ({ page }) => {
    const puts = recordPuts(page);
    await signIn(page, '/settings/computer', SCENARIO);
    const threads = row(page, 'threads');
    await page.getByRole('textbox', { name: 'CPU thread limit' }).fill('3');
    await expect(threads).toHaveAttribute('data-changed', 'true');
    await threads.getByRole('button', { name: 'Reset CPU thread limit to its default' }).click();
    await expect(threads).toHaveAttribute('data-changed', 'false');
    await threads.getByRole('button', { name: /^Restore 3/ }).click();
    await expect.poll(() => puts.length).toBe(3);
    expect(puts[2]).toEqual({ computer: { cpu_thread_limit: 3 } });
    await expect(threads).toHaveAttribute('data-changed', 'true');
    expect(((await serverSettings(page)).computer as Json).cpu_thread_limit).toBe(3);
  });

  test('Privacy: Reset these settings is one request that nulls every leaf that differs, and the server is back at its defaults', async ({ page }) => {
    const puts = recordPuts(page);
    await signIn(page, '/settings/privacy', SCENARIO);
    await row(page, 'pdb_fetch').getByRole('switch').click();
    await row(page, 'msa_server').getByRole('switch').click();
    await expect(summary(page)).toContainText('2 settings differ from the defaults.');
    await expect.poll(() => puts.length).toBe(2);
    await shoot(page, 'privacy-changed');
    await summary(page).getByRole('button', { name: 'Reset these settings to the defaults' }).click();
    await expect.poll(() => puts.length).toBe(3);
    expect(puts[2]).toEqual({ privacy: { pdb_fetch: null, msa_server: null } });
    await expect(summary(page)).toContainText('Every setting on this page is at its default.');
    const privacy = (await serverSettings(page)).privacy as Json;
    expect(privacy.pdb_fetch).toBe(await serverDefault(page, 'privacy.pdb_fetch'));
    expect(privacy.msa_server).toBe(await serverDefault(page, 'privacy.msa_server'));
    await expect(row(page, 'pdb_fetch').getByRole('switch')).toBeChecked();
  });

  test('Network: a typed proxy is saved when the field loses focus, shows Changed, and Reset sends null', async ({ page }) => {
    const puts = recordPuts(page);
    await signIn(page, '/settings/network', SCENARIO);
    const proxy = row(page, 'proxy');
    await expect(proxy.locator('[data-setting-default]')).toContainText('none set');
    await page.getByRole('textbox', { name: 'Proxy URL' }).fill('http://proxy.example:3128');
    await page.getByRole('textbox', { name: 'Proxy URL' }).blur();
    await expect(proxy).toHaveAttribute('data-changed', 'true');
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0]).toEqual({ network: { proxy_url: 'http://proxy.example:3128' } });
    await proxy.getByRole('button', { name: /^Reset/ }).click();
    await expect.poll(() => puts.length).toBe(2);
    expect(puts[1]).toEqual({ network: { proxy_url: null } });
    await expect(page.getByRole('textbox', { name: 'Proxy URL' })).toHaveValue('');
    expect(((await serverSettings(page)).network as Json).proxy_url ?? null).toBeNull();
  });

  test('Advanced: the port is checked against the server\'s range as it is typed, nothing is sent while it is out of it, and the fix is a button', async ({ page }) => {
    const puts = recordPuts(page);
    await signIn(page, '/settings/advanced', SCENARIO);
    const port = row(page, 'port');
    await page.getByRole('textbox', { name: 'Port' }).fill('80');
    await expect(port).toContainText(/must be at least 1024/);
    await expect(page.getByRole('textbox', { name: 'Port' })).toHaveAttribute('aria-invalid', 'true');
    await page.waitForTimeout(600);
    expect(puts).toHaveLength(0);
    await port.getByRole('button', { name: /^Use 1024/ }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0]).toEqual({ advanced: { port: 1024 } });
    await expect(summary(page)).toContainText('1 setting differs from the defaults.');
  });

  test('Appearance: a Reset applies the default at once and sends null for the leaf, so the stored value is dropped', async ({ page }) => {
    const puts = recordPuts(page);
    await signIn(page, '/settings/appearance', SCENARIO);
    await page.getByRole('radio', { name: 'Compact' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
    await expect.poll(() => puts.length).toBeGreaterThan(0);
    await row(page, 'density').getByRole('button', { name: /^Reset/ }).click();
    await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
    await expect.poll(() => puts.some((b) => JSON.stringify(b) === JSON.stringify({ appearance: { density: null } }))).toBe(true);
    expect(((await serverSettings(page)).appearance as Json).density).toBe('comfortable');
  });

  test('before the defaults are known a row says so in words and offers no Reset; it never shows a default it was not sent', async ({ page }) => {
    await page.route('**/api/defaults', (route) => route.abort('failed'));
    await signIn(page, '/settings/computer', SCENARIO);
    await expect(summary(page)).toContainText(/Reset (waits|is not available)/, { timeout: 15_000 });
    await expect(page.locator('[data-setting-default]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reset these settings to the defaults' })).toHaveCount(0);
  });
});

test.describe('settings pages: accessibility', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean on the pages with a changed value, in ${theme}`, async ({ page }) => {
      await withAppearance(page, { theme });
      await signIn(page, '/settings/computer', SCENARIO);
      await page.getByRole('textbox', { name: 'CPU thread limit' }).fill('2');
      await expect(row(page, 'threads')).toHaveAttribute('data-changed', 'true');
      await expectNoSeriousAxeViolations(page);
      for (const section of ['storage', 'network', 'privacy', 'advanced']) {
        await page.goto(`/settings/${section}`);
        await expect(summary(page)).toBeVisible();
        await expectNoSeriousAxeViolations(page);
      }
    });
  }

  test('axe is clean with an invalid number and its fix @forced-colors', async ({ page }) => {
    await signIn(page, '/settings/advanced', SCENARIO);
    await page.getByRole('textbox', { name: 'Port' }).fill('80');
    await expect(row(page, 'port')).toContainText(/must be at least 1024/);
    await expectNoSeriousAxeViolations(page);
  });

  test('axe is clean on a settings page in forced colours @forced-colors', async ({ page }) => {
    await signIn(page, '/settings/privacy', SCENARIO);
    await row(page, 'pdb_fetch').getByRole('switch').click();
    await expect(row(page, 'pdb_fetch')).toHaveAttribute('data-changed', 'true');
    await expectNoSeriousAxeViolations(page);
  });

  test('the glossary help beside Install folder and the alignment server opens its sentence on focus', async ({ page }) => {
    await signIn(page, '/settings/storage', SCENARIO);
    await page.getByRole('button', { name: /^Explain/ }).first().focus();
    await expect(page.getByText(/folder|install/i).last()).toBeVisible();
  });
});

test.describe('screenshots for looking at the design', () => {
  test.skip(!SHOTS, 'set LIGANDRY_SHOTS to take them');
  for (const theme of ['dark', 'light'] as const) {
    for (const [width, height, size] of [[1440, 900, 'desktop'], [820, 1180, 'tablet'], [390, 844, 'phone']] as const) {
      test(`${theme}, ${size}`, async ({ page }) => {
        await withAppearance(page, { theme });
        await page.setViewportSize({ width, height });
        await signIn(page, '/settings/computer', SCENARIO);
        await page.getByRole('textbox', { name: 'CPU thread limit' }).fill('2');
        await expect(row(page, 'threads')).toHaveAttribute('data-changed', 'true');
        await shoot(page, `settings-${theme}-${size}-computer`);
        await page.goto('/settings/privacy');
        await row(page, 'msa_server').getByRole('switch').click();
        await expect(summary(page)).toContainText('differ');
        await shoot(page, `settings-${theme}-${size}-privacy`);
        await page.goto('/settings/advanced');
        await page.getByRole('textbox', { name: 'Port' }).fill('80');
        await shoot(page, `settings-${theme}-${size}-advanced-invalid`);
      });
    }
  }
});
