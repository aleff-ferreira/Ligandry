// The wizard end to end (UX_SPEC 3.6): the goal cards and the checklist of Choose, the plan of Review, the keyboard-only
// run, the tests and the Done screen. Each test names the acceptance criterion it proves.
import { expect, test } from '@playwright/test';
import { signIn } from '../helpers';
import { baseChecks, component, componentsDocs, GB, installPart, installState, MB, planComponent, planDoc, planFollowing, preflightDoc, profile, profilesDoc, smoke, withRow } from './support/docs';
import type { DoctorReport, InstallPlan } from './support/docs';
import { MockApi } from './support/mock';

/** A plan in which GNINA pulls the GPU libraries in with it: the server resolves it, the page shows it. */
function gninaPlan(): (body: Record<string, unknown>) => InstallPlan {
  const base = planFollowing('HF01');
  return (body) => {
    const plan = base(body);
    const withIds = (body.with as string[] | undefined) ?? [];
    const without = (body.without as string[] | undefined) ?? [];
    if (!withIds.includes('gnina') || without.includes('gnina')) return plan;
    const extra = [
      planComponent('gnina', 'GNINA', 'Docks and re-scores with a neural network.', 1.96 * GB, { index: 5 }),
      planComponent('cuda-dnn', 'GPU libraries (cuda-dnn)', 'The full set of GPU libraries GNINA needs.', 2.3 * GB, { index: 6, included_because: ['gnina'] }),
    ].filter((c) => !without.includes(c.id));
    return { ...plan, components: [...plan.components, ...extra] };
  };
}

test.describe('SETUP.CHOOSE', () => {
  test('AC-SETUP.CHOOSE-02 ticking GNINA ticks and labels the GPU libraries; unticking offers to remove them', async ({ page }) => {
    const mock = new MockApi('HF01');
    mock.plan = gninaPlan();
    await mock.attach(page);
    await signIn(page, '/setup/choose', { host: 'HF01', state: 'fresh' });
    await page.getByRole('button', { name: 'Customise components', exact: true }).click();
    const gnina = page.locator('[data-component="gnina"]');
    const libs = page.locator('[data-component="cuda-dnn"]');
    await expect(gnina.getByRole('checkbox', { name: 'GNINA', exact: true })).not.toBeChecked();
    await gnina.getByRole('checkbox', { name: 'GNINA', exact: true }).click();
    // The plan is the server's: the libraries come back ticked, and the row says why.
    await expect(libs.getByRole('checkbox')).toBeChecked();
    await expect(libs.locator('[data-added-because]')).toHaveText('Added because GNINA cannot start without it');
    await expect(libs.getByText('GNINA needs it. Untick GNINA first.')).toBeVisible();
    await gnina.getByRole('checkbox', { name: 'GNINA', exact: true }).click();
    const offer = page.locator('[data-offer="gnina"]');
    await expect(offer.getByText('Also remove the GPU libraries? Nothing else needs them.')).toBeVisible();
    await offer.getByRole('button', { name: 'Also remove', exact: true }).click();
    await expect.poll(() => (mock.find('POST', '/api/install/plan').at(-1)?.body as { without: string[] }).without).toEqual(expect.arrayContaining(['gnina', 'cuda-dnn']));
  });

  test('AC-SETUP.CHOOSE-04 every size shown has two numbers: what to download and what it takes on disk', async ({ page }) => {
    const mock = new MockApi('HF01');
    await mock.attach(page);
    await signIn(page, '/setup/choose', { host: 'HF01', state: 'fresh' });
    for (const id of ['starter', 'gnina', 'example_only']) await expect(page.locator(`[data-card-size="${id}"]`)).toHaveText(/to download – .* on disk/);
    await page.getByRole('button', { name: 'Customise components', exact: true }).click();
    const sizes = page.locator('[data-sizes]');
    const n = await sizes.count();
    expect(n).toBeGreaterThan(5);
    for (let i = 0; i < n; i += 1) await expect(sizes.nth(i)).toHaveText(/^Download .*, on disk .*$/);
  });

  test('the Starter is preselected, the goals are one radio group, and a goal the computer cannot run says why', async ({ page }) => {
    const mock = new MockApi('HF01');
    mock.profiles = profilesDoc({
      profiles: [...profilesDoc().profiles, profile({ id: 'dynamicbind', title: 'Flexible-protein docking (DynamicBind)', body: 'DynamicBind moves the protein.', available: false, reason: 'The PyTorch build of this engine has no kernels for a Blackwell card.', verified: false, state_id: null })],
    });
    await mock.attach(page);
    await signIn(page, '/setup/choose', { host: 'HF01', state: 'fresh' });
    await expect(page.getByRole('radio', { name: /Start docking on this computer/ })).toBeChecked();
    await expect(page.getByText('Recommended', { exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: /DynamicBind/ })).toBeDisabled();
    await expect(page.getByText('The PyTorch build of this engine has no kernels for a Blackwell card.')).toBeVisible();
    await expect(page.getByRole('radio', { name: /Use another computer for the heavy parts/ })).toBeDisabled();
    await expect(page.getByText('Coming later')).toBeVisible();
    // The cards are a radio group: the arrow keys move, Space selects (3.6), and the plan request follows.
    await page.getByRole('radio', { name: /Start docking on this computer/ }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('radio', { name: /Add AI re-scoring/ })).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByRole('radio', { name: /Add AI re-scoring/ })).toBeChecked();
    await expect.poll(() => (mock.find('POST', '/api/install/plan').at(-1)?.body as { profile: string }).profile).toBe('gnina');
  });

  test('the list is never empty, and an error says what happened with Try again and Open Doctor', async ({ page }) => {
    const mock = new MockApi('HF01');
    mock.on('GET', /\/api\/profiles$/, () => ({ status: 500, body: { detail: 'x', error: { code: 'E_INTERNAL', severity: 'failure', title: 'Something unexpected happened', cause: null, effect: null, fixes: [], raw: null, subject: null } } }));
    await mock.attach(page);
    await signIn(page, '/setup/choose', { host: 'HF01', state: 'fresh' });
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Doctor', exact: true })).toBeVisible();
  });
});

