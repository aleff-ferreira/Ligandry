// The states that show on SETUP.CHECK (UX_SPEC 3.2, 3.7 groups A to C and E): the system, the graphics card and driver,
// the tools, the folder and the network. Each is a preflight row with a state id, a status, the facts the server measured
// and the parts it blocks; the page renders the catalogue's final copy for that id and offers the buttons the state names.
import { expect, type Page } from '@playwright/test';
import {
  baseChecks,
  GB,
  notice,
  planDoc,
  planFollowing,
  preflightDoc,
  profilesDoc,
  row,
  systemStep,
  withRow,
  type PreflightCheck,
  type PreflightDoc,
} from './docs';
import type { Call, MockApi } from './mock';
import type { StateSpec } from './state-spec';

type Host = StateSpec['host'];

/** Sets one row of the base machine to a state and, when needed, the document around it. */
export const withState = (host: Host, rowId: string, over: Partial<PreflightCheck>, doc: Partial<PreflightDoc> = {}) => (mock: MockApi) => {
  mock.preflight = preflightDoc(withRow(baseChecks(host), rowId, over), doc, host);
  mock.plan = planFollowing(host);
};

export const lastPlan = (mock: MockApi): { without?: string[]; with?: string[]; defer?: string[]; profile?: string | null; prefix?: string | null } | undefined =>
  mock.find('POST', '/api/install/plan').at(-1)?.body as never;

export async function expectChoose(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/setup\/choose$/);
}

/** Every goal card is unavailable on a system Ligandry does not support, so there is no working subset (S04, S41). */
export const noWorkingSubset = (reason: string) => (mock: MockApi) => {
  mock.profiles = profilesDoc({ profiles: profilesDoc().profiles.map((p) => ({ ...p, available: false, reason })) });
};

const GPU_PARTS = ['autodock-gpu', 'gnina', 'cuda-core', 'cuda-dnn'];
const ok = (name: string): Partial<PreflightCheck> => ({ status: 'ok', detail: name });

