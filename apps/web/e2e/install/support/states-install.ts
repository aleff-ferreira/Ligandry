// The states that show after the check (UX_SPEC 3.7 groups D to F): the plan (S16 not enough room, S23 a slow network,
// S24 an offline bundle), the install itself (S22, S28 to S33, S38, S47), the tests (S35) and Engines (S42). The install
// is a snapshot of `GET /api/install/{id}` as the server composes it; the page renders it and the controls call the
// endpoints of 4.12, which the spec asserts one by one.
import { expect } from '@playwright/test';
import {
  GB,
  MB,
  finishedInstall,
  installPart,
  installState,
  notice,
  planDoc,
  planFollowing,
  smoke,
  stepProgress,
  storageDoc,
  type DoctorReport,
  type InstallState,
} from './docs';
import type { MockApi } from './mock';
import { fail } from './mock';
import type { StateSpec } from './state-spec';
import { lastPlan } from './states-check';

const INSTALL = '/setup/install/inst-01';
const step = (index: number, title: string, status: InstallState['components'][number]['steps'][number]['status'], over: Partial<InstallState['components'][number]['steps'][number]> = {}) => ({
  index,
  title,
  status,
  phase: null,
  started_at: null,
  finished_at: null,
  duration_s: null,
  progress: stepProgress(),
  ...over,
});

const error = (code: string, title: string, cause: string, effect: string) => ({ code, severity: 'failure' as const, title, cause, effect, fixes: [], raw: null, subject: null });

/** Four parts installed and AutoDock-GPU not: the shape of every failure of 3.10.2. */
function failedInstall(code: string, title: string, cause: string, effect: string, result: 'partial' | 'failed' = 'partial'): InstallState {
  return finishedInstall(result, [
    installPart('core', 'Ligandry core'),
    installPart('rdkit-meeko', 'Molecule preparation'),
    installPart('autogrid4', 'Scoring maps'),
    installPart('autodock-gpu', 'AutoDock-GPU', {
      status: 'failed',
      duration_s: 130,
      error: error(code, title, cause, effect),
      steps: [step(0, 'Get the source', 'ok'), step(1, 'Download build tools', 'ok'), step(2, 'Build for your GPU', 'failed', { phase: 'compiling' }), step(3, 'Test', 'waiting')],
    }),
    installPart('sample-data', 'Example data'),
  ]);
}

const installMock = (state: InstallState, log: string[] = []) => (mock: MockApi) => {
  mock.install = state;
  mock.log = log;
};

const BUILD_LOG = ['[ 12%] Building CUDA object src/calcenergy.cu.o', '[ 48%] Building CUDA object src/kernels.cu.o', 'nvcc fatal : Unsupported gpu architecture compute_120', 'make: *** [Makefile:88: all] Error 2', 'The compiler stopped after 2 min 10 s'];