test.describe('SETUP.REVIEW', () => {
  test('AC-SETUP.REVIEW-02 Sites contacted and Will not touch are always there, with each site named on click', async ({ page }) => {
    const mock = new MockApi('HF01');
    await mock.attach(page);
    await signIn(page, '/setup/review', { host: 'HF01', state: 'fresh' });
    const sites = page.locator('[data-sites]');
    await expect(sites.getByRole('heading', { name: 'Sites contacted' })).toBeVisible();
    await expect(sites).toContainText('github.com, pypi.org, conda.anaconda.org');
    await sites.getByRole('button', { name: 'Why each', exact: true }).click();
    await expect(sites.getByText('The program files of the engines')).toBeVisible();
    const wnt = page.locator('[data-will-not-touch]');
    await expect(wnt.getByRole('heading', { name: 'Will not touch' })).toBeVisible();
    await expect(wnt.getByText('Never uses sudo.')).toBeVisible();
  });

  test('the plan is the whole plan: parts, steps with sizes and a evidence chip, the build facts and the free space after', async ({ page }) => {
    const mock = new MockApi('HF02');
    mock.plan = planDoc(
      {
        components: planDoc({}, 'HF02').components.map((c) =>
          c.id === 'autodock-gpu'
            ? {
                ...c,
                hardware_bound: { targets: 'your RTX 5070 (sm_120)', facts: ['It takes a while and has no percentage.', 'It runs only on this GPU generation.', 'It must not be copied to another computer.', 'The 1.5 GB build environment stays because the program links to it.'] },
                steps: [{ ...c.steps[0]!, title: 'Compile for your GPU', type: 'run' as const, indeterminate: true, command: ['make', 'DEVICE=CUDA', 'TARGETS=120'] }, c.steps[1]!],
              }
            : c,
        ),
      },
      'HF02',
    );
    await mock.attach(page);
    await signIn(page, '/setup/review', { host: 'HF02', state: 'fresh' });
    // Each number opens its provenance, so the sentence is read through the buttons that hold the numbers.
    await expect(page.locator('[data-summary]')).toContainText(/2\.2\s*GB.*to download.*2\.5\s*GB.*on disk.*3\.1\s*GB.*while installing.*about.*at your speed/s);
    const gpu = page.locator('[data-plan-component="autodock-gpu"]');
    await expect(gpu.locator('[data-hardware-bound]')).toContainText('It runs only on this GPU generation.');
    await gpu.getByRole('button', { name: 'Show the steps', exact: true }).click();
    await expect(gpu.locator('[data-steps]')).toContainText('Compile for your GPU');
    await expect(gpu.locator('[data-steps]')).toContainText('This step has no percentage');
    await expect(gpu.locator('[data-steps]')).toContainText('make DEVICE=CUDA TARGETS=120');
    await expect(page.locator('[data-free-after]')).toContainText('Free after install:');
    // WSL: the app-menu box is hidden, and the command link box is ticked.
    await expect(page.getByRole('checkbox', { name: 'Add a ligandry command in ~/.local/bin (a link; nothing else)' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Add Ligandry to the app menu' })).toHaveCount(0);
  });

  test('AC-SETUP.REVIEW-01 Install posts the plan hash, and the controls have the labels of the specification', async ({ page }) => {
    const mock = new MockApi('HF01');
    await mock.attach(page);
    await signIn(page, '/setup/review', { host: 'HF01', state: 'fresh' });
    await expect(page.getByRole('checkbox', { name: 'Add Ligandry to the app menu' })).not.toBeChecked();
    for (const name of ['Install 4 parts', 'Change choices', 'Copy as command', 'Save as components.lock']) await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Copy as command', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('ligandry install --profile starter');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as components.lock', exact: true }).click()]);
    expect(download.suggestedFilename()).toBe('components.lock');
    await page.getByRole('button', { name: 'Install 4 parts', exact: true }).click();
    await expect(page).toHaveURL(/\/setup\/install\/inst-01$/);
    expect(mock.find('POST', '/api/install').at(-1)?.body).toEqual({ plan_hash: 'planhash-a3f9c2', source: 'browser' });
  });

  test('a plan that changed since the person looked says so, with what changed, before Install is available again', async ({ page }) => {
    const mock = new MockApi('HF01');
    const fresh = planDoc({ plan_hash: 'planhash-new' }, 'HF01');
    fresh.components = fresh.components.filter((c) => c.id !== 'autogrid4');
    fresh.totals = { ...fresh.totals, download_bytes: 2.1 * GB };
    mock.start = () => ({ status: 409, body: { detail: 'The plan changed', error: { code: 'PLAN_STALE', severity: 'blocker', title: 'The plan changed since you looked', cause: null, effect: null, fixes: [], raw: null, subject: null }, current: fresh } });
    await mock.attach(page);
    await signIn(page, '/setup/review', { host: 'HF01', state: 'fresh' });
    await page.getByRole('button', { name: 'Install 4 parts', exact: true }).click();
    const banner = page.locator('[data-banner]').filter({ hasText: 'The plan changed since you looked' });
    await expect(banner).toBeVisible();
    await expect(banner.locator('[data-stale-diff]')).toContainText('No longer in the plan: Scoring maps');
    await expect(banner.locator('[data-stale-diff]')).toContainText('Download: 2.2 GB before, 2.1 GB now');
    await expect(page.getByRole('button', { name: /Install \d+ parts?/ })).toBeDisabled();
    await expect(page.getByText('Look at what changed, then press Review the new plan.')).toBeVisible();
    await banner.getByRole('button', { name: 'Review the new plan', exact: true }).click();
    await expect(page.getByRole('button', { name: /Install \d+ parts?/ })).toBeEnabled();
  });
});