export const checkStates: StateSpec[] = [
  {
    id: 'S00',
    slug: 'happy-path',
    host: 'HF01',
    acs: ['AC-SETUP.CHECK-01', 'AC-SETUP.CHECK-04'],
    route: '/setup/check',
    arrange: (mock) => withState('HF01', 'P01', ok('Ubuntu 24.04 - 16 threads - 32 GB memory'))(mock),
    check: async ({ page }) => {
      await expect(page.getByRole('heading', { name: "Let's see what this computer can do", level: 1 })).toBeVisible();
      for (const [group, label] of [['computer', 'This computer'], ['gpu', 'Graphics card'], ['disk', 'Disk space'], ['network', 'Internet'], ['tools', 'Tools'], ['permissions', 'Permissions']] as const) {
        const section = page.locator(`[data-check-group="${group}"]`);
        await expect(section.getByRole('heading', { name: label, exact: true })).toBeVisible();
        await expect(section.locator('[data-check]').first()).not.toBeEmpty();
        await expect(section.locator('[data-status]').first()).toContainText(/\w/);
      }
      await expect(page.getByRole('heading', { name: /This computer can run Ligandry/ })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
      await expect(page.getByRole('button', { name: 'Check again', exact: true })).toBeVisible();
    },
    effects: [
      {
        name: 'Continue goes to the choice of what to install',
        run: async ({ page }) => {
          await page.getByRole('button', { name: 'Continue', exact: true }).click();
          await expectChoose(page);
        },
      },
    ],
  },
  {
    id: 'S01',
    slug: 'existing-installation',
    host: 'HF01',
    acs: ['AC-SETUP.CHECK-03'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF01', 'P01', ok('Ubuntu 24.04'))(mock);
      mock.systemPatch = (s) => ({ ...s, prefix: { path: '~/.ligandry', exists: true, state: 'ok', components: 7, size_bytes: 7.9 * GB, holds_data: false } });
    },
    card: {
      title: 'Found an existing Ligandry',
      body: 'Found an existing Ligandry in ~/.ligandry: 7 parts, 7.9 GB. We will only read it unless you ask for changes.',
      buttons: ['Verify it', 'Choose another folder'],
    },
    check: async ({ page, mock, card }) => {
      // The first thing on the page is the card, and nothing was written (the session exchange is the only POST).
      const first = await page.evaluate(() => {
        const existing = document.querySelector('[data-existing-install]');
        const rest = document.querySelectorAll('[data-install-folder], [data-check-group]');
        return Boolean(existing) && Array.from(rest).every((el) => Boolean(existing!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
      });
      expect(first).toBe(true);
      expect(mock.writes()).toEqual([]);
      await expect(card).toBeVisible();
    },
    effects: [
      {
        name: 'Verify it only reads, and says ok, needs repair or cannot start for each part',
        arrange: (mock) => {
          mock.components = mock.components.map((c) => (c.id === 'core' ? { ...c, installed: true, state: 'installed' } : c.id === 'autodock-gpu' ? { ...c, installed: true, state: 'needs_repair' } : c.id === 'gnina' ? { ...c, installed: true, state: 'installed_not_working' } : c));
        },
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Verify it', exact: true }).click();
          await expect(page.locator('[data-verify="core"]')).toContainText('OK');
          await expect(page.locator('[data-verify="autodock-gpu"]')).toContainText('Needs repair');
          await expect(page.locator('[data-verify="gnina"]')).toContainText('Cannot start');
          expect(mock.writes()).toEqual([]);
          expect(mock.find('GET', '/api/components').at(-1)?.query.refresh).toBe('1');
        },
      },
      {
        name: 'Choose another folder opens the folder check and writes nothing',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Choose another folder', exact: true }).click();
          await expect(page.getByRole('dialog').getByRole('heading', { name: 'Choose the install folder' })).toBeVisible();
          expect(mock.writes()).toEqual([]);
        },
      },
    ],
  },
  {
    id: 'S02',
    slug: 'system-packages',
    host: 'HF03',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    cardSelector: '[data-system-step]',
    arrange: (mock) => {
      withState('HF03', 'P12', { status: 'fix', detail: 'git and make were not found', state_id: 'S26', blocks: ['autodock-gpu'] }, { system_step: systemStep() })(mock);
      mock.recheck = () => preflightDoc(baseChecks('HF03'), {}, 'HF03');
    },
    card: {
      title: 'One-time system step',
      lines: ['AutoDock-GPU needs three tools that only an administrator can install:', 'Copy this into your Ubuntu terminal:', 'sudo apt-get install -y --no-install-recommends git build-essential', 'Needed by: git, build-essential → AutoDock-GPU'],
      buttons: ['I ran it - check again', 'Copy as message for my administrator', 'Leave out AutoDock-GPU'],
    },
    check: async ({ page, card }) => {
      // Never a password field, never a modal (I-1, L10).
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(card.getByText('you will not be able to prepare molecules or dock on this computer')).toBeVisible();
    },
    effects: [
      {
        name: 'I ran it - check again re-runs only the checks the card owns and the card goes away',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'I ran it - check again', exact: true }).click();
          await expect(page.locator('[data-system-step]')).toHaveCount(0);
          const call = mock.find('POST', '/api/preflight/recheck').at(-1) as Call;
          expect((call.body as { check_ids: string[] }).check_ids).toEqual(['P12']);
        },
      },
      {
        name: 'AC-SETUP.REVIEW-03: in the Review the plan cannot start and the reason is text beside Install',
        arrange: (mock) => {
          mock.plan = planDoc({ can_start: false, blockers: [notice({ code: 'E_SUDO_NEEDED', title: 'One-time system step' })], prerequisites: { system_step: systemStep(), blocking: [], notes: [] } }, 'HF03');
        },
        run: async ({ page }) => {
          await page.goto('/setup/review');
          await expect(page.locator('[data-system-step]')).toBeVisible();
          await expect(page.getByRole('button', { name: /Install \d+ parts?/ })).toBeDisabled();
          await expect(page.locator('[data-why-not]').filter({ hasText: 'One system step is waiting above. Run it, then press I ran it - check again.' })).toBeVisible();
        },
      },
      {
        name: 'Copy as message for my administrator copies the plain message',
        run: async ({ page, card }) => {
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
          await card.getByRole('button', { name: 'Copy as message for my administrator', exact: true }).click();
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Please install git and build-essential');
        },
      },
      {
        name: 'Leave out removes the part from the plan and re-checks',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Leave out AutoDock-GPU', exact: true }).click();
          await expect.poll(() => mock.find('POST', '/api/preflight/recheck').length).toBeGreaterThan(0);
          await page.getByRole('button', { name: 'Continue', exact: true }).click();
          await expectChoose(page);
          await expect.poll(() => lastPlan(mock)?.without).toContain('autodock-gpu');
        },
      },
    ],
  },
  {
    id: 'S03',
    slug: 'no-downloader',
    host: 'HF03',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => {
      mock.preflight = preflightDoc([...baseChecks('HF03'), row('P07', 'tools', 'Downloads', 'Neither curl nor wget is installed', { status: 'fix', state_id: 'S03' })], {}, 'HF03');
    },
    card: {
      title: 'No way to download',
      body: 'Ligandry needs one program that can download files. Nothing else is needed yet.',
      lines: ['Or install from a bundle: ligandry install --offline ligandry-bundle.tar.xz'],
    },
  },
  {
    id: 'S04',
    slug: 'not-ubuntu',
    host: 'HF03',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF03', 'P01', { status: 'blocked', detail: 'Fedora 40, x86_64', state_id: 'S04', measured: { distro: 'Fedora', version: '40' }, blocks: [...GPU_PARTS, 'core'] })(mock);
      noWorkingSubset('This system is not supported.')(mock);
    },
    card: {
      title: 'Ligandry does not support this system yet',
      body: 'Ligandry installs on Ubuntu 20.04, 22.04 and 24.04, and on Ubuntu inside WSL2. We found Fedora 40.',
      buttons: ['Copy diagnostics'],
    },
    check: async ({ page }) => {
      await expect(page.getByRole('heading', { name: 'Ligandry cannot run here yet, and here is why' })).toBeVisible();
      // Every component is blocked: Continue is disabled and says why, as text beside it.
      await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
      await expect(page.getByText('A row above says Ligandry cannot run here and offers no way around it.')).toBeVisible();
    },
    effects: [
      {
        name: 'Copy diagnostics shows the exact text before it can be copied',
        run: async ({ page, card }) => {
          await card.getByRole('button', { name: 'Copy diagnostics', exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Support report' });
          await expect(dialog).toBeVisible();
          const shown = await dialog.locator('[data-support-report]').inputValue();
          expect(shown).toContain('Fedora 40');
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
          await dialog.getByRole('button', { name: 'Copy this text', exact: true }).click();
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(shown);
        },
      },
    ],
  },
  {
    id: 'S05',
    slug: 'ubuntu-2004',
    host: 'HF08',
    acs: ['AC-SETUP.CHOOSE-01', 'AC-SETUP.CHOOSE-03'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF08', 'P01', { status: 'note', detail: 'Ubuntu 20.04 - glibc 2.31', state_id: 'S05', measured: { size: '30 MB' }, blocks: ['gnina', 'cuda-dnn'] })(mock);
      mock.profiles = profilesDoc({
        profiles: profilesDoc().profiles.map((p) => (p.id === 'gnina' ? { ...p, available: false, reason: 'GNINA needs glibc 2.35 and this computer has 2.31.', state_id: 'S05' } : p)),
      });
    },
    card: {
      title: 'Supported, with limits',
      body: 'GNINA needs glibc 2.35 and this computer has 2.31, so GNINA is not offered. AutoDock-GPU is. Python 3.12 will be downloaded for Ligandry (about 30 MB) because this system has an older one.',
      buttons: ['Continue without GNINA'],
    },
    effects: [
      {
        name: 'Continue without GNINA leaves GNINA out: the GNINA card is greyed with the glibc reason and the plan has no GNINA',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Continue without GNINA', exact: true }).click();
          await expectChoose(page);
          await expect(page.getByText('GNINA needs glibc 2.35 and this computer has 2.31.')).toBeVisible();
          await expect(page.getByRole('radio', { name: /Add AI re-scoring \(GNINA\)/ })).toBeDisabled();
          await expect.poll(() => lastPlan(mock)?.without).toEqual(expect.arrayContaining(['gnina', 'cuda-dnn']));
          await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
          await expect(page).toHaveURL(/\/setup\/review$/);
          await expect(page.locator('[data-plan-component="gnina"]')).toHaveCount(0);
          await expect(page.locator('[data-plan-component="autodock-gpu"]')).toBeVisible();
        },
      },
    ],
  },
  {
    id: 'S06',
    slug: 'wsl1',
    host: 'HF03',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) =>
      withState('HF03', 'P01', {
        status: 'blocked',
        detail: 'Ubuntu 24.04 on WSL1',
        state_id: 'S06',
        measured: { name: 'Ubuntu-24.04' },
        blocks: GPU_PARTS,
        fixes: [{ id: 'wsl2', label: 'Move this Ubuntu to WSL2', kind: 'command', command: { text: 'wsl --set-version Ubuntu-24.04 2', needs_root: false } }],
      })(mock),
    card: {
      title: 'This is WSL version 1, which cannot use the graphics card',
      body: 'In Windows PowerShell, run:',
      lines: ['(this usually fixes it)'],
      buttons: ['Check again', 'Continue without a GPU'],
    },
    check: async ({ page }) => {
      await expect(page.getByText('wsl --set-version Ubuntu-24.04 2').first()).toBeVisible();
    },
    effects: [
      {
        name: 'Check again re-runs this row; Continue without a GPU leaves the GPU parts out of the plan',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Check again', exact: true }).click();
          await expect.poll(() => (mock.find('POST', '/api/preflight/recheck').at(-1)?.body as { check_ids: string[] } | undefined)?.check_ids).toEqual(['P01']);
          await card.getByRole('button', { name: 'Continue without a GPU', exact: true }).click();
          await expectChoose(page);
          await expect.poll(() => lastPlan(mock)?.without).toEqual(expect.arrayContaining(GPU_PARTS));
        },
      },
    ],
  },
  {
    id: 'S07',
    slug: 'wsl2-without-gpu',
    host: 'HF04',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF04', 'P14', { status: 'fix', detail: 'No graphics card is visible', state_id: 'S07', blocks: GPU_PARTS })(mock),
    card: {
      title: 'Ubuntu cannot see your graphics card',
      body: 'Update the NVIDIA driver in Windows. Then, in Windows PowerShell, run wsl --update and then wsl --shutdown, and open Ubuntu again. Do not install a Linux NVIDIA driver inside WSL.',
      lines: ['(this usually fixes it)'],
      buttons: ['Check again', 'Continue without a GPU'],
    },
    effects: [
      {
        name: 'Continue without a GPU offers the processor plan: the GPU parts are left out',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Continue without a GPU', exact: true }).click();
          await expectChoose(page);
          await expect.poll(() => lastPlan(mock)?.without).toEqual(expect.arrayContaining(GPU_PARTS));
        },
      },
    ],
  },
  {
    id: 'S08',
    slug: 'no-nvidia-gpu',
    host: 'HF04',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF04', 'P14', { status: 'note', detail: 'No NVIDIA graphics card was found', state_id: 'S08', blocks: ['gnina', 'cuda-dnn'] })(mock),
    card: {
      title: 'No NVIDIA graphics card was found',
      body: 'We looked: nvidia-smi is not installed and no OpenCL device is visible. Docking on a processor works but is far slower: GNINA was measured at about 93 s instead of 3 to 4 s per molecule with 24 threads (same molecule and box).',
      lines: [
        'Prepare molecules and proteins here, dock on another computer (recommended)',
        'Also install processor docking (AutoDock-GPU OpenCL build)',
        'Processor OpenCL docking has not been tested yet.',
        'Just look around with the Example data',
        'GNINA is not offered: it needs 3.5 GB of CUDA libraries just to start, and CNN scoring is much slower without a GPU.',
      ],
    },
    check: async ({ card }) => {
      // The first choice is the preselected one (the recommended one).
      await expect(card.getByRole('radio', { name: /Prepare molecules and proteins here/ })).toBeChecked();
      await expect(card.getByText('Not verified').first()).toBeVisible();
    },
    effects: [
      {
        name: 'choosing the Example only carries into the plan request',
        run: async ({ page, mock, card }) => {
          await card.getByRole('radio', { name: /Just look around with the Example data/ }).click();
          await page.getByRole('button', { name: 'Continue', exact: true }).click();
          await expectChoose(page);
          await expect.poll(() => lastPlan(mock)?.profile).toBe('example_only');
        },
      },
    ],
  },
  {
    id: 'S09',
    slug: 'nvidia-smi-fails',
    host: 'HF05',
    acs: ['AC-SETUP.CHECK-02'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF05', 'P14', { status: 'fix', detail: 'nvidia-smi exited with an error', state_id: 'S09', blocks: GPU_PARTS })(mock);
      mock.systemPatch = (s) => ({ ...s, nvidia: { smi: '/usr/bin/nvidia-smi', ok: false, stderr: 'NVIDIA-SMI has failed: Driver/library version mismatch', driver: null, cuda_driver_version: null, cuda_runtime_version: null, source: 'nvidia-smi' } });
      // Never silently on a processor: until the person says so, the plan treats the GPU as unknown and blocks.
      mock.plan = (body) => {
        const without = (body.without as string[] | undefined) ?? [];
        const decided = GPU_PARTS.every((id) => without.includes(id));
        return planFollowing('HF05', decided ? {} : { can_start: false, blockers: [notice({ code: 'P14', title: 'The graphics card state is unknown' })] })(body);
      };
    },
    card: {
      title: 'The NVIDIA driver is installed but not working',
      body: 'This often means the computer needs a restart after a driver update.',
      lines: ["NVIDIA's tool reported:"],
      buttons: ['Check again', 'Continue without a GPU', 'Copy report'],
    },
    check: async ({ page, card }) => {
      // The graphics row reads fix, not "no GPU", and the tool's own words sit in a code box.
      const gpuRow = page.locator('[data-check="P14"]');
      await expect(gpuRow).toHaveAttribute('data-status', 'fix');
      await expect(gpuRow.getByText('Fix', { exact: true }).first()).toBeVisible();
      await expect(gpuRow).not.toContainText('no GPU');
      await expect(card.locator('[data-tool-output]')).toHaveValue(/Driver\/library version mismatch/);
    },
    effects: [
      {
        name: 'it never falls back to a processor silently: only Continue without a GPU lets the plan start',
        run: async ({ page, mock, card }) => {
          await page.getByRole('button', { name: 'Continue', exact: true }).click();
          await expectChoose(page);
          await expect.poll(() => lastPlan(mock)?.without ?? []).toEqual([]);
          await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
          await expect(page.getByRole('button', { name: /Install \d+ parts?/ })).toBeDisabled();
          await page.goBack();
          await page.goBack();
          await card.getByRole('button', { name: 'Continue without a GPU', exact: true }).click();
          await expectChoose(page);
          await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
          await expect(page.getByRole('button', { name: /Install \d+ parts?/ })).toBeEnabled();
          await expect.poll(() => lastPlan(mock)?.without).toEqual(expect.arrayContaining(GPU_PARTS));
        },
      },
      {
        name: 'Copy report shows the exact text first',
        run: async ({ page, card }) => {
          await card.getByRole('button', { name: 'Copy report', exact: true }).click();
          await expect(page.getByRole('dialog', { name: 'Support report' }).locator('[data-support-report]')).toHaveValue(/support report/);
        },
      },
    ],
  },
  {
    id: 'S10',
    slug: 'driver-too-old',
    host: 'HF06',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) =>
      withState('HF06', 'P14', { status: 'fix', detail: 'Driver supports CUDA 11.4', state_id: 'S10', measured: { have: '11.4', need: '12.0', component: 'AutoDock-GPU' }, blocks: GPU_PARTS })(mock),
    card: {
      title: 'Your graphics driver is too old for this program',
      body: 'Your driver supports CUDA 11.4. AutoDock-GPU needs CUDA 12.0. We asked the driver the same way the program does.',
      lines: ['Update the driver, then restart. On Ubuntu this usually works:', 'sudo ubuntu-drivers install'],
      buttons: ['Check again after updating', 'Skip GPU engines'],
      // The older-CUDA build is offered only when the manifest has the step (the server names the fix).
      without: ['Use the older build'],
    },
    effects: [
      {
        name: 'Skip GPU engines leaves the GPU parts out',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Skip GPU engines', exact: true }).click();
          await expectChoose(page);
          await expect.poll(() => lastPlan(mock)?.without).toEqual(expect.arrayContaining(GPU_PARTS));
        },
      },
      {
        name: 'Use the older build appears once the server offers it and carries its change into the plan',
        arrange: (mock) =>
          withState('HF06', 'P14', {
            status: 'fix',
            detail: 'Driver supports CUDA 11.4',
            state_id: 'S10',
            measured: { have: '11.4', need: '12.0', component: 'AutoDock-GPU' },
            blocks: ['gnina', 'cuda-dnn'],
            fixes: [{ id: 'use_older', label: 'Use the older-CUDA build', kind: 'apply', patch: [{ op: 'add', path: '/with/-', value: 'autodock-gpu-cuda11' }] }],
          })(mock),
        run: async ({ page, mock, card }) => {
          await expect(card.getByText('Use the older-CUDA build of AutoDock-GPU now (works with your driver). GNINA stays unavailable until the driver is updated.')).toBeVisible();
          await card.getByRole('button', { name: 'Use the older build', exact: true }).click();
          await expectChoose(page);
          await expect.poll(() => lastPlan(mock)?.with).toContain('autodock-gpu-cuda11');
        },
      },
    ],
  },
  {
    id: 'S11',
    slug: 'blackwell-build',
    host: 'HF02',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) =>
      withState('HF02', 'P14', {
        status: 'note',
        detail: 'NVIDIA GeForce RTX 5070 Laptop GPU - 8 GB - driver 592.02',
        state_id: 'S11',
        measured: { gpu: 'NVIDIA GeForce RTX 5070 Laptop GPU', cc: '12.0', tools: 'found', j: '12', cpus: '24' },
      })(mock),
    card: {
      title: 'AutoDock-GPU must be built for your graphics card',
      body: 'Your NVIDIA GeForce RTX 5070 Laptop GPU (compute capability 12.0) is newer than the ready-made AutoDock-GPU, whose code stops at 9.0. Ligandry compiles it for exactly your GPU, once.',
      lines: [
        'Needs: about 1.5 GB of build tools (kept, because the program links to them), and git, make and g++ (found).',
        'Takes: a while, using 12 of 24 threads (limited by memory). This step has no percentage; the time so far is shown.',
        'Good to know: the result runs only on this GPU generation and must not be copied to another computer. If you change the GPU, press Rebuild in Engines.',
      ],
      buttons: ['Install with the build', 'Choose another engine'],
    },
    effects: [
      {
        name: 'Install with the build goes on to the choice',
        run: async ({ page, card }) => {
          await card.getByRole('button', { name: 'Install with the build', exact: true }).click();
          await expectChoose(page);
        },
      },
    ],
  },
  {
    id: 'S12',
    slug: 'gpu-too-old',
    host: 'HF11',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF11', 'P14', { status: 'blocked', detail: 'Compute capability 3.5', state_id: 'S12', blocks: GPU_PARTS })(mock),
    card: {
      title: 'This graphics card is too old for the CUDA programs',
      body: 'The oldest GPU generation the CUDA programs carry code for is compute capability 5.0, and this card is older. A plan for the processor is offered instead.',
    },
    check: async ({ page }) => {
      // A working subset exists (the Example), so Continue stays available.
      await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    },
  },
  {
    id: 'S13',
    slug: 'mixed-gpus',
    host: 'HF07',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF07', 'P14', { status: 'note', detail: 'Two kinds of graphics card', state_id: 'S13' })(mock);
      mock.systemPatch = (s) => ({
        ...s,
        gpus: [
          { index: 0, id: 'gpu-0', name: 'NVIDIA GeForce RTX 3090', memory_mb: 24576, driver: '570.0', compute_cap: '8.6', memory_free_mb: 24000, utilisation_pct: 0, temperature_c: 40, power_w: 20, unavailable_reason: null, uuid: null, source: 'nvidia-smi' },
          { index: 1, id: 'gpu-1', name: 'NVIDIA GeForce RTX 5090', memory_mb: 32768, driver: '570.0', compute_cap: '12.0', memory_free_mb: 32000, utilisation_pct: 0, temperature_c: 40, power_w: 20, unavailable_reason: null, uuid: null, source: 'nvidia-smi' },
        ],
      });
    },
    card: {
      title: 'This computer has more than one kind of graphics card',
      lines: ['Multi-GPU build: not tried before', 'NVIDIA GeForce RTX 3090', 'NVIDIA GeForce RTX 5090', '8.6', '12.0', 'Today the build covers all of these cards.'],
    },
  },
  {
    id: 'S14',
    slug: 'aarch64',
    host: 'HF14',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF14', 'P01', { status: 'note', detail: 'Ubuntu 24.04 - aarch64', state_id: 'S14', blocks: ['gnina', 'cuda-dnn'] })(mock);
      mock.profiles = profilesDoc({
        profiles: profilesDoc().profiles.map((p) => (p.id === 'gnina' ? { ...p, available: false, reason: 'GNINA is not available on ARM computers.', state_id: 'S14' } : p)),
      });
    },
    card: { title: 'This is an ARM computer', body: 'AutoDock-GPU (OpenCL) is available. GNINA is not.' },
    effects: [
      {
        name: 'the choice leaves GNINA out before anything downloads, and offers another computer as Coming later',
        run: async ({ page }) => {
          await page.getByRole('button', { name: 'Continue', exact: true }).click();
          await expectChoose(page);
          await expect(page.getByRole('radio', { name: /Add AI re-scoring \(GNINA\)/ })).toBeDisabled();
          await expect(page.getByText('Coming later')).toBeVisible();
        },
      },
    ],
  },
  {
    id: 'S15',
    slug: 'low-memory',
    host: 'HF12',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF12', 'P01', { status: 'note', detail: '24 threads - 8 GB memory', state_id: 'S15', measured: { j: '4', cpus: '24', engine: 'AutoDock-GPU' } })(mock),
    card: {
      title: 'Compiling will use 4 of 24 threads because each build job needs a lot of memory.',
      lines: ['AutoDock-GPU needs more memory than this computer has.'],
    },
  },
  {
    id: 'S17',
    slug: 'windows-drive',
    host: 'HF12',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF12', 'P04', { status: 'blocked', detail: '/mnt/c/ligandry is on a Windows drive', state_id: 'S17' }, { prefix: { path: '/mnt/c/ligandry', ok: false, problems: [notice({ code: 'S17', title: 'This folder is on a Windows or network drive' })] } })(mock);
      mock.prefixCheck = (prefix) => preflightDoc(baseChecks('HF12'), { prefix: { path: prefix, ok: true, problems: [] } }, 'HF12');
    },
    card: {
      title: 'This folder is on a Windows or network drive',
      body: 'Programs are slower and some will not run there. Choose a folder inside Linux.',
      buttons: ['Change'],
    },
    effects: [
      {
        name: 'a folder inside Linux is checked by the server first and then used for the plan',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Change', exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Choose the install folder' });
          await dialog.getByLabel('Folder').fill('/home/me/.ligandry');
          await dialog.getByRole('button', { name: 'Check this folder', exact: true }).click();
          await expect(dialog.getByText('This folder can hold Ligandry.')).toBeVisible();
          await dialog.getByRole('button', { name: 'Use this folder', exact: true }).click();
          expect(mock.find('GET', '/api/preflight').some((c) => c.query.prefix === '/home/me/.ligandry')).toBe(true);
          await page.getByRole('button', { name: 'Continue', exact: true }).click();
          await expect.poll(() => lastPlan(mock)?.prefix).toBe('/home/me/.ligandry');
        },
      },
    ],
  },
  {
    id: 'S18',
    slug: 'spaces-in-path',
    host: 'HF12',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF12', 'P04', { status: 'blocked', detail: '/home/me/my programs has a space', state_id: 'S18' })(mock);
      mock.prefixCheck = (prefix) => preflightDoc(baseChecks('HF12'), { prefix: { path: prefix, ok: false, problems: [notice({ code: 'S18', title: 'This folder name has spaces or unusual characters' })] } }, 'HF12');
    },
    card: {
      title: 'This folder name has spaces or unusual characters',
      body: 'Folder names with spaces break some tools. Choose another folder.',
      buttons: ['Change'],
    },
    effects: [
      {
        name: 'a folder the server refuses is not used and says why',
        run: async ({ page, card }) => {
          await card.getByRole('button', { name: 'Change', exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Choose the install folder' });
          await dialog.getByLabel('Folder').fill('/home/me/my programs');
          await dialog.getByRole('button', { name: 'Check this folder', exact: true }).click();
          await expect(dialog.getByRole('heading', { name: 'This folder name has spaces or unusual characters' })).toBeVisible();
          await expect(dialog.getByRole('button', { name: 'Use this folder', exact: true })).toBeDisabled();
          await expect(dialog.getByText('Check the folder first.')).toBeVisible();
        },
      },
    ],
  },
  {
    id: 'S19',
    slug: 'offline',
    host: 'HF09',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF09', 'P08', { status: 'blocked', detail: 'No answer from any site', state_id: 'S19', measured: { n: '11' } })(mock),
    card: {
      title: 'This computer cannot reach the internet',
      body: 'We tried 11 sites; none answered. The interface works offline; installing needs a connection or an offline bundle.',
      lines: ['ligandry install --offline ligandry-bundle.tar.xz', 'ligandry bundle --with starter --for ubuntu-24.04-x86_64 -o ligandry-bundle.tar.xz'],
      buttons: ['Set proxy and certificates', 'Try again'],
    },
    check: async ({ card }) => {
      // The bundle button reads Not available yet in this version until the capability exists, with the reason as text.
      await expect(card.getByRole('button', { name: 'Choose bundle file...', exact: true })).toBeDisabled();
      await expect(card.getByText('Not available yet in this version')).toBeVisible();
    },
    effects: [
      {
        name: 'Set proxy and certificates opens the network settings; Try again re-runs the row',
        run: async ({ page, mock, card }) => {
          await card.getByRole('button', { name: 'Try again', exact: true }).click();
          await expect.poll(() => (mock.find('POST', '/api/preflight/recheck').at(-1)?.body as { check_ids: string[] } | undefined)?.check_ids).toEqual(['P08']);
          await card.getByRole('button', { name: 'Set proxy and certificates', exact: true }).click();
          await expect(page).toHaveURL(/\/settings\/network$/);
        },
      },
    ],
  },
  {
    id: 'S20',
    slug: 'proxy-tls',
    host: 'HF10',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF10', 'P08', { status: 'fix', detail: 'Reached 8 of 11 sites', state_id: 'S20', measured: { n: '8', m: '11' } })(mock),
    card: {
      title: 'We reach 8 of 11 sites',
      body: 'If your network uses a proxy, set it here. If it re-signs secure connections, choose its certificate file.',
      buttons: ['Set proxy and certificates'],
    },
    effects: [
      {
        name: 'Set proxy and certificates opens the network settings',
        run: async ({ page, card }) => {
          await card.getByRole('button', { name: 'Set proxy and certificates', exact: true }).click();
          await expect(page).toHaveURL(/\/settings\/network$/);
        },
      },
    ],
  },
  {
    id: 'S21',
    slug: 'github-rate-limit',
    host: 'HF10',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF10', 'P08', { status: 'note', detail: 'GitHub is limiting requests', state_id: 'S21', measured: { time: '12 min' } })(mock),
    card: { title: 'GitHub is limiting requests from your network. Retry after 12 min, or add a free access token (optional).' },
  },
  {
    id: 'S25',
    slug: 'no-conda',
    host: 'HF02',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF02', 'P12', { status: 'note', detail: 'git, make, g++ found. No conda found.', state_id: 'S25' })(mock),
    card: { title: 'Adding a private package manager (micromamba, 18 MB). Your own conda is left alone.' },
    check: async ({ page }) => {
      // A note, never a blocker (S25).
      await expect(page.locator('[data-check="P12"]')).toHaveAttribute('data-status', 'note');
      await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    },
  },
  {
    id: 'S26',
    slug: 'no-git',
    host: 'HF03',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF03', 'P12', { status: 'fix', detail: 'git was not found', state_id: 'S26', blocks: ['autodock-gpu'] })(mock),
    card: { title: 'git is missing. Ligandry will download a checked source archive instead.' },
  },
  {
    id: 'S27',
    slug: 'no-compiler',
    host: 'HF03',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) =>
      withState('HF03', 'P12', { status: 'fix', detail: 'No C++ compiler or make was found', state_id: 'S27', blocks: ['autodock-gpu'] }, {
        system_step: systemStep({ lines: [{ package: 'build-essential', why: 'make and g++, to compile for your GPU', needed_by: ['autodock-gpu'] }], command: { text: 'sudo apt-get install -y --no-install-recommends build-essential', needs_root: true } }),
      })(mock),
    card: {
      title: 'No compiler or make was found',
      body: 'AutoDock-GPU is built from source for your graphics card, and a build needs a C++ compiler and make. The one-time system step lists them.',
    },
    check: async ({ page }) => {
      await expect(page.locator('[data-system-step]').getByText('build-essential').first()).toBeVisible();
    },
  },
  {
    id: 'S34',
    slug: 'record-restored',
    host: 'HF13',
    acs: ['AC-SETUP.CHECK-03'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF13', 'P01', ok('Ubuntu 24.04'))(mock);
      mock.systemPatch = (s) => ({ ...s, prefix: { path: '~/.ligandry', exists: true, state: 'restored', components: 5, size_bytes: 3 * GB, holds_data: false } });
    },
    card: { title: "Ligandry's install record was damaged. We restored the last good copy." },
  },
  {
    id: 'S36',
    slug: 'restart-needed',
    host: 'HF05',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF05', 'P14', { status: 'fix', detail: 'The driver changed; a restart is needed', state_id: 'S36', blocks: GPU_PARTS })(mock),
    card: { title: 'Restart this computer, then open Ligandry again. Setup will resume.' },
  },
  {
    id: 'S37',
    slug: 'running-as-root',
    host: 'HF03',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF03', 'P04', { status: 'fix', detail: 'Started as the administrator', state_id: 'S37' })(mock),
    card: {
      title: 'Ligandry was started as the administrator',
      body: 'Run it as your normal user so the files belong to you. Installing as root puts files in /root.',
      buttons: ['Continue anyway'],
    },
    effects: [
      {
        name: 'Continue anyway is recorded and goes on',
        run: async ({ page, card }) => {
          await card.getByRole('button', { name: 'Continue anyway', exact: true }).click();
          await expectChoose(page);
          expect(await page.evaluate(() => window.sessionStorage.getItem('ligandry.setup.selection'))).toContain('S37');
        },
      },
    ],
  },
  {
    id: 'S39',
    slug: 'prefix-holds-data',
    host: 'HF01',
    acs: ['AC-SETUP.CHECK-03'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF01', 'P01', ok('Ubuntu 24.04'))(mock);
      mock.systemPatch = (s) => ({ ...s, prefix: { path: '~/.ligandry', exists: false, state: 'absent', components: 0, size_bytes: null, holds_data: true } });
    },
    card: { title: 'This folder also holds your screens and molecule sets. We will never delete them during repair or uninstall.' },
  },
  {
    id: 'S40',
    slug: 'ubuntu-newer',
    host: 'HF01',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF01', 'P01', { status: 'note', detail: 'Ubuntu 26.04', state_id: 'S40' })(mock),
    card: { title: 'Newer than the versions Ligandry was tested on', body: 'Prebuilt parts usually work. If a build step fails, the log will say why.' },
  },
  {
    id: 'S41',
    slug: 'jetson',
    host: 'HF03',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => {
      withState('HF03', 'P01', { status: 'blocked', detail: 'A Jetson board', state_id: 'S41', blocks: [...GPU_PARTS, 'core'] })(mock);
      noWorkingSubset('Jetson boards are not supported.')(mock);
    },
    card: { title: 'Jetson boards are not supported', body: 'Ligandry installs on Ubuntu Linux and on Ubuntu inside WSL2 for now.' },
    check: async ({ page }) => {
      await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    },
  },
  {
    id: 'S43',
    slug: 'pascal-gpu',
    host: 'HF11',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF11', 'P14', { status: 'note', detail: 'NVIDIA GTX 1080 - compute capability 6.1', state_id: 'S43', evidence: 'unverified' })(mock),
    card: {
      title: 'AutoDock-GPU works on this card',
      body: 'AI engines (Boltz-2) are not offered: current PyTorch builds no longer include this generation.',
    },
    check: async ({ page }) => {
      await expect(page.locator('[data-check="P14"]').getByText('Not verified').first()).toBeVisible();
    },
  },
  {
    id: 'S44',
    slug: 'small-gpu-memory',
    host: 'HF11',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF11', 'P14', { status: 'note', detail: 'NVIDIA GPU - 4 GB', state_id: 'S44', measured: { vram: '4' } })(mock),
    card: { title: 'Boltz-2 may not fit in 4 GB for proteins over about 500 residues.' },
    check: async ({ page }) => {
      // Not a blocker (S44).
      await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    },
  },
  {
    id: 'S45',
    slug: 'noexec-tmp',
    host: 'HF12',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF12', 'P04', { status: 'note', detail: '/tmp is mounted noexec', state_id: 'S45', measured: { prefix: '~/.ligandry' } })(mock),
    card: { title: '/tmp cannot run programs here, so Ligandry will use ~/.ligandry/tmp for temporary files.' },
  },
  {
    id: 'S46',
    slug: 'folder-not-writable',
    host: 'HF12',
    acs: ['AC-SETUP.CHECK-01'],
    route: '/setup/check',
    arrange: (mock) => withState('HF12', 'P04', { status: 'blocked', detail: '~/.ligandry cannot be written', state_id: 'S46' })(mock),
    card: { title: 'Ligandry cannot write to this folder.', buttons: ['Change'] },
  },
];
