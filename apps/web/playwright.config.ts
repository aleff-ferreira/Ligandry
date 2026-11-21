import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

// UX_SPEC 13.1 and 13.5: the pinned headless Chromium from the Playwright cache, launched with SwiftShader so WebGL 2
// exists; screenshots with animations disabled, reduced motion, fixed viewport and device scale, maxDiffPixelRatio 0.002.
const chromiumPath =
  process.env.LIGANDRY_CHROMIUM ?? resolve(homedir(), '.cache/ms-playwright/chromium-1234/chrome-linux64/chrome');
const browserLibs = process.env.LIGANDRY_BROWSER_LIBS ?? resolve(homedir(), '.tools/browser-libs/lib/usr/lib/x86_64-linux-gnu');
process.env.LD_LIBRARY_PATH = [browserLibs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');

const FAKE_PORT = Number(process.env.FAKE_API_PORT ?? 8001);
export const FAKE_ORIGIN = `http://127.0.0.1:${FAKE_PORT}`;
// The gallery and the visual baselines run against the dev server, which is the only place /__gallery is served
// (the production bundle never carries it, 2.3).
const DEV_PORT = Number(process.env.LIGANDRY_DEV_PORT ?? 5173);
export const DEV_ORIGIN = `http://127.0.0.1:${DEV_PORT}`;
const REAL_ORIGIN = process.env.LIGANDRY_REAL_ORIGIN ?? 'http://127.0.0.1:8000';

// On this host the cached Chromium is launched by path (13.1); on a runner, where `playwright install` put the
// browser where Playwright expects it, the path is left to Playwright.
const chromium = {
  ...devices['Desktop Chrome'],
  launchOptions: {
    ...(existsSync(chromiumPath) ? { executablePath: chromiumPath } : {}),
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  },
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  colorScheme: 'dark' as const,
};

// A CI runner of a private repository has two vCPUs and draws WebGL in software (SwiftShader), so the same spec takes three to ten times as long
// there as on a development machine: the runs of 2026-11-21 on `main` and on the pull request failed on nothing but time (a route walk, a
// gallery walk, an axe pass and a canvas screenshot each ran out of their 60 s or 15 s while the page was still drawing), and the same code passed
// on a quicker runner. So the limits scale on CI and stay as they are on a developer machine, where a hang should still show at once.
const CI = !!process.env.CI;

export default defineConfig({
  testDir: './e2e/specs',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  // The 3D viewer is drawn in software here (SwiftShader), so with half of a 24-thread host's cores as browsers the specs starve one
  // another and the time-based ones (a glide draws several frames, a route renders inside a minute) fail for load, not for a defect.
  workers: CI ? 2 : 6,
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  timeout: CI ? 180_000 : 60_000,
  expect: {
    timeout: CI ? 20_000 : 10_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide', scale: 'css' },
  },
  snapshotPathTemplate: '{testDir}/../__screenshots__/{projectName}/{testFilePath}/{arg}{ext}',
  use: {
    baseURL: FAKE_ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: CI ? 45_000 : 15_000,
  },
  projects: [
    // The everyday suite: the built page served by the fake API.
    { name: 'mock', use: { ...chromium }, grepInvert: /@real|@visual|@gallery/ },
    { name: 'mock-reduced-motion', use: { ...chromium, reducedMotion: 'reduce' }, grep: /@motion/ },
    { name: 'mock-forced-colors', use: { ...chromium, forcedColors: 'active' }, grep: /@forced-colors/ },
    { name: 'mock-light', use: { ...chromium, colorScheme: 'light' }, grep: /@light/ },
    // The gallery and the visual baselines (13.5), which only the dev server serves.
    { name: 'gallery', use: { ...chromium, baseURL: DEV_ORIGIN }, grep: /@gallery/ },
    { name: 'visual', use: { ...chromium, baseURL: DEV_ORIGIN, reducedMotion: 'reduce' }, grep: /@visual/ },
    { name: 'real-temp', use: { ...chromium, baseURL: REAL_ORIGIN }, grep: /@real/ },
  ],
  webServer: process.env.LIGANDRY_NO_WEBSERVER
    ? undefined
    : [
        {
          command: `node fake-api/server.mjs --port ${FAKE_PORT} --static ${process.env.LIGANDRY_WEB_OUT ?? '../../ligandry/web'}`,
          url: `${FAKE_ORIGIN}/api/health`,
          reuseExistingServer: !process.env.CI,
          timeout: 30_000,
        },
        {
          command: `npx vite --port ${DEV_PORT} --strictPort`,
          env: { API_TARGET: FAKE_ORIGIN },
          url: `${DEV_ORIGIN}/__gallery`,
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
      ],
});
