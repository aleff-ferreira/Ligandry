#!/usr/bin/env node
// The nine screenshots of the README (docs/screenshots/*.png), taken against the built interface and the fake API so they can be
// regenerated after any visual change: same states, same routes, 1440 x 920 at device pixel ratio 2 (2880 x 1840), dark, reduced motion
// (nothing is caught mid-animation). The data is the Example screen of the fake API, as in every earlier set.
//
//   npm run build            # into LIGANDRY_WEB_OUT, or ligandry/web
//   node fake-api/server.mjs --port 8441 --static <the build> &
//   node scripts/readme-shots.mjs --base http://127.0.0.1:8441 --out ../../docs/screenshots [--only results-workbench,engines-hub] [--scheme dark|light]
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const base = flag('base', 'http://127.0.0.1:8441');
const out = resolve(flag('out', '../../docs/screenshots'));
const only = flag('only', '') ? flag('only', '').split(',') : null;
const scheme = flag('scheme', 'dark');
mkdirSync(out, { recursive: true });

const here = fileURLToPath(new URL('.', import.meta.url));
const tr = readFileSync(resolve(here, '../../../ligandry/samples/tr.pdb'), 'utf8');

const chromiumPath = process.env.LIGANDRY_CHROMIUM ?? resolve(homedir(), '.cache/ms-playwright/chromium-1234/chrome-linux64/chrome');
const browserLibs = process.env.LIGANDRY_BROWSER_LIBS ?? resolve(homedir(), '.tools/browser-libs/lib/usr/lib/x86_64-linux-gnu');
process.env.LD_LIBRARY_PATH = [browserLibs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
const browser = await chromium.launch({
  ...(existsSync(chromiumPath) ? { executablePath: chromiumPath } : {}),
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const token = Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');

/** Each shot: where to go, in which scenario, and what to do before the picture. */
const SHOTS = {
  'results-workbench': { route: '/screens/run-finished/results', state: 'screens', wait: 1800 },
  'flexibility-audit': {
    route: '/screens/new/flexibility',
    state: 'screens',
    wait: 1500,
    act: async (page) => {
      const row = page.getByText('benznidazole', { exact: true }).first();
      await row.scrollIntoViewIfNeeded();
      await row.click();
      await page.locator('[data-audit-drawer]').first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(1200);
    },
  },
  'engines-config': { route: '/screens/new/engines', state: 'screens', wait: 1800 },
  'target-3d-pocket': {
    route: '/targets/tgt-tr',
    state: 'screens',
    wait: 1200,
    before: async (page) => {
      await page.route('**/api/receptors/*/structure*', (r) => r.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: tr }));
    },
    act: async (page) => {
      await page.locator('[data-viewer-stage]').first().waitFor({ timeout: 20000 });
      await page.waitForFunction(() => globalThis.document.querySelector('[data-viewer-stage]')?.getAttribute('data-gl') === 'ready', null, { timeout: 30000 }).catch(() => undefined);
      await page.waitForTimeout(2500);
      // The machine that takes this picture draws 3D in software, and the viewer says so; that sentence describes the picture's
      // machine, not the product on a computer with a graphics card, so it is left out of the README image.
      await page.evaluate(() => globalThis.document.querySelectorAll('[data-viewer-software]').forEach((el) => el.remove()));
    },
  },
  'pose-3d-contacts': {
    route: '/screens/run-finished/results/benznidazole',
    state: 'screens',
    wait: 1200,
    before: async (page) => {
      await page.route('**/api/runs/*/receptor', (r) => r.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: tr }));
    },
    act: async (page) => {
      await page.locator('[data-viewer-stage]').first().waitFor({ timeout: 20000 });
      await page.waitForFunction(() => globalThis.document.querySelector('[data-viewer-stage]')?.getAttribute('data-gl') === 'ready', null, { timeout: 30000 }).catch(() => undefined);
      await page.waitForTimeout(2500);
      await page.evaluate(() => globalThis.document.querySelectorAll('[data-viewer-software]').forEach((el) => el.remove()));
    },
  },
  'live-telemetry': { route: '/screens/run-running', state: 'running', wait: 1800 },
  'compare-concordance': { route: '/compare?a=run-finished&b=run-paused&mode=screens', state: 'screens', wait: 1800 },
  'engines-hub': { route: '/engines', state: 'screens', wait: 1500 },
  'record-provenance': { route: '/screens/run-finished/record', state: 'screens', wait: 1500 },
};

const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: 'reduce' });
const page = await context.newPage();
page.on('pageerror', (e) => console.error(`[pageerror] ${e.message}`));
await page.goto(`${base}/?state=screens#t=${token}`);
await page.waitForResponse((r) => r.url().includes('/api/session') && r.request().method() === 'POST').catch(() => undefined);
await page.waitForSelector('#root > *', { timeout: 15000 });

for (const [name, shot] of Object.entries(SHOTS)) {
  if (only && !only.includes(name)) continue;
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await shot.before?.(page);
  // The scenario is selected on the fake API itself, so the address of the page carries no parameter the product would report as unknown.
  await page.request.post(`${base}/__fake/select?state=${shot.state}`, { data: { state: shot.state } });
  await page.goto(`${base}${shot.route}`);
  await page.waitForSelector('main#main', { timeout: 20000 }).catch(() => undefined);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(shot.wait);
  await shot.act?.(page);
  const file = resolve(out, `${name}.png`);
  await page.screenshot({ path: file });
  console.log(file);
}
await context.close();
await browser.close();
