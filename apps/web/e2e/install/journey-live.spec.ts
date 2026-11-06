// SETUP.INSTALL while it is live and the Setup screens on a narrow window (UX_SPEC 3.6 Install, 3.9, 9.1, 9.2, 10.6): lines
// that arrive on the event stream, the one part that pauses for an administrator while the others go on, the polite and
// the urgent announcements, the move to the tests after a success that was watched, the text of a stop in progress, the
// reduced-motion twin of every moving thing, and the screens at 360 px with no horizontal scroll.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signIn, type HostFixture } from '../helpers';
import { baseChecks, finishedInstall, installPart, installState, MB, planFollowing, preflightDoc, stepProgress, systemStep, withRow } from './support/docs';
import { doctorReport, engineMock } from './support/fixtures';
import { END_OF_STREAM, MockApi } from './support/mock';
import { NARROW, sidewaysTrouble } from './support/reflow';
import { expectNoIds } from './support/state-spec';

/** Frames of the install stream (API_CONTRACT 1.6 and 11.1) followed by `end`: nothing is left to replay. */
function frames(events: Record<string, unknown>[]): string {
  const body = events
    .map((event, i) => {
      const seq = 13 + i;
      const data = { seq, epoch: 1, v: 2, scope: 'install', install_id: 'inst-01', ts: new Date().toISOString(), ...event };
      return `id: 1.${seq}\nevent: ${String(event.type)}\ndata: ${JSON.stringify(data)}\n\n`;
    })
    .join('');
  return body + END_OF_STREAM;
}

const error = (code: string, title: string, cause: string, effect: string) => ({ code, severity: 'failure' as const, title, cause, effect, fixes: [], raw: null, subject: null });

/** A build that has no percentage: the step the page must never invent one for. */
const building = (over = {}) =>
  installState({
    components: [
      installPart('core', 'Ligandry core'),
      installPart('autodock-gpu', 'AutoDock-GPU', {
        status: 'running',
        duration_s: null,
        steps: [{ index: 0, title: 'Build AutoDock-GPU for your GPU', status: 'running', phase: 'compiling', started_at: null, finished_at: null, duration_s: null, progress: stepProgress({ indeterminate: true, elapsed_s: 200, lines: 412, last_line: '[ 48%] Building CUDA object src/kernels.cu.o' }) }],
      }),
      installPart('sample-data', 'Example data', { status: 'waiting', duration_s: null }),
    ],
    progress: { fraction: null, indeterminate: true, eta_s: null, label: 'Building', weighted_by: 'bytes_and_duration' },
    ...over,
  });

/** One part waits for an administrator, another keeps downloading, the rest wait their turn (3.9, S02 during an install). */
const pausedForAdmin = () =>
  installState({
    status: 'needs_input',
    components: [
      installPart('core', 'Ligandry core'),
      installPart('autodock-gpu', 'AutoDock-GPU', { status: 'paused', duration_s: null }),
      installPart('rdkit-meeko', 'Molecule preparation', {
        status: 'running',
        duration_s: null,
        steps: [{ index: 0, title: 'Download Molecule preparation', status: 'running', phase: 'downloading', started_at: null, finished_at: null, duration_s: null, progress: stepProgress({ bytes_done: 40 * MB, bytes_total: 90 * MB, rate_bps: 6 * MB, eta_s: 8 }) }],
      }),
      installPart('sample-data', 'Example data', { status: 'waiting', duration_s: null }),
    ],
    needs_input: systemStep(),
    progress: { fraction: 0.4, indeterminate: false, eta_s: 120, label: 'Installing Molecule preparation', weighted_by: 'bytes_and_duration' },
  });