test.describe('keyboard only (UX_SPEC 2.7, 9.1)', () => {
  test('Ctrl+Enter goes on, Alt+Left goes back, and the whole journey needs no mouse', async ({ page }) => {
    const mock = new MockApi('HF01');
    await mock.attach(page);
    await signIn(page, '/setup/check', { host: 'HF01', state: 'fresh' });
    await expect(page.locator('[data-verdict]')).toBeVisible();
    await page.keyboard.press('Control+Enter');
    await expect(page).toHaveURL(/\/setup\/choose/);
    await expect(page.locator('[data-totals]')).toBeVisible();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page).toHaveURL(/\/setup\/check/);
    await expect(page.locator('[data-verdict]')).toBeVisible();
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page).toHaveURL(/\/setup\/choose/);
    await expect(page.locator('[data-totals]')).toBeVisible();
    await page.keyboard.press('Control+Enter');
    await expect(page).toHaveURL(/\/setup\/review/);
    await expect(page.locator('[data-review-plan]')).toBeVisible();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page).toHaveURL(/\/setup\/choose/);
    await expect(page.locator('[data-totals]')).toBeVisible();
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('[data-review-plan]')).toBeVisible();
    await page.keyboard.press('Control+Enter');
    await expect(page).toHaveURL(/\/setup\/install\/inst-01$/);
    expect(mock.find('POST', '/api/install')).toHaveLength(1);
  });

  test('every control of the Check is reachable with Tab and shows a focus ring', async ({ page }) => {
    const mock = new MockApi('HF01');
    await mock.attach(page);
    await signIn(page, '/setup/check', { host: 'HF01', state: 'fresh' });
    await expect(page.locator('[data-verdict]')).toBeVisible();
    const seen = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        // Past the last control the focus leaves the page (the body or the scroll region): the walk is over.
        if (!el || el === document.body || el.tagName === 'MAIN') return null;
        const style = getComputedStyle(el);
        return `${el.textContent?.trim().slice(0, 40) ?? ''}|${style.outlineStyle !== 'none' || style.boxShadow !== 'none'}`;
      });
      if (label === null) break;
      seen.add(label);
    }
    const text = [...seen].join('\n');
    for (const name of ['Change', 'Why?', 'Show details', 'Check again', 'Continue']) expect(text, name).toContain(name);
    expect([...seen].filter((x) => x.endsWith('|false')), 'controls with no focus ring').toEqual([]);
  });
});

