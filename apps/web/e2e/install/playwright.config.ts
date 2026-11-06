// Runs the installer matrix (UX_SPEC 13.4): the main config's `testDir` is `e2e/specs`, so the specs of `e2e/install/`
// have their own entry that keeps every project, port and browser setting of the main config.
//   npx playwright test -c e2e/install/playwright.config.ts --project=mock
import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config';

const root = resolve(import.meta.dirname, '../..');

export default defineConfig({
  ...base,
  testDir: import.meta.dirname,
  testMatch: /.*\.spec\.ts$/,
  outputDir: resolve(root, 'test-results/install'),
  snapshotPathTemplate: '{testDir}/__screenshots__/{projectName}/{testFilePath}/{arg}{ext}',
  webServer: Array.isArray(base.webServer) ? base.webServer.map((server) => ({ ...server, cwd: root })) : base.webServer,
});