test.describe('SETUP.INSTALL live', () => {
  test('AC-SETUP.INSTALL-05 lines that arrive on the stream are redacted before they are shown, and the running command is named', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = building();
    mock.log = ['Resolving github.com'];
    mock.on('GET', /\/api\/install\/[^/]+\/events$/, () => ({
      sse: frames([
        {
          type: 'step.started',
          component: 'autodock-gpu',
          step: 0,
          count: 1,
          step_type: 'build',
          title: 'Build AutoDock-GPU for your GPU',
          why: 'It is built for your graphics card.',
          command: ['make', '-j8', 'DEVICE=GPU', '--proxy', 'http://alice:hunter2@proxy.example:3128'],
          phases: ['compiling'],
          indeterminate: true,
          est_seconds: null,
          evidence: 'estimate',
        },
        { type: 'step.log', component: 'autodock-gpu', step: 0, stream: 'stdout', offset: 1, lines: ['[ 12%] Building CUDA object src/kernels.cu.o', 'GET https://github.com with Authorization: Bearer abcdef0123456789abcdef'] },
        { type: 'step.log', component: 'autodock-gpu', step: 0, stream: 'stderr', offset: 3, lines: ['warning: libcudart.so.12 is older than the driver supports'] },
      ]),
    }));
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await expect(page.locator('[data-install-component="autodock-gpu"]')).toBeVisible();
    await page.keyboard.press('l');
    const drawer = page.getByRole('dialog', { name: 'Install log' });
    await expect(drawer).toBeVisible();
    const log = drawer.getByRole('log');
    // The history from the file and the lines that came live are one list, in file order.
    await expect(log).toContainText('Resolving github.com');
    await expect(log).toContainText('Building CUDA object src/kernels.cu.o');
    await expect(log).toContainText('libcudart.so.12 is older than the driver supports');
    await expect(drawer.locator('[data-current-command]')).toHaveText('Current command: make -j8 DEVICE=GPU --proxy http://[redacted]@proxy.example:3128');
    const text = await drawer.innerText();
    for (const secret of ['hunter2', 'abcdef0123456789abcdef']) expect(text).not.toContain(secret);
    expect(text).toContain('[redacted]');
  });

  test('S02 during an install: the part that needs an administrator pauses alone, its card is inline, and the other parts keep going', async ({ page }) => {
    const mock = new MockApi('HF03');
    mock.install = pausedForAdmin();
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF03', state: 'fresh' });
    const part = page.locator('[data-install-component="autodock-gpu"]');
    await expect(part).toContainText('Paused');
    await expect(part.getByText('This part waits for the one-time system step. The other parts continue.')).toBeVisible();
    const card = part.locator('[data-system-step]');
    await expect(card.getByRole('heading', { name: 'One-time system step', level: 3 })).toBeVisible();
    await expect(card.locator('[data-package="git"]')).toContainText('to download source code');
    await expect(card.locator('[data-package="build-essential"]')).toContainText('make and g++, to compile for your GPU');
    await expect(card).toContainText('sudo apt-get install -y --no-install-recommends git build-essential');
    await expect(card.getByText('Needs an administrator')).toBeVisible();
    await expect(card.getByText('Needed by: git, build-essential → AutoDock-GPU')).toBeVisible();
    // Inline, never a modal and never a password field: Ligandry shows the command and never runs it (L10).
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(card.locator('input[type="password"]')).toHaveCount(0);
    expect(mock.writes()).toEqual([]);
    // The others are not held up: the part that is running still shows its download, and the bar still moves.
    await expect(page.locator('[data-install-component="rdkit-meeko"]')).toContainText('Downloading 40 MB of 90 MB');
    await expect(page.getByRole('progressbar', { name: 'Installing' })).toHaveAttribute('aria-valuenow', '40');
  });

  test('S02 during an install: check again asks only the checks the card owns and says what is still missing; leave out names its loss', async ({ page }) => {
    const mock = new MockApi('HF03');
    mock.install = pausedForAdmin();
    mock.recheck = () => preflightDoc(baseChecks('HF03'), { system_step: systemStep({ lines: [{ package: 'git', why: 'to download source code', needed_by: ['autodock-gpu'] }] }) }, 'HF03');
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF03', state: 'fresh' });
    const card = page.locator('[data-install-component="autodock-gpu"] [data-system-step]');
    await card.getByRole('button', { name: 'I ran it - check again', exact: true }).click();
    await expect.poll(() => mock.find('POST', '/api/preflight/recheck').map((c) => c.body)).toEqual([{ check_ids: ['P12'] }]);
    await expect(card.locator('[data-still-missing]')).toHaveText('Not yet: git still not found.');
    await expect(card.locator('[data-leave-out="autodock-gpu"]')).toContainText('you will not be able to prepare molecules or dock on this computer');
    await card.getByRole('button', { name: 'Leave out AutoDock-GPU', exact: true }).click();
    await expect.poll(() => mock.find('POST', /\/skip$/).map((c) => c.body)).toEqual([{ component: 'autodock-gpu' }]);
  });

  test('a part that finishes is announced politely, and a part that fails is announced at once', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = installState();
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await expect(page.locator('[data-install-component="autogrid4"]')).toContainText('Downloading');
    mock.install = installState({
      components: [installPart('core', 'Ligandry core'), installPart('autogrid4', 'Scoring maps'), installPart('autodock-gpu', 'AutoDock-GPU', { status: 'running', duration_s: null }), installPart('sample-data', 'Example data', { status: 'waiting', duration_s: null })],
    });
    await expect(page.locator('[data-live-region="polite"]')).toHaveText('Scoring maps is installed.', { timeout: 10_000 });
    mock.install = installState({
      components: [
        installPart('core', 'Ligandry core'),
        installPart('autogrid4', 'Scoring maps'),
        installPart('autodock-gpu', 'AutoDock-GPU', { status: 'failed', duration_s: 130, error: error('E_BUILD', 'The build failed', 'The compiler stopped.', 'AutoDock-GPU is not installed.') }),
        installPart('sample-data', 'Example data', { status: 'waiting', duration_s: null }),
      ],
    });
    await expect(page.locator('[data-live-region="assertive"]')).toHaveText('AutoDock-GPU could not be installed.', { timeout: 10_000 });
  });

  test('a success that this page watched moves on to the tests by itself; the way there is also a link', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = building();
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await expect(page.locator('[data-install-component="autodock-gpu"]')).toContainText('Compiling');
    mock.install = finishedInstall('success', [installPart('core', 'Ligandry core'), installPart('autodock-gpu', 'AutoDock-GPU'), installPart('sample-data', 'Example data')]);
    await expect(page.getByText('Everything is installed.', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('link', { name: 'Make sure each part works' })).toBeVisible();
    await expect(page).toHaveURL(/\/setup\/test$/, { timeout: 10_000 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });

  test('a stop in progress says so, and the controls that would repeat it are off with the reason as text', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = building({ status: 'cancelling' });
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await expect(page.locator('[data-status-text]')).toHaveText('Stopping after this part...');
    for (const name of ['Pause', 'Stop', 'Cancel after this part']) {
      const button = page.getByRole('button', { name, exact: true });
      await expect(button, `${name} is off`).toBeDisabled();
      await expect(button, `${name} says why`).toHaveAccessibleDescription('Stopping after this part...');
    }
    expect(mock.writes()).toEqual([]);
  });

  test('AC-SETUP.INSTALL-03 the page says the installation keeps running when it is closed; reading it again changes nothing (page half, the process check is the server)', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = building();
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    const margin = page.locator('aside[data-margin]');
    await expect(margin).toContainText('You can close this page. The installation keeps running, and Home shows how far it is.');
    await page.reload();
    await expect(page.locator('[data-install-component="autodock-gpu"]')).toContainText('Compiling');
    expect(mock.writes()).toEqual([]);
  });
});

