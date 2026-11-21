#!/usr/bin/env node
// Screenshots of the built interface against the fake API, for looking at a design change (not a test: the visual
// baselines of UX_SPEC 13.5 are separate). It signs in the way the product does, opens each route in a scenario, waits
// for the page to settle and writes one PNG per route and colour scheme.
//
//   npm run build            # into LIGANDRY_WEB_OUT (a private folder keeps ligandry/web untouched)
//   node fake-api/server.mjs --port 8441 --static $LIGANDRY_WEB_OUT &
//   node scripts/shoot.mjs --base http://127.0.0.1:8441 --out /tmp/shots --scheme both \
//        --routes / /screens/run-finished/results --state screens [--width 1440 --height 900 --motion reduce]
//
// Options: --state <scenario>  --fault <name>  --scheme dark|light|both  --width/--height  --scale <device pixel ratio>
//          --full (full page)  --wait <ms after load>  --motion reduce|no-preference  --prefix <file name prefix>
//          --appearance '{"layout":"workbench","density":"compact"}'  (the Settings, Appearance record, as the specs seed it)
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);
const routesAt = args.indexOf('--routes');
const routes = [];
if (routesAt >= 0) for (const a of args.slice(routesAt + 1)) { if (a.startsWith('--')) break; routes.push(a); }
if (routes.length === 0) routes.push('/');

const base = flag('base', 'http://127.0.0.1:8441');
const out = resolve(flag('out', 'shots'));
const state = flag('state', 'screens');
const fault = flag('fault', '');
const width = Number(flag('width', 1440));
const height = Number(flag('height', 900));
const scale = Number(flag('scale', 1));
const wait = Number(flag('wait', 700));
const motion = flag('motion', 'reduce');
const prefix = flag('prefix', '');
const appearance = flag('appearance', '') ? JSON.parse(flag('appearance', '{}')) : null;
const schemes = flag('scheme', 'dark') === 'both' ? ['dark', 'light'] : [flag('scheme', 'dark')];
mkdirSync(out, { recursive: true });

const chromiumPath = process.env.LIGANDRY_CHROMIUM ?? resolve(homedir(), '.cache/ms-playwright/chromium-1234/chrome-linux64/chrome');
const browserLibs = process.env.LIGANDRY_BROWSER_LIBS ?? resolve(homedir(), '.tools/browser-libs/lib/usr/lib/x86_64-linux-gnu');
process.env.LD_LIBRARY_PATH = [browserLibs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');

const browser = await chromium.launch({
  ...(existsSync(chromiumPath) ? { executablePath: chromiumPath } : {}),
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

const token = Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
const query = (route) => {
  const p = new URLSearchParams();
  if (state) p.set('state', state);
  if (fault) p.set('fault', fault);
  const text = p.toString();
  return `${route}${route.includes('?') ? '&' : '?'}${text}`;
};
const slug = (route) => (route === '/' ? 'home' : route.replace(/^\//, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/-$/, ''));

for (const scheme of schemes) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: scheme, reducedMotion: motion });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error(`[pageerror] ${e.message}`));
  await page.goto(`${base}${query('/')}#t=${token}`);
  await page.waitForResponse((r) => r.url().includes('/api/session') && r.request().method() === 'POST').catch(() => undefined);
  await page.waitForSelector('#root > *', { timeout: 15000 });
  if (appearance) {
    // The record is the server's (UX_SPEC 7.4): put it there, then seed the local copy the way the specs do.
    await page.evaluate((a) => fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ appearance: a }) }), appearance);
    await page.addInitScript((a) => {
      const state = { state: { appearance: { theme: 'auto', layout: 'guided', home: 'next_step', density: 'comfortable', motion: 'auto', text_size_pct: 100, patterns: false, more_contrast: false, single_key_shortcuts: true, ...a }, showProvenance: false, expertControls: false, railCollapsed: false, marginOpen: true, inspectorOpen: true }, version: 1 };
      try { globalThis.localStorage.setItem('ligandry.ui', JSON.stringify(state)); } catch { /* no storage */ }
    }, appearance);
  }
  for (const route of routes) {
    await page.goto(`${base}${query(route)}`);
    await page.waitForSelector('main#main', { timeout: 20000 }).catch(() => undefined);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(wait);
    const file = resolve(out, `${prefix}${slug(route)}.${scheme}.png`);
    await page.screenshot({ path: file, fullPage: has('full') });
    console.log(file);
  }
  await context.close();
}
await browser.close();