test.describe('SETUP.TEST and SETUP.DONE', () => {
  test('the tests run on arrival and a part that works says so on its row, naming the test that ran', async ({ page }) => {
    const mock = new MockApi('HF01');
    const report: DoctorReport = {
      job_id: 'job-doctor',
      at: new Date().toISOString(),
      seconds: 4,
      worst: 'ok',
      raw: {},
      support_report: 'Ligandry support report',
      rows: [
        { id: 'prep', group: 'prep', status: 'ok', title: 'Preparation tools', detail: 'Prepared benzene and benznidazole (5 free bonds).', fixes: [], smoke_test: smoke({ title: 'Prepared two test molecules' }), preflight: null },
        { id: 'autodock-gpu', group: 'engine', status: 'ok', title: 'AutoDock-GPU', detail: 'Docked a test molecule in 0.8 s on your RTX 5070.', fixes: [], smoke_test: smoke(), preflight: null },
      ],
    };
    mock.doctor = report;
    await mock.attach(page);
    await signIn(page, '/setup/test', { host: 'HF01', state: 'fresh' });
    await expect(page.locator('[data-test-row="autodock-gpu"]')).toContainText('Docked a test molecule in 0.8 s on your RTX 5070.');
    await expect(page.locator('[data-test-row="autodock-gpu"]')).toContainText('Test: Docked a test molecule');
    await expect(page.locator('[data-test-row="prep"]').getByText('Works', { exact: true })).toBeVisible();
    expect(mock.find('POST', '/api/doctor')).toHaveLength(1);
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click();
    await expect(page).toHaveURL(/\/setup\/done$/);
  });

  test('AC-SETUP.DONE-01 the page lists exactly the files and links the install created, and nothing else', async ({ page }) => {
    const mock = new MockApi('HF01');
    mock.components = componentsDocs().map((c) => (['core', 'rdkit-meeko', 'autogrid4', 'autodock-gpu', 'sample-data', 'cuda-core'].includes(c.id) ? { ...c, installed: true, state: 'installed' as const } : c));
    await page.addInitScript(() => {
      window.sessionStorage.setItem(
        'ligandry.setup.record',
        JSON.stringify({ planned: ['core', 'rdkit-meeko', 'autogrid4', 'autodock-gpu', 'sample-data'], options: { link_command: true, app_menu: false, use_own_micromamba: true }, prefix: '~/.ligandry', install_id: 'inst-01', result: 'success', installed: [], failed: [], log_path: '~/.ligandry/logs/install-inst-01.log', lock_path: '~/.ligandry/components.lock', command: 'ligandry install --profile starter' }),
      );
    });
    await mock.attach(page);
    await signIn(page, '/setup/done', { host: 'HF01', state: 'fresh' });
    await expect(page.getByRole('status').filter({ hasText: '5 of 5 ready' })).toBeVisible();
    const created = page.locator('[data-created]');
    await expect(created.locator('[data-created-item]')).toHaveText([
      'Install folder: ~/.ligandry',
      'The ligandry command: ~/.local/bin/ligandry',
      'Install log: ~/.ligandry/logs/install-inst-01.log',
      'components.lock, which reproduces this installation: ~/.ligandry/components.lock',
    ]);
    await expect(created.getByText('Nothing else was created.')).toBeVisible();
    // The primary button has focus on load, and Enter runs the Example.
    await expect(page.getByRole('button', { name: 'Run the Example screen', exact: true })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Start my own screen', exact: true })).toBeVisible();
  });

  test('a partial outcome says so truthfully and names the part with a way to fix it', async ({ page }) => {
    const mock = new MockApi('HF01');
    mock.components = componentsDocs().map((c) => (['core', 'rdkit-meeko', 'autogrid4', 'autodock-gpu', 'sample-data', 'cuda-core'].includes(c.id) ? { ...c, installed: true, state: 'installed' as const } : c.id === 'gnina' ? { ...c, installed: false, state: 'not_installed' as const } : c));
    await page.addInitScript(() => {
      window.sessionStorage.setItem('ligandry.setup.record', JSON.stringify({ planned: ['autodock-gpu', 'gnina'], options: null, prefix: '~/.ligandry', install_id: null, result: 'partial', installed: [], failed: [], log_path: null, lock_path: null, command: null }));
    });
    await mock.attach(page);
    await signIn(page, '/setup/done', { host: 'HF01', state: 'fresh' });
    await expect(page.getByRole('status').filter({ hasText: '1 of 2 ready. GNINA could not be installed. You can already dock with AutoDock-GPU.' })).toBeVisible();
    await expect(page.locator('[data-not-ready]').getByRole('link', { name: 'Fix it in Engines' })).toBeVisible();
  });
});

void installPart;
void installState;
void MB;
void component;
void baseChecks;
void preflightDoc;
void withRow;