test.describe('SETUP margin notes', () => {
  for (const [route, text] of [
    ['/setup/check', 'Ligandry looks at this computer first, so it only offers what can run here. Nothing is installed in this step.'],
    ['/setup/choose', 'Pick a goal. Ligandry works out which parts it needs on this computer and adds what they depend on.'],
    ['/setup/review', 'This is the whole plan. Every download, step and site is listed before anything happens.'],
  ] as const) {
    test(`the margin of ${route} says what the step does in one plain sentence`, async ({ page }) => {
      const mock = new MockApi('HF01');
      mock.plan = planFollowing('HF01');
      await mock.attach(page);
      await signIn(page, route, { host: 'HF01', state: 'fresh' });
      const margin = page.locator('aside[data-margin]');
      await expect(margin.getByRole('heading', { name: 'About this step', level: 2 })).toBeVisible();
      await expect(margin).toContainText(text);
    });
  }
});

test.describe('SETUP timing', () => {
  test('AC-SETUP.CHECK-05 the check completes in under 8 seconds on HF01 with a stub network', async ({ page }) => {
    const mock = new MockApi('HF01');
    await mock.attach(page);
    const started = Date.now();
    await signIn(page, '/setup/check', { host: 'HF01', state: 'fresh' });
    await expect(page.locator('[data-verdict]')).toBeVisible();
    expect(Date.now() - started).toBeLessThan(8_000);
  });
});

