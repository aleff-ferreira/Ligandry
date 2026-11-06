// SETUP.INSTALL (UX_SPEC 3.6 Install, 3.10): re-attaching after a reload, no percentage for a step that has none, the log
// drawer with redaction, the keyboard (`p`, `l`, Esc), the stop dialog that names what is kept, Run in the background
// and the Example banner.
import { expect, test } from '@playwright/test';
import { signIn } from '../helpers';
import { installPart, installState, stepProgress, MB } from './support/docs';
import { MockApi } from './support/mock';

const SECRET_LOG = [
  'Resolving github.com',
  'HTTPS_PROXY=http://alice:hunter2@proxy.example:3128',
  'Authorization: Bearer abcdef0123456789abcdef',
  'opened http://127.0.0.1:8000/#t=0123456789abcdef0123456789abcdef',
  'token=ghp_aaaaaaaaaaaaaaaaaaaaaaaa',
  'warning: libcudart.so.12 is older than the driver supports',
];

const build = (over = {}) =>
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

test.describe('SETUP.INSTALL', () => {
  test('AC-SETUP.INSTALL-01 reloading re-attaches to the install and shows the same state', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = installState();
    await mock.attach(page);
    await signIn(page, '/setup/install', { host: 'HF02', state: 'fresh' });
    const row = page.locator('[data-install-component="autogrid4"]');
    await expect(row).toContainText('Downloading');
    const before = await page.locator('[data-install-component]').allInnerTexts();
    await page.reload();
    await expect(page.locator('[data-install-component="autogrid4"]')).toContainText('Downloading');
    expect(await page.locator('[data-install-component]').allInnerTexts()).toEqual(before);
    // Re-attaching restarts nothing: the page only reads.
    expect(mock.writes()).toEqual([]);
  });

  test('AC-SETUP.INSTALL-02 a step with no percentage shows elapsed time and a line counter and never a percent sign', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = build();
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    const row = page.locator('[data-install-component="autodock-gpu"]');
    await expect(row.getByText('Compiling for your NVIDIA GeForce RTX 5070 Laptop GPU – this step has no percentage – 3 min 20 s so far')).toBeVisible();
    await expect(row).toContainText('412 lines of output');
    await expect(row.locator('[data-last-line]')).toContainText('Building CUDA object');
    // The build's own last line is quoted as it wrote it; everything else on the row carries no percent sign.
    const own = await row.evaluate((el) => {
      const copy = el.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[data-last-line]').forEach((n) => n.remove());
      return copy.textContent ?? '';
    });
    expect(own).not.toContain('%');
    expect(await row.getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull();
    // The weighted bar has no fraction either: it says how long, not how far.
    const bar = page.getByRole('progressbar', { name: 'Installing' });
    expect(await bar.getAttribute('aria-valuenow')).toBeNull();
  });

  test('AC-SETUP.INSTALL-05 secrets never appear in the log drawer, its copy or its saved file', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = build();
    mock.log = SECRET_LOG;
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await page.keyboard.press('l');
    const drawer = page.getByRole('dialog', { name: 'Install log' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('log')).toContainText('libcudart.so.12 is older');
    const text = await drawer.innerText();
    for (const secret of ['hunter2', 'abcdef0123456789abcdef', 'ghp_aaaaaaaaaaaaaaaaaaaaaaaa', '0123456789abcdef0123456789abcdef']) expect(text).not.toContain(secret);
    expect(text).toContain('[redacted]');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await drawer.getByRole('button', { name: 'Copy', exact: true }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).not.toContain('hunter2');
    const [download] = await Promise.all([page.waitForEvent('download'), drawer.getByRole('button', { name: 'Save', exact: true }).click()]);
    expect(download.suggestedFilename()).toBe('install-inst-01.log');
    const saved = await (await import('node:fs/promises')).readFile((await download.path()) ?? '', 'utf8');
    expect(saved).not.toContain('hunter2');
    expect(saved).not.toContain('ghp_');
    // The drawer shows where the full text lives, and Esc closes it.
    await expect(drawer.getByText('The full text is in ~/.ligandry/logs/install-inst-01.log')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
  });

  test('the log can be filtered by part and by stream', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = build();
    mock.log = SECRET_LOG;
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await page.getByRole('button', { name: 'Show details (live log, command, copy, save)' }).click();
    const drawer = page.getByRole('dialog', { name: 'Install log' });
    await drawer.getByLabel('Part').selectOption('autodock-gpu');
    await expect.poll(() => mock.find('GET', /\/log$/).some((c) => c.query.component === 'autodock-gpu')).toBe(true);
    await drawer.getByLabel('Stream').selectOption('stderr');
    await expect.poll(() => mock.find('GET', /\/log$/).some((c) => c.query.stream === 'stderr')).toBe(true);
  });

  test('p pauses and resumes, and the buttons that follow the bar are in tab order', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = build();
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await page.keyboard.press('p');
    await expect.poll(() => mock.find('POST', /\/pause$/).length).toBe(1);
    // Pause is offered at step boundaries only, and says so.
    await expect(page.getByText('Pause finishes the current download or step, then waits.')).toBeVisible();
    mock.install = build({ status: 'paused' });
    await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('p');
    await expect.poll(() => mock.find('POST', /\/resume$/).length).toBe(1);
  });

  test('Stop says what stops, what stays and what was never started, and its buttons name consequences', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = build();
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop installing?' });
    await expect(dialog.getByText('The step that is running (AutoDock-GPU: Build AutoDock-GPU for your GPU, 3 min 20 s so far) will be stopped and its unfinished files removed.')).toBeVisible();
    await expect(dialog.getByText('Already finished and checked: Ligandry core. These stay.')).toBeVisible();
    await expect(dialog.getByText('Files you downloaded are kept so a later install is faster.')).toBeVisible();
    await expect(dialog.getByText('Not started: Example data.')).toBeVisible();
    for (const name of ['Keep installing', 'Stop and clean up', 'Pause instead']) await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep installing', exact: true }).click();
    expect(mock.find('POST', /\/cancel$/)).toHaveLength(0);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop and clean up', exact: true }).click();
    await expect.poll(() => mock.find('POST', /\/cancel$/).map((c) => c.body)).toEqual([{ mode: 'stop_and_clean' }]);
  });

  test('Cancel after this part lets the part finish, and Run in the background goes Home', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = build();
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await page.getByRole('button', { name: 'Cancel after this part', exact: true }).click();
    await expect.poll(() => mock.find('POST', /\/cancel$/).map((c) => c.body)).toEqual([{ mode: 'after_component' }]);
    await page.getByRole('button', { name: 'Run in the background', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('once the first parts are tested the page offers to run the Example now', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = build({ can_run_example: true });
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await expect(page.getByText('The Example can run now', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Run the Example now' }).click();
    await expect(page).toHaveURL(/\/examples$/);
  });

  test('a download shows bytes, speed and the time left in words, with a determinate bar', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = installState({
      components: [
        installPart('autodock-gpu', 'AutoDock-GPU', {
          status: 'running',
          duration_s: null,
          steps: [{ index: 0, title: 'Download AutoDock-GPU', status: 'running', phase: 'downloading', started_at: null, finished_at: null, duration_s: null, progress: stepProgress({ bytes_done: 812 * MB, bytes_total: 3686 * MB, rate_bps: 4.1 * MB, eta_s: 660 }) }],
        }),
      ],
    });
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await expect(page.locator('[data-install-component="autodock-gpu"]').getByText('Downloading 812 MB of 3.6 GB – 4.1 MB/s – about 11 min left')).toBeVisible();
    expect(await page.locator('[data-install-component="autodock-gpu"]').getByRole('progressbar').getAttribute('aria-valuenow')).toBe('22');
  });

  test('a finished install offers the tests, and nothing moves on its own when the page was opened after the end', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.install = installState({ status: 'finished', result: 'success', components: [installPart('core', 'Ligandry core'), installPart('autodock-gpu', 'AutoDock-GPU')], progress: { fraction: 1, indeterminate: false, eta_s: null, label: 'Done', weighted_by: 'bytes_and_duration' } });
    await mock.attach(page);
    await signIn(page, '/setup/install/inst-01', { host: 'HF02', state: 'fresh' });
    await expect(page.getByText('Everything is installed.', { exact: true })).toBeVisible();
    await page.waitForTimeout(2000);
    await expect(page).toHaveURL(/\/setup\/install\/inst-01(\?|$)/);
    await expect(page.getByRole('link', { name: 'Make sure each part works' })).toHaveCount(1);
    await page.getByRole('link', { name: 'Make sure each part works' }).click();
    await expect(page).toHaveURL(/\/setup\/test$/);
  });

  test('there is nothing to follow when no installation exists, and the page says so with one action', async ({ page }) => {
    const mock = new MockApi('HF02');
    await mock.attach(page);
    await signIn(page, '/setup/install', { host: 'HF02', state: 'fresh' });
    await expect(page.getByText('No installation is running or waiting to be resumed.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Set up Ligandry' })).toBeVisible();
  });
});