export const installStates: StateSpec[] = [
  {
    id: 'S16',
    slug: 'not-enough-disk',
    host: 'HF12',
    acs: ['AC-SETUP.REVIEW-02'],
    route: '/setup/review',
    arrange: (mock) => {
      const smaller = { id: 'smaller', label: 'Install a smaller set: without GNINA and the GPU libraries it needs 1.1 GB', kind: 'apply' as const, patch: [{ op: 'add' as const, path: '/without/-', value: 'gnina' }, { op: 'add' as const, path: '/without/-', value: 'cuda-dnn' }] };
      const tight = planDoc({ can_start: false, blockers: [notice({ code: 'S16', title: 'Not enough free space' })], disk: { required_bytes: 3.1 * GB, margin_pct: 15, by_mount: [{ path: '~/.ligandry', required_bytes: 3.1 * GB, free_bytes: 1.2 * GB, ok: false }], options: [smaller] } }, 'HF12');
      const follow = planFollowing('HF12');
      mock.plan = (body) => ((body.without as string[] | undefined)?.includes('gnina') ? follow(body) : tight);
      mock.storage = storageDoc({ other_caches: [{ tool: 'uv', path: '~/.cache/uv', bytes: 2.4 * GB, note: 'x' }, { tool: 'pip', path: '~/.cache/pip', bytes: 300 * MB, note: 'x' }, { tool: 'conda', path: '~/.conda/pkgs', bytes: 1.1 * GB, note: 'x' }] });
    },
    card: {
      title: 'Not enough free space',
      body: 'You have 1.2 GB free here. This plan needs 3.1 GB (including a safety margin).',
      lines: [
        'Install a smaller set: without GNINA and the GPU libraries it needs 1.1 GB',
        'Install somewhere else',
        "Clear Ligandry's own download cache (4.1 GB)",
        "Other programs' caches (uv 2.4 GB, pip 300 MB, conda 1.1 GB) are not Ligandry's. They are shown so you can decide; Ligandry will not delete them.",
      ],
      buttons: ['Apply', 'Choose folder', 'Clear the cache'],
    },
    check: async ({ page }) => {
      // Install is disabled, and the reason is text beside it (2.8).
      await expect(page.getByRole('button', { name: /Install \d+ parts?/ })).toBeDisabled();
      await expect(page.locator('[data-why-not]').filter({ hasText: 'Not enough free space' })).toBeVisible();
    },
    effects: [
      {
        name: 'Apply carries the smaller set into the plan request and Install becomes available',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Apply', exact: true }).click();
          await expect.poll(() => lastPlan(mock)?.without).toEqual(expect.arrayContaining(['gnina', 'cuda-dnn']));
          await expect(page.getByRole('button', { name: /Install \d+ parts?/ })).toBeEnabled();
        },
      },
      {
        name: 'Clear the cache previews exactly what goes, then frees it',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Clear the cache', exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Free this space' });
          await expect(dialog.getByText('Download cache')).toBeVisible();
          await dialog.getByRole('button', { name: 'Free 4.1 GB', exact: true }).click();
          await expect.poll(() => mock.find('POST', '/api/storage/clean').map((c) => (c.body as { preview: boolean }).preview)).toEqual([true, false]);
        },
      },
    ],
  },
  {
    id: 'S22',
    slug: 'host-down',
    host: 'HF13',
    acs: ['AC-SETUP.INSTALL-04'],
    route: INSTALL,
    arrange: (mock) =>
      installMock(
        installState({
          components: [
            installPart('core', 'Ligandry core'),
            installPart('autodock-gpu', 'AutoDock-GPU', {
              status: 'running',
              step_index: 0,
              duration_s: null,
              error: error('E_NET_HOST', 'github.com is not answering', 'No answer after 3 tries.', 'Everything before this step is kept.'),
              steps: [step(0, 'Download AutoDock-GPU', 'retrying', { phase: 'downloading', progress: stepProgress({ bytes_done: 120 * MB, bytes_total: 1.6 * GB, attempt: 2 }) })],
            }),
            installPart('sample-data', 'Example data', { status: 'waiting', duration_s: null }),
          ],
          stall: { since_s: 45, attempt: 2, max_attempts: 5, next_retry_s: 8 },
        }),
      )(mock),
    card: {
      title: 'github.com is not answering',
      body: 'Everything before this step is kept.',
      buttons: ['Retry now', 'Retry in 10 minutes', 'Install the rest and come back to this later', 'Skip AutoDock-GPU'],
    },
    check: async ({ page }) => {
      // How long the step has been quiet, and that it is still running: the catalogue's `install.stall.body`, read from `stall.since_s`. The attempt counter
      // of UX_SPEC 3.7 ("attempt 2 of 5, next retry in 8 s") is no longer on this line: the page does not read `attempt`, `max_attempts` or `next_retry_s`.
      await expect(page.getByText('No progress update for 45 s. The current step is still running.')).toBeVisible();
    },
    effects: [
      {
        name: 'Retry now, Retry in 10 minutes and Skip each call their endpoint with the part',
        run: async ({ mock, card }) => {
          await card.getByRole('button', { name: 'Retry now', exact: true }).click();
          await expect.poll(() => mock.find('POST', /retry-step$/).length).toBe(1);
          await card.getByRole('button', { name: 'Retry in 10 minutes', exact: true }).click();
          await expect.poll(() => mock.find('POST', /retry-step$/).length).toBe(2);
          const [first, second] = mock.find('POST', /retry-step$/);
          expect(first?.body).toEqual({ component: 'autodock-gpu' });
          expect(second?.body).toEqual({ component: 'autodock-gpu', delay_s: 600 });
          await card.getByRole('button', { name: 'Skip AutoDock-GPU', exact: true }).click();
          await expect.poll(() => mock.find('POST', /\/skip$/).map((c) => c.body)).toEqual([{ component: 'autodock-gpu' }]);
        },
      },
    ],
  },
  {
    id: 'S23',
    slug: 'slow-network',
    host: 'HF13',
    acs: ['AC-SETUP.REVIEW-04'],
    route: '/setup/review',
    arrange: (mock) => {
      const base = planFollowing('HF13', {
        slow_network: { component: 'gnina', seconds: 36_000, fixes: [] },
        network_speed: { bytes_per_s: 60 * 1024, host: 'github.com', sample_bytes: 2 * MB, evidence: 'measured_here' },
      });
      mock.plan = (body) => {
        const plan = base({ ...body, with: ['gnina'] });
        return plan;
      };
    },
    card: {
      title: 'At 60 KB/s GNINA would take about 10 h.',
      body: 'Downloads resume from .part files; Pause and continue later is always available.',
      buttons: ['Install the small parts now and GNINA later', 'Choose a smaller set', 'Use an offline bundle', 'Continue anyway'],
    },
    check: async ({ card }) => {
      // The bundle needs a capability that does not exist yet: disabled, with its reason as text.
      await expect(card.getByRole('button', { name: 'Use an offline bundle', exact: true })).toBeDisabled();
      await expect(card.getByText('Not available yet in this version')).toBeVisible();
    },
    effects: [
      {
        name: 'the small parts now and GNINA later defers GNINA in the plan request',
        run: async ({ mock, card }) => {
          await card.getByRole('button', { name: 'Install the small parts now and GNINA later', exact: true }).click();
          await expect.poll(() => lastPlan(mock)?.defer).toContain('gnina');
        },
      },
    ],
  },
  {
    id: 'S24',
    slug: 'offline-bundle',
    host: 'HF09',
    acs: ['AC-SETUP.REVIEW-02'],
    route: '/setup/review',
    arrange: (mock) => {
      mock.plan = planDoc({ sites_offline: true, hosts: [], notices: [notice({ code: 'S24', title: 'Verified 128 files against checksums.', severity: 'info' })] }, 'HF09');
    },
    card: { title: 'Verified 128 files against checksums.' },
    check: async ({ page }) => {
      const sites = page.locator('[data-sites]');
      await expect(sites.getByRole('heading', { name: 'Sites contacted' })).toBeVisible();
      await expect(sites.getByText('none (offline bundle)')).toBeVisible();
      await expect(page.locator('[data-will-not-touch]').getByRole('heading', { name: 'Will not touch' })).toBeVisible();
    },
  },
  {
    id: 'S28',
    slug: 'cancelled',
    host: 'HF13',
    acs: ['AC-SETUP.INSTALL-01'],
    route: INSTALL,
    arrange: (mock) =>
      installMock(
        finishedInstall('cancelled', [installPart('core', 'Ligandry core'), installPart('rdkit-meeko', 'Molecule preparation'), installPart('autodock-gpu', 'AutoDock-GPU', { status: 'cancelled', duration_s: null }), installPart('sample-data', 'Example data', { status: 'not_attempted', duration_s: null })]),
      )(mock),
    card: { title: 'Setup was cancelled. Nothing is half-installed.', buttons: ['Resume', 'Remove what was installed'] },
    effects: [
      {
        name: 'Resume continues from the journal; Remove what was installed cleans up',
        run: async ({ mock, card }) => {
          await card.getByRole('button', { name: 'Remove what was installed', exact: true }).click();
          await expect.poll(() => mock.find('POST', /\/cleanup$/).length).toBe(1);
          await card.getByRole('button', { name: 'Resume', exact: true }).click();
          await expect.poll(() => mock.find('POST', /\/resume$/).length).toBe(1);
        },
      },
    ],
  },
  {
    id: 'S29',
    slug: 'component-fails',
    host: 'HF13',
    acs: ['AC-SETUP.INSTALL-01'],
    route: INSTALL,
    arrange: (mock) => {
      installMock(failedInstall('E_ENV_FAILED', 'AutoDock-GPU could not be installed', 'The package tool stopped after 2 min 10 s.', 'AutoDock-GPU is not available; the other parts continue.'), BUILD_LOG)(mock);
    },
    card: {
      title: 'AutoDock-GPU could not be installed.',
      lines: ['Step 3 of 4: Build for your GPU', 'E_ENV_FAILED', 'The package tool stopped after 2 min 10 s.', 'AutoDock-GPU is not available; the other parts continue.'],
      buttons: ['Retry this step', 'Use GNINA instead (4.3 GB)', 'Show log', 'Copy support report'],
    },
    check: async ({ page }) => {
      await expect(page.getByRole('heading', { name: '4 of 5 ready. AutoDock-GPU could not be installed.' })).toBeVisible();
      // The part that did not fail stays done, and the page offers the next step for what works.
      await expect(page.locator('[data-install-component="core"]')).toContainText('Done');
      await expect(page.getByRole('button', { name: 'Make sure each part works', exact: true })).toBeVisible();
    },
    effects: [
      {
        name: 'Retry this step re-runs only the failed part',
        run: async ({ mock, card }) => {
          await card.getByRole('button', { name: 'Retry this step', exact: true }).click();
          await expect.poll(() => mock.find('POST', /retry-step$/).map((c) => c.body)).toEqual([{ component: 'autodock-gpu' }]);
        },
      },
      {
        name: 'Copy support report previews the exact text first; Show log opens the log',
        run: async ({ page, card }) => {
          await card.getByRole('button', { name: 'Copy support report', exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Support report' });
          const text = await dialog.locator('[data-support-report]').inputValue();
          expect(text).toContain('AutoDock-GPU');
          expect(text).toContain('E_ENV_FAILED');
          expect(text).not.toMatch(/\/home\/[a-z]+/);
          await page.keyboard.press('Escape');
          await card.getByRole('button', { name: 'Show log', exact: true }).click();
          await expect(page.getByRole('dialog', { name: 'Install log' })).toBeVisible();
        },
      },
    ],
  },
  {
    id: 'S30',
    slug: 'build-fails',
    host: 'HF13',
    acs: ['AC-SETUP.INSTALL-01'],
    route: INSTALL,
    arrange: (mock) => installMock(failedInstall('E_BUILD_FAILED', 'The build of AutoDock-GPU failed', 'The compiler stopped after 2 min 10 s.', 'AutoDock-GPU is not available; nothing else changed.', 'failed'), BUILD_LOG)(mock),
    card: {
      title: 'AutoDock-GPU could not be built for your GPU',
      lines: ['The last lines of the log', 'This usually means a missing compiler or too little memory.'],
      buttons: ['Retry', 'Copy support report', 'Use another engine'],
    },
    check: async ({ card }) => {
      // The last lines are folded, and the full log is one button away.
      await card.locator('summary').click();
      await expect(card.locator('[data-tool-output]')).toHaveValue(/nvcc fatal : Unsupported gpu architecture compute_120/);
    },
    effects: [
      {
        name: 'Use another engine goes back to the choice',
        run: async ({ page, card }) => {
          await card.getByRole('button', { name: 'Use another engine', exact: true }).click();
          await expect(page).toHaveURL(/\/setup\/choose$/);
        },
      },
    ],
  },
  {
    id: 'S31',
    slug: 'checksum-mismatch',
    host: 'HF13',
    acs: ['AC-SETUP.INSTALL-01'],
    route: INSTALL,
    arrange: (mock) => installMock(failedInstall('E_CHECKSUM_MISMATCH', 'What was downloaded is not what was expected', 'The checksum of the file differs from the pinned one.', 'The file was removed.', 'failed'))(mock),
    card: {
      title: 'The downloaded file is damaged',
      body: 'It does not match its published checksum. It was deleted and will be downloaded again once.',
      buttons: ['Retry', 'Copy report'],
    },
  },
  {
    id: 'S32',
    slug: 'interrupted',
    host: 'HF13',
    acs: ['AC-SETUP.INSTALL-01'],
    route: INSTALL,
    arrange: (mock) =>
      installMock(
        installState({
          status: 'interrupted',
          pid: null,
          components: [installPart('core', 'Ligandry core'), installPart('autodock-gpu', 'AutoDock-GPU'), installPart('gnina', 'GNINA', { status: 'not_attempted', duration_s: null })],
        }),
      )(mock),
    card: { title: 'Setup was interrupted while installing GNINA.', buttons: ['Resume', 'Clean up'] },
    effects: [
      {
        name: 'Resume skips what is finished; Clean up removes partial directories',
        run: async ({ mock, card }) => {
          await card.getByRole('button', { name: 'Resume', exact: true }).click();
          await expect.poll(() => mock.find('POST', /\/resume$/).length).toBe(1);
          await card.getByRole('button', { name: 'Clean up', exact: true }).click();
          await expect.poll(() => mock.find('POST', /\/cleanup$/).length).toBe(1);
        },
      },
    ],
  },
  {
    id: 'S33',
    slug: 'another-install-running',
    host: 'HF13',
    acs: ['AC-SETUP.REVIEW-01'],
    route: '/setup/review',
    arrange: (mock) => {
      mock.start = () =>
        fail(409, 'E_LOCKED', 'Another installation is running', {
          subject: { kind: 'install', id: 'inst-01' },
          // The server says how long ago it started, counted on its one clock (the page no longer subtracts a timestamp from the browser's, N078).
          cause: 'It started 12 min ago from the terminal.',
          current: installState({ source: 'terminal', started_at: new Date(Date.now() - 12 * 60_000).toISOString() }),
        });
      mock.install = installState();
    },
    cardSelector: 'section[data-state-id="S33"]',
    check: async ({ page, mock }) => {
      await page.getByRole('button', { name: /Install \d+ parts?/ }).click();
      const card = page.locator('section[data-state-id="S33"]');
      await expect(card.getByRole('heading', { name: 'Another installation is running', exact: true })).toBeVisible();
      await expect(card.getByText('It started 12 min ago from the terminal.', { exact: true })).toBeVisible();
      // The plan hash travels with Install: the plan shown is the plan executed (AC-SETUP.REVIEW-01).
      expect(mock.find('POST', '/api/install').at(-1)?.body).toMatchObject({ plan_hash: 'planhash-a3f9c2', source: 'browser' });
      await card.getByRole('button', { name: 'Watch it', exact: true }).click();
      await expect(page).toHaveURL(/\/setup\/install\/inst-01$/);
    },
    effects: [
      {
        name: 'a lock whose process is gone reads as a previous installation that stopped, with Clear it and Resume',
        arrange: (mock) => {
          mock.start = () => fail(409, 'E_LOCKED', 'Another installation is running', { subject: { kind: 'install', id: 'inst-01' }, current: installState({ status: 'interrupted', pid: null }) });
        },
        run: async ({ page, mock }) => {
          await page.getByRole('button', { name: /Install \d+ parts?/ }).click();
          const card = page.locator('section[data-state-id="S33"]');
          await expect(card.getByRole('heading', { name: 'A previous installation stopped without finishing.', exact: true })).toBeVisible();
          await expect(card.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
          await card.getByRole('button', { name: 'Clear it', exact: true }).click();
          await expect.poll(() => mock.find('POST', /\/cleanup$/).length).toBe(1);
        },
      },
    ],
  },
  {
    id: 'S35',
    slug: 'installed-but-not-working',
    host: 'HF06',
    acs: ['AC-SETUP.TEST-01'],
    route: '/setup/test',
    arrange: (mock) => {
      const failing = smoke({ status: 'failed', title: 'Docked a test molecule', detail: 'GNINA could not start.', decoded: { code: 'E_LIB_MISSING', library: 'libcudnn.so.9', need: null, have: null }, log_tail: ['gnina: error while loading shared libraries: libcudnn.so.9'] });
      const report: DoctorReport = {
        job_id: 'job-doctor',
        at: new Date().toISOString(),
        seconds: 6,
        worst: 'fix',
        raw: {},
        support_report: 'Ligandry support report',
        rows: [
          { id: 'autodock-gpu', group: 'engine', status: 'ok', title: 'AutoDock-GPU', detail: 'docked a test molecule in 0.8 s', fixes: [], smoke_test: smoke(), preflight: null },
          { id: 'gnina', group: 'engine', status: 'fix', title: 'GNINA', detail: 'cannot start: missing library libcudnn.so.9, provided by "GPU libraries (cuda-dnn)"', fixes: [{ id: 'repair', label: 'Repair', kind: 'install', component: 'cuda-dnn' }], smoke_test: failing, preflight: null },
        ],
      };
      mock.doctor = report;
    },
    cardSelector: '[data-test-row="gnina"]',
    check: async ({ page }) => {
      const gnina = page.locator('[data-test-row="gnina"]');
      await expect(gnina).toHaveAttribute('data-status', 'failed');
      // Never Installed: the chip says what is true, with the decoded reason and the test that ran (AC-SETUP.TEST-01).
      await expect(gnina.getByText('Installed but not working', { exact: true })).toBeVisible();
      await expect(gnina.getByText('cannot start: missing library libcudnn.so.9, provided by "GPU libraries (cuda-dnn)"')).toBeVisible();
      await expect(gnina.getByText('Test: Docked a test molecule')).toBeVisible();
      await expect(gnina.getByRole('link', { name: 'Repair' })).toBeVisible();
      await expect(page.locator('[data-test-row="autodock-gpu"]').getByText('Works', { exact: true })).toBeVisible();
    },
    effects: [
      {
        name: 'Repair goes to the part in Engines, where the preview is',
        run: async ({ page }) => {
          await page.locator('[data-test-row="gnina"]').getByRole('link', { name: 'Repair' }).click();
          await expect(page).toHaveURL(/\/engines\/gnina$/);
        },
      },
    ],
  },
  {
    id: 'S38',
    slug: 'server-unreachable',
    host: 'HF13',
    acs: ['AC-SETUP.INSTALL-01'],
    route: INSTALL,
    arrange: (mock) => installMock(installState())(mock),
    check: async ({ page, mock }) => {
      await expect(page.locator('[data-install-component="autogrid4"]')).toBeVisible();
      // The server goes away: the page keeps what it knows and says the install keeps running.
      mock.on('GET', /\/api\/install\/inst-01$/, () => ({ abort: true }));
      const port = new URL(page.url()).port;
      await expect(page.locator('section[data-state-id="S38"]').getByRole('heading', { name: `Lost connection to Ligandry at 127.0.0.1:${port}. An installation in progress keeps running. Run ligandry open to reopen this page.`, exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[data-install-component="autogrid4"]')).toBeVisible();
    },
  },
  {
    id: 'S42',
    slug: 'machine-changed',
    host: 'HF13',
    acs: ['AC-ENGINES-01'],
    route: '/engines',
    arrange: (mock) => {
      mock.components = mock.components.map((c) => (c.id === 'autodock-gpu' ? { ...c, installed: true, state: 'needs_rebuild' as const } : c));
      mock.systemPatch = (s) => ({ ...s, machine_changed: { changed: ['gpus'], text: 'AutoDock-GPU was built for an RTX 5070 but this computer now has an RTX 4060.' } });
    },
    cardSelector: '[data-component-card="autodock-gpu"]',
    check: async ({ card }) => {
      await expect(card.getByText('Needs rebuild', { exact: true })).toBeVisible();
      await expect(card.getByText('AutoDock-GPU was built for an RTX 5070 but this computer now has an RTX 4060.')).toBeVisible();
      await expect(card.getByRole('button', { name: 'Rebuild for this computer', exact: true })).toBeVisible();
    },
    effects: [
      {
        name: 'Rebuild for this computer shows what runs again, then rebuilds; nothing happens silently',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Rebuild for this computer', exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Rebuild AutoDock-GPU for this computer' });
          await expect(dialog.getByText('Your screens, molecule sets and maps are not touched.')).toBeVisible();
          expect(mock.find('POST', /repair$/).map((c) => c.body)).toEqual([{ mode: 'rebuild', preview: true }]);
          await dialog.getByRole('button', { name: 'Rebuild AutoDock-GPU', exact: true }).click();
          await expect.poll(() => mock.find('POST', /repair$/).map((c) => c.body)).toEqual([{ mode: 'rebuild', preview: true }, { mode: 'rebuild' }]);
        },
      },
    ],
  },
  {
    id: 'S47',
    slug: 'disk-fills',
    host: 'HF13',
    acs: ['AC-SETUP.INSTALL-01'],
    route: INSTALL,
    arrange: (mock) => {
      installMock(
        installState({
          status: 'paused',
          components: [
            installPart('core', 'Ligandry core'),
            installPart('gnina', 'GNINA', { status: 'paused', duration_s: null, error: error('E_DISK_FULL', 'Your disk is full', 'Installing GNINA needs 4.0 GB and 0.4 GB is free.', 'The installation is paused. Finished parts are kept.') }),
          ],
        }),
      )(mock);
      mock.statusPatch = (s) => ({ ...s, disk: { data_free_bytes: 400 * MB, data_total_bytes: 500 * GB, prefix_free_bytes: 400 * MB, warning: null } });
    },
    card: {
      title: 'Your disk is full',
      body: 'Free some space, then continue. Finished parts are kept.',
      buttons: ['Continue', 'Stop'],
    },
    check: async ({ page }) => {
      // The meter is live: the free space of the drive that filled up, as the status poll reads it.
      await expect(page.locator('[data-disk-meter]')).toContainText(/400\s*MB.*free/);
    },
    effects: [
      {
        name: 'Continue resumes, and Stop asks what is kept before it stops anything',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Continue', exact: true }).click();
          await expect.poll(() => mock.find('POST', /\/resume$/).length).toBe(1);
          await card.getByRole('button', { name: 'Stop', exact: true }).click();
          await expect(page.getByRole('dialog').getByRole('heading', { name: 'Stop installing?' })).toBeVisible();
          expect(mock.find('POST', /\/cancel$/)).toHaveLength(0);
        },
      },
    ],
  },
];