// ---- 360 px (UX_SPEC 9.2: no horizontal scroll, every control reachable) ---------------------------------------------------------------
interface Screen {
  name: string;
  route: string;
  host: HostFixture;
  state?: 'fresh' | 'ready';
  arrange?: (mock: MockApi) => void;
  /** What is on screen when the page is ready to be judged. */
  ready: (page: Page) => Locator;
  /** Opens what a person opens next: the steps, the details, the log. */
  open?: (page: Page) => Promise<void>;
}

const SCREENS: Screen[] = [
  {
    name: 'Check with a fix and the System step card',
    route: '/setup/check',
    host: 'HF03',
    arrange: (mock) => {
      mock.preflight = preflightDoc(withRow(withRow(baseChecks('HF03'), 'P12', { status: 'fix', detail: 'git and make were not found', state_id: 'S26' }), 'P01', { status: 'note', state_id: 'S40', detail: 'Ubuntu 26.04' }), { system_step: systemStep() }, 'HF03');
    },
    ready: (page) => page.locator('[data-check-group]').first(),
    open: async (page) => {
      await page.getByRole('button', { name: 'Show details', exact: true }).click();
    },
  },
  {
    name: 'Choose with every component listed',
    route: '/setup/choose',
    host: 'HF01',
    ready: (page) => page.getByRole('heading', { name: 'What do you want to do?', level: 1 }),
    open: async (page) => {
      await page.getByRole('button', { name: 'Customise components', exact: true }).click();
      await expect(page.locator('[data-choose-components]')).toBeVisible();
    },
  },
  {
    name: 'Review with the steps open',
    route: '/setup/review',
    host: 'HF03',
    arrange: (mock) => {
      mock.plan = planFollowing('HF03');
    },
    ready: (page) => page.locator('[data-review-plan]'),
    open: async (page) => {
      await page.getByRole('button', { name: 'Show the steps' }).first().click();
    },
  },
  {
    name: 'Install with a build and the log open',
    route: '/setup/install/inst-01',
    host: 'HF02',
    arrange: (mock) => {
      mock.install = building();
      mock.log = ['Resolving github.com', 'warning: libcudart.so.12 is older than the driver supports'];
    },
    ready: (page) => page.locator('[data-install-component="autodock-gpu"]'),
    open: async (page) => {
      await page.getByRole('button', { name: 'Show details (live log, command, copy, save)' }).click();
      await expect(page.getByRole('dialog', { name: 'Install log' })).toBeVisible();
    },
  },
  {
    name: 'Install with a failed part',
    route: '/setup/install/inst-01',
    host: 'HF02',
    arrange: (mock) => {
      mock.install = finishedInstall('partial', [
        installPart('core', 'Ligandry core'),
        installPart('autodock-gpu', 'AutoDock-GPU', { status: 'failed', duration_s: 130, error: error('E_BUILD', 'The build failed', 'The compiler stopped with an error in src/kernels.cu.', 'AutoDock-GPU is not installed. Everything else is.') }),
        installPart('sample-data', 'Example data'),
      ]);
    },
    ready: (page) => page.locator('[data-install-component="autodock-gpu"]'),
  },
  {
    name: 'Engines',
    route: '/engines',
    host: 'HF06',
    state: 'ready',
    arrange: (mock) => {
      const prepared = engineMock();
      mock.components = prepared.components;
      mock.engines = prepared.engines;
    },
    ready: (page) => page.locator('[data-component-card="gnina"]'),
  },
  {
    name: 'An engine',
    route: '/engines/gnina',
    host: 'HF06',
    state: 'ready',
    arrange: (mock) => {
      const prepared = engineMock();
      mock.components = prepared.components;
      mock.engines = prepared.engines;
    },
    ready: (page) => page.locator('[data-detail-limits]'),
  },
  {
    name: 'Doctor with a report',
    route: '/doctor',
    host: 'HF06',
    state: 'ready',
    arrange: (mock) => {
      mock.doctor = doctorReport();
    },
    ready: (page) => page.locator('[data-check]').first(),
  },
];

