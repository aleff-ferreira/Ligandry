import { defineConfig, devices } from '@playwright/test';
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
const REAL_ORIGIN = process.env.LIGANDRY_REAL_ORIGIN ?? 'http://127.0.0.1:8000';

const chromium = {
  ...devices['Desktop Chrome'],
  launchOptions: {
    executablePath: chromiumPath,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  },
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  colorScheme: 'dark' as const,
};

export default defineConfig({
  testDir: './e2e/specs',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  timeout: 60_000,
  expect: {
    timeout: 10_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide', scale: 'css' },
  },
  snapshotPathTemplate: '{testDir}/../__screenshots__/{projectName}/{testFilePath}/{arg}{ext}',
  use: {
    baseURL: FAKE_ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
  },
  projects: [
    { name: 'mock', use: { ...chromium }, grepInvert: /@real/ },
    { name: 'mock-reduced-motion', use: { ...chromium, reducedMotion: 'reduce' }, grep: /@motion/ },
    { name: 'mock-forced-colors', use: { ...chromium, forcedColors: 'active' }, grep: /@forced-colors/ },
    { name: 'mock-light', use: { ...chromium, colorScheme: 'light' }, grep: /@light/ },
    {
      name: 'real-temp',
      use: { ...chromium, baseURL: REAL_ORIGIN },
      grep: /@real/,
    },
  ],
  webServer: process.env.LIGANDRY_NO_WEBSERVER
    ? undefined
    : {
        command: `node fake-api/server.mjs --port ${FAKE_PORT} --static ../../ligandry/web`,
        url: `${FAKE_ORIGIN}/api/health`,
        reuseExistingServer: !process.env.CI,
        timeout: 30_000,
      },
});
