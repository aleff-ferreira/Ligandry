// AC-SETUP.CHECK-04 and the accessibility gate of UX_SPEC 13.6 for the Setup journey: axe reports no serious or critical
// violation on Check, Choose, Review and Install in dark and light, comfortable and compact; the rows state their
// status in words, never in colour alone.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../helpers';
import { installPart, installState, planFollowing, stepProgress, withRow, baseChecks, preflightDoc, systemStep, GB, MB } from './support/docs';
import { MockApi } from './support/mock';

for (const theme of ['dark', 'light'] as const) {
  for (const density of ['comfortable', 'compact'] as const) {
    test(`AC-SETUP.CHECK-04 axe is clean on Check, Choose, Review and Install in ${theme} and ${density} @a11y`, async ({ page }) => {
      const mock = new MockApi('HF03');
      // A check with a note, a fix and the System step card, a plan with a build, and an install that is running a build.
      mock.preflight = preflightDoc(withRow(withRow(baseChecks('HF03'), 'P12', { status: 'fix', detail: 'git and make were not found', state_id: 'S26' }), 'P01', { status: 'note', state_id: 'S40', detail: 'Ubuntu 26.04' }), { system_step: systemStep() }, 'HF03');
      mock.plan = planFollowing('HF03');
      mock.install = installState({
        components: [
          installPart('core', 'Ligandry core'),
          installPart('autodock-gpu', 'AutoDock-GPU', {
            status: 'running',
            duration_s: null,
            steps: [{ index: 0, title: 'Build for your GPU', status: 'running', phase: 'compiling', started_at: null, finished_at: null, duration_s: null, progress: stepProgress({ indeterminate: true, elapsed_s: 200, lines: 412, last_line: '[ 48%] Building CUDA object' }) }],
          }),
          installPart('gnina', 'GNINA', { status: 'waiting', duration_s: null }),
        ],
        progress: { fraction: null, indeterminate: true, eta_s: null, label: 'Building', weighted_by: 'bytes_and_duration' },
      });
      mock.log = ['Resolving github.com', 'warning: libcudart is older than the driver supports'];
      await withAppearance(page, { theme, density });
      await mock.attach(page);
      await signIn(page, '/setup/check', { host: 'HF03', state: 'fresh' });

      await expect(page.locator('[data-check-group]').first()).toBeVisible();
      await page.getByRole('button', { name: 'Show details', exact: true }).click();
      await expectNoSeriousAxeViolations(page);

      await page.goto('/setup/choose');
      await expect(page.getByRole('heading', { name: 'What do you want to do?', level: 1 })).toBeVisible();
      await page.getByRole('button', { name: 'Customise components', exact: true }).click();
      await expect(page.locator('[data-choose-components]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);

      await page.goto('/setup/review');
      await expect(page.locator('[data-review-plan]')).toBeVisible();
      await page.getByRole('button', { name: 'Show the steps' }).first().click();
      await expectNoSeriousAxeViolations(page);

      await page.goto('/setup/install/inst-01');
      await expect(page.locator('[data-install-component="autodock-gpu"]')).toBeVisible();
      await page.getByRole('button', { name: 'Show details (live log, command, copy, save)' }).click();
      await expect(page.getByRole('dialog', { name: 'Install log' })).toBeVisible();
      await expectNoSeriousAxeViolations(page);
    });
  }
}

test('every status on the Check is a shape and a word, not a colour (L12) @a11y', async ({ page }) => {
  const mock = new MockApi('HF03');
  mock.preflight = preflightDoc(withRow(baseChecks('HF03'), 'P12', { status: 'fix', detail: 'git was not found' }), {}, 'HF03');
  await mock.attach(page);
  await signIn(page, '/setup/check', { host: 'HF03', state: 'fresh' });
  const pills = page.locator('[data-check-group] [data-status]');
  const n = await pills.count();
  expect(n).toBeGreaterThan(5);
  for (let i = 0; i < n; i += 1) {
    const pill = pills.nth(i);
    if ((await pill.evaluate((el) => el.tagName)) === 'SECTION') continue;
    expect((await pill.innerText()).trim().length, `pill ${i} has a word`).toBeGreaterThan(0);
    expect(await pill.locator('svg').count(), `pill ${i} has a shape`).toBeGreaterThan(0);
  }
  void GB;
  void MB;
});