test.describe('SETUP at 360 px', () => {
  for (const screen of SCREENS) {
    test(`${screen.name} reflows to one column with no sideways scroll and every control inside the window`, async ({ page }) => {
      await page.setViewportSize(NARROW);
      const mock = new MockApi(screen.host);
      screen.arrange?.(mock);
      await mock.attach(page);
      await signIn(page, screen.route, { host: screen.host, state: screen.state ?? 'fresh' });
      await expect(screen.ready(page)).toBeVisible();
      expect(await sidewaysTrouble(page), `${screen.name} as it opens`).toEqual([]);
      await expectNoIds(page);
      if (screen.open) {
        await screen.open(page);
        expect(await sidewaysTrouble(page), `${screen.name} once opened`).toEqual([]);
        await expectNoIds(page);
      }
    });
  }
});

// ---- reduced motion (UX_SPEC 8.8, 13.2: every moving thing has its twin) ---------------------------------------------------------------
async function movingTransforms(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running')
      .flatMap((a) => {
        const effect = a.effect as KeyframeEffect | null;
        const target = effect?.target as Element | null;
        const frames = (effect?.getKeyframes() ?? []) as Record<string, unknown>[];
        const properties = [...new Set(frames.flatMap((f) => Object.keys(f)))].filter((k) => ['transform', 'translate', 'rotate', 'scale'].includes(k));
        return properties.length > 0 ? [`${target?.tagName.toLowerCase() ?? 'unknown'}.${String(target?.getAttribute('class') ?? '').split(' ')[0]} animates ${properties.join(', ')}`] : [];
      }),
  );
}

test.describe('SETUP motion', () => {
  test('under reduced motion nothing on Check, Install, Engines or Doctor moves, and a step without a percentage still says how long @motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const mock = new MockApi('HF06');
    const prepared = engineMock();
    mock.components = prepared.components;
    mock.engines = prepared.engines;
    mock.install = building();
    mock.doctor = doctorReport();
    await mock.attach(page);
    await signIn(page, '/setup/check', { host: 'HF06', state: 'ready' });
    await expect(page.locator('[data-check-group]').first()).toBeVisible();
    expect(await movingTransforms(page), '/setup/check').toEqual([]);

    await page.goto('/setup/install/inst-01');
    const row = page.locator('[data-install-component="autodock-gpu"]');
    await expect(row).toContainText('this step has no percentage');
    await expect(row).toContainText('3 min 20 s so far');
    await expect(page.getByRole('progressbar', { name: 'Installing' })).toHaveAttribute('aria-busy', 'true');
    expect(await movingTransforms(page), '/setup/install').toEqual([]);

    await page.goto('/engines');
    await expect(page.locator('[data-component-card="gnina"]')).toBeVisible();
    expect(await movingTransforms(page), '/engines').toEqual([]);

    await page.goto('/doctor');
    await expect(page.locator('[data-check]').first()).toBeVisible();
    expect(await movingTransforms(page), '/doctor').toEqual([]);
  });
});
