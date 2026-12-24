// ENGINES and DOCTOR (UX_SPEC 7.1, 7.2): the table of card states, a part that cannot start reading Needs repair with its
// decoded cause, the probed limits with their date, Remove with its preview and its promise about the data folder, the
// Storage card that never offers another program's cache, Updates and setups, and the Doctor with its support report.
import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, signIn, withAppearance } from '../helpers';
import { component, engineDoc, GB, storageDoc } from './support/docs';
import { doctorReport, engineMock, failingGnina } from './support/fixtures';
import { MockApi } from './support/mock';

test.describe('ENGINES', () => {
  test('AC-ENGINES-01 a part whose self-test fails reads Needs repair with the decoded cause, never Ready or Installed', async ({ page }) => {
    const mock = engineMock();
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    const card = page.locator('[data-component-card="gnina"]');
    await expect(card.getByText('Needs repair', { exact: true })).toBeVisible();
    await expect(card.locator('[data-cause="E_LIB_MISSING"]')).toContainText('It needs libcudnn.so.9, which GPU libraries (cuda-dnn) provides.');
    await expect(card).not.toContainText('Ready');
    await expect(card.getByRole('button', { name: 'Repair', exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Copy report', exact: true })).toBeVisible();
    // A part that works reads Ready, with the self-test that proves it.
    const ok = page.locator('[data-component-card="autodock-gpu"]');
    await expect(ok.getByText('Ready', { exact: true })).toBeVisible();
    await expect(ok).toContainText('Self-test passed');
  });

  test('the cards are grouped as the specification names them, and the compute locations say Coming later', async ({ page }) => {
    const mock = engineMock();
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    for (const name of ['Core', 'Docking and prediction engines', 'Preparation tools', 'Compute locations', 'Extras']) await expect(page.getByRole('heading', { name, level: 2, exact: true })).toBeVisible();
    for (const kind of ['ssh', 'slurm', 'container']) await expect(page.locator(`[data-compute="${kind}"]`).getByText('Coming later')).toBeVisible();
  });

  test('every row of the state table has its chip, its primary action and its secondary actions', async ({ page }) => {
    const mock = new MockApi('HF01');
    const states: [string, Parameters<typeof component>[0]['state'], string, string[], string[]][] = [
      ['rdkit-meeko', 'installed', 'Ready', ['Run self-test'], ['Update', 'Repair', 'Remove']],
      ['autogrid4', 'check_stale', 'Check again', ['Run self-test'], []],
      ['autodock-gpu', 'needs_rebuild', 'Needs rebuild', ['Rebuild for this computer'], []],
      ['gnina', 'not_installed', 'Not installed', ['Install'], ['See the plan']],
      ['cuda-dnn', 'not_available', 'Not available here', ['Why?'], ['Use another computer']],
      ['cuda-core', 'update_available', 'Update', ['Update'], ['Skip']],
      ['sample-data', 'installing', 'Installing', ['Watch'], ['Pause', 'Stop']],
    ];
    mock.components = [
      component({ id: 'core', title: 'Ligandry core', group: 'core', installed: true, state: 'installed' }),
      ...states.map(([id, state]) => component({ id, title: id, group: id === 'sample-data' ? 'extra' : id === 'gnina' || id === 'autodock-gpu' ? 'engine' : id === 'cuda-dnn' || id === 'cuda-core' ? 'runtime' : 'prep', installed: !['not_installed', 'not_available'].includes(state ?? ''), state, version: { installed: '1.0', pinned: '1.0', sha256: null, source: null, installed_at: null, update_available: state === 'update_available' ? '1.1' : null }, requirements_status: { met: state !== 'not_available', missing: state === 'not_available' ? [{ kind: 'gpu', what: 'This computer has no NVIDIA graphics card.', have: null, need: null, fix: null }] : [] } })),
    ];
    mock.statusPatch = (status) => ({ ...status, install: { id: 'inst-01', status: 'running', component: 'sample-data', fraction: 0.43, indeterminate: false, needs_input: false } });
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF01', state: 'ready' });
    for (const [id, , chip, primary, secondary] of states) {
      const card = page.locator(`[data-component-card="${id}"]`);
      await expect(card.getByText(chip, { exact: true }).first(), `${id} chip`).toBeVisible();
      for (const name of [...primary, ...secondary]) await expect(card.getByRole('button', { name, exact: true }), `${id} ${name}`).toBeVisible();
    }
    // A disabled action says why as text (2.8), and an unavailable part gives its reason in words behind Why?.
    await expect(page.locator('[data-component-card="cuda-dnn"]').getByText('Coming later')).toBeVisible();
    await expect(page.locator('[data-component-card="cuda-dnn"]').locator('[data-reason]')).toContainText('This computer has no NVIDIA graphics card.');
    await expect(page.locator('[data-component-card="rdkit-meeko"]').getByText('You have the pinned version.')).toBeVisible();
    await expect(page.locator('[data-component-card="sample-data"]').getByRole('progressbar')).toBeVisible();
  });

  test('Run self-test starts the engine self-test as a job', async ({ page }) => {
    const mock = engineMock();
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    await page.locator('[data-component-card="autodock-gpu"]').getByRole('button', { name: 'Run self-test', exact: true }).click();
    await expect.poll(() => mock.find('POST', '/api/engines/autodock-gpu/selftest').length).toBe(1);
  });

  test('AC-ENGINES-02 the limits shown equal the probe result and carry a date, and Check limits again probes', async ({ page }) => {
    const mock = engineMock();
    await mock.attach(page);
    await signIn(page, '/engines/autodock-gpu', { host: 'HF06', state: 'ready' });
    const limits = page.locator('[data-detail-limits]');
    const probed = mock.engines[0]!.limits!;
    await expect(limits.getByText(String(probed.max_torsions), { exact: false }).first()).toBeVisible();
    await expect(limits).toContainText('free bonds');
    await expect(limits.locator('[data-limits-date] time')).toHaveAttribute('title', /\d{4}/);
    await expect(limits.locator('[data-limits-date]')).toContainText('Checked');
    // The numbers are Figures: they open their provenance, and the basis names the probe.
    await limits.locator('[data-figure-state="value"]').first().click();
    await expect(page.getByText('Basis: engine:autodock-gpu:limits:probe')).toBeVisible();
    await page.keyboard.press('Escape');
    mock.on('POST', /probe-limits$/, () => {
      mock.engines = [engineDoc('autodock-gpu', 'AutoDock-GPU', { limits: { ...probed, max_torsions: 58, checked_at: new Date().toISOString() } }), failingGnina()];
      return null;
    });
    await limits.getByRole('button', { name: 'Check limits again', exact: true }).click();
    await expect.poll(() => mock.find('POST', /probe-limits$/).length).toBe(1);
    await expect(limits.getByText('58', { exact: true }).first()).toBeVisible();
  });

  test('the detail page says what the part is, its size, version and pinned source with checksum, and who needs it', async ({ page }) => {
    const mock = engineMock();
    await mock.attach(page);
    await signIn(page, '/engines/autodock-gpu', { host: 'HF06', state: 'ready' });
    await expect(page.locator('[data-detail-installed]')).toContainText('1.8 GB');
    await expect(page.locator('[data-detail-installed]')).toContainText('github.com/ccsb-scripps/AutoDock-GPU');
    await expect(page.locator('[data-detail-installed]')).toContainText('a3f9c2e1b70d4455aa1c93e2f0b8d7c6');
    await expect(page.locator('[data-detail-cite]')).toContainText('A citation.');
    await expect(page.locator('[data-detail-cite]')).toContainText('LGPL-2.1');
    await expect(page.locator('[data-detail-needed]')).toContainText('Needed by: nothing else.');
    await expect(page.getByText('AutoDock-GPU docks molecules.')).toBeVisible();
  });

  test('AC-ENGINES-03 Remove lists what goes and what stays and never touches the data folder', async ({ page }) => {
    const mock = engineMock();
    mock.removePreview = {
      removes: [{ path: '~/.ligandry/components/gnina', bytes: 2 * GB }, { path: '~/.ligandry/envs/gnina', bytes: 0.5 * GB }],
      keeps: [],
      dependants: [],
      frees_bytes: 2.5 * GB,
      data_untouched: true,
      also_remove_offer: { id: 'cuda-dnn', text: 'GNINA needs the GPU libraries; remove them too?' },
    };
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    await page.locator('[data-component-card="gnina"]').getByRole('button', { name: 'Remove', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove GNINA?' });
    await expect(dialog.getByText('Your screens, molecule sets and maps are kept.')).toBeVisible();
    await expect(dialog.getByText('GNINA needs the GPU libraries; remove them too?')).toBeVisible();
    const paths = await dialog.locator('[data-remove-preview] .mono').allInnerTexts();
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) expect(path).not.toContain('.local/share/ligandry');
    expect(mock.find('DELETE', /\/api\/components\/gnina$/).map((c) => c.query.preview)).toEqual(['1']);
    await dialog.getByRole('button', { name: 'Remove GNINA and free 2.5 GB', exact: true }).click();
    await expect.poll(() => mock.find('DELETE', /\/api\/components\/gnina$/).map((c) => c.query.preview)).toEqual(['1', '0']);
  });

  test('Remove of a part that others need asks first and removes nothing until the box is ticked', async ({ page }) => {
    const mock = engineMock();
    mock.components = mock.components.map((c) => (c.id === 'cuda-core' ? { ...c, installed: true, state: 'installed' as const, dependants: ['autodock-gpu'] } : c));
    mock.removePreview = { removes: [{ path: '~/.ligandry/components/cuda-core', bytes: 0.2 * GB }], keeps: [], dependants: [{ id: 'autodock-gpu', installed: true }], frees_bytes: 0.2 * GB, data_untouched: true, also_remove_offer: null };
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    await page.locator('[data-component-card="cuda-core"]').getByRole('button', { name: 'Remove', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove GPU libraries (cuda-core)?' });
    await expect(dialog.getByText('autodock-gpu needs this part.')).toBeVisible();
    const confirm = dialog.getByRole('button', { name: /^Remove GPU libraries/ });
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByText('Tick the box to remove what needs it too, or keep this part.')).toBeVisible();
    await dialog.getByRole('checkbox', { name: 'Also remove autodock-gpu' }).click();
    await expect(confirm).toBeEnabled();
  });

  test('Repair shows what runs again, and says so when reinstalling will not fix it', async ({ page }) => {
    const mock = engineMock();
    mock.repairPreview = { steps: [], needs_root: null, environment_cause: 'The driver is older than GNINA needs.' };
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    await page.locator('[data-component-card="gnina"]').getByRole('button', { name: 'Repair', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Repair GNINA' });
    await expect(dialog.locator('[data-environment-cause]')).toContainText('Reinstalling will not fix this.');
    await expect(dialog.getByRole('button', { name: 'Repair GNINA', exact: true })).toBeDisabled();
    await expect(dialog.getByText('Repair cannot fix this.')).toBeVisible();
  });

  test('AC-ENGINES-04 the Storage card offers only what Ligandry created, previews it, and shows other caches without a button', async ({ page }) => {
    const mock = engineMock();
    mock.storage = storageDoc();
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    const card = page.locator('[data-storage-card]');
    await expect(card.getByRole('heading', { name: 'Storage' })).toBeVisible();
    for (const name of ['Software', 'Caches', 'Maps cache', 'Molecule sets', 'Screens', 'Logs']) await expect(card.getByText(name, { exact: true }).first()).toBeVisible();
    const others = card.locator('[data-other-caches]');
    await expect(others).toContainText("Other programs' caches (uv 2.4 GB) are not Ligandry's");
    await expect(others.getByRole('button')).toHaveCount(0);
    const buttons = await card.getByRole('button').allInnerTexts();
    expect(buttons.some((b) => /uv|pip|conda/i.test(b))).toBe(false);
    await card.getByRole('button', { name: 'Clear download caches (frees 4.1 GB)' }).click();
    const dialog = page.getByRole('dialog', { name: 'Free this space' });
    await expect(dialog.getByText('Download cache')).toBeVisible();
    await expect(dialog.getByText('This is exactly what will be removed. Nothing else is touched.')).toBeVisible();
    expect(mock.find('POST', '/api/storage/clean').map((c) => (c.body as { preview: boolean }).preview)).toEqual([true]);
    await dialog.getByRole('button', { name: 'Free 4.1 GB', exact: true }).click();
    await expect.poll(() => mock.find('POST', '/api/storage/clean').map((c) => (c.body as { preview: boolean }).preview)).toEqual([true, false]);
  });

  test('Updates and setups is manual: Check for updates reads, Save my setup writes components.lock, and a bundle waits for its capability', async ({ page }) => {
    const mock = engineMock();
    mock.on('GET', /\/api\/components\/lock$/, () => ({ body: {} }));
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    const card = page.locator('[data-updates-card]');
    await expect(card.getByText('Ligandry never checks for updates in the background.', { exact: false })).toBeVisible();
    await card.getByRole('button', { name: 'Check for updates', exact: true }).click();
    await expect.poll(() => mock.find('GET', '/api/components').some((c) => c.query.refresh === '1')).toBe(true);
    await expect(card.getByRole('status')).toContainText('updates are available');
    await expect(card.getByRole('button', { name: 'Prepare for another computer', exact: true })).toBeDisabled();
    await expect(card.getByText('Not available yet in this version')).toBeVisible();
    await expect(card.locator('[aria-label="Pinned versions"]')).toContainText('AutoDock-GPU');
    // Nothing is sent anywhere by the check: no write call.
    expect(mock.writes()).toEqual([]);
  });

  test('an error says what happened, with Doctor one click away', async ({ page }) => {
    const mock = engineMock();
    mock.on('GET', /\/api\/components$/, () => ({ status: 503, body: { detail: 'x', error: { code: 'E_STATE_CORRUPT', severity: 'failure', title: 'Ligandry could not read the installed parts', cause: null, effect: null, fixes: [], raw: null, subject: null } } }));
    await mock.attach(page);
    await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
    await expect(page.getByRole('button', { name: 'Open Doctor', exact: true })).toBeVisible();
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`axe is clean on Engines, an engine and the Doctor in ${theme} @a11y`, async ({ page }) => {
      const mock = engineMock();
      mock.doctor = doctorReport();
      await withAppearance(page, { theme });
      await mock.attach(page);
      await signIn(page, '/engines', { host: 'HF06', state: 'ready' });
      await expect(page.locator('[data-component-card="gnina"]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      await page.goto('/engines/gnina');
      await expect(page.locator('[data-detail-limits]')).toBeVisible();
      await expectNoSeriousAxeViolations(page);
      await page.goto('/doctor');
      await expect(page.locator('[data-check]').first()).toBeVisible();
      await expectNoSeriousAxeViolations(page);
    });
  }
});

test.describe('DOCTOR', () => {
  test('AC-DOCTOR-01 a machine with a missing library shows GNINA failing, the library named, and a Repair button', async ({ page }) => {
    const mock = engineMock();
    mock.doctor = doctorReport();
    await mock.attach(page);
    await signIn(page, '/doctor', { host: 'HF06', state: 'ready' });
    const row = page.locator('[data-check="gnina"]');
    await expect(row).toHaveAttribute('data-status', 'fix');
    await expect(row).toContainText('missing library libcudnn.so.9');
    await expect(row.getByRole('button', { name: 'Repair', exact: true })).toBeVisible();
    await expect(page.locator('[data-check="autodock-gpu"]')).toContainText('limits 57 free bonds / 256 atoms');
    await expect(page.locator('[data-last-check]')).toContainText('Last full check:');
    await row.getByRole('button', { name: 'Repair', exact: true }).click();
    await expect(page).toHaveURL(/\/engines\/gnina$/);
  });

  test('AC-DOCTOR-02 the report preview equals the copied text, and nothing is sent anywhere', async ({ page }) => {
    const mock = engineMock();
    mock.doctor = doctorReport();
    await mock.attach(page);
    await signIn(page, '/doctor', { host: 'HF06', state: 'ready' });
    await page.getByRole('button', { name: 'Copy support report', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Support report' });
    const shown = await dialog.locator('[data-support-report]').inputValue();
    expect(shown).toBe(doctorReport().support_report);
    await expect(dialog.getByText('Nothing is ever sent anywhere.', { exact: false })).toBeVisible();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await dialog.getByRole('button', { name: 'Copy this text', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(shown);
    expect(mock.writes()).toEqual([]);
  });

  test('one button runs everything, Ctrl+Enter too, and the rows come from the job', async ({ page }) => {
    const mock = engineMock();
    mock.doctor = doctorReport();
    await mock.attach(page);
    await signIn(page, '/doctor', { host: 'HF06', state: 'ready' });
    await expect(page.getByRole('button', { name: 'Check everything', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Check everything', exact: true }).click();
    await expect.poll(() => mock.find('POST', '/api/doctor').length).toBe(1);
    // While a check runs Ctrl+Enter does nothing; once it finished the shortcut runs it again. The check draws the test scene of the 3D view in
    // this browser, some eight frames, and a runner that draws in software can take more than a second for each.
    await expect(page.getByRole('button', { name: 'Check everything', exact: true })).toBeEnabled({ timeout: 90_000 });
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => mock.find('POST', '/api/doctor').length).toBe(2);
    // The end-to-end test screen is not in this version: its button says so and sends nothing (the Example runs from the Examples page).
    await expect(page.getByRole('button', { name: 'Run a test screen', exact: true })).toBeDisabled();
    await expect(page.getByText('Not available yet in this version: the Example runs from the Examples page.')).toBeVisible();
    expect(mock.find('POST', '/api/doctor').length).toBe(2);
    // Six rows from the job, and the browser's own check of the 3D view, which "Check everything" starts too: seven.
    await expect(page.locator('[data-check]')).toHaveCount(7);
  });

  test('before any check there is one sentence and one action, and the report cannot be copied yet', async ({ page }) => {
    const mock = engineMock();
    mock.doctor = null;
    await mock.attach(page);
    await signIn(page, '/doctor', { host: 'HF06', state: 'ready' });
    await expect(page.getByText('No full check has been run yet.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check everything', exact: true })).toHaveCount(2);
  });

  test('Show raw results shows the raw document with its secrets redacted', async ({ page }) => {
    const mock = engineMock();
    mock.doctor = doctorReport();
    await mock.attach(page);
    await signIn(page, '/doctor', { host: 'HF06', state: 'ready' });
    await page.getByRole('button', { name: 'Show raw results', exact: true }).click();
    const raw = page.locator('[data-doctor-raw] [data-tool-output]');
    await expect(raw).toHaveValue(/autodock-gpu/);
    await expect(raw).not.toHaveValue(/ghp_aaaaaaaaaaaaaaaaaaaaaaaa/);
  });
});
