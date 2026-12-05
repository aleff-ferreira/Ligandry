// The system components, one behaviour each (UX_SPEC 13.1 component layer): shape plus word (AC-SETUP.CHECK-04), the
// System step card that never asks for a password (3.9, I-1), no percentage for a step that has none (AC-SETUP.INSTALL-02),
// a broken part never reads Installed (AC-ENGINES-01), and a preview equal to the copied text (AC-DOCTOR-02).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../ui';
import { ComponentCard, cardPlan } from './ComponentCard';
import { InstallStepRow, phaseText } from './InstallStepRow';
import { LogViewer } from './LogViewer';
import { PreflightRow } from './PreflightRow';
import { StateCard } from './StateCard';
import { StorageBar } from './StorageBar';
import { SupportReportPreview } from './SupportReportPreview';
import { SystemStepCard } from './SystemStepCard';
import { installText } from './text';
import type { InstallComponentState, StorageDoc, SystemStep } from './types';

const written: string[] = [];
beforeEach(() => {
  written.length = 0;
  Object.assign(navigator, {
    clipboard: {
      writeText: vi.fn(async (text: string) => {
        written.push(text);
      }),
    },
  });
});

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>{node}</ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const step: SystemStep = {
  id: 'sys',
  title: 'AutoDock-GPU needs three tools that only an administrator can install:',
  lines: [{ package: 'git', why: 'to download source code', needed_by: ['autodock-gpu'] }],
  command: { text: 'sudo apt-get install -y --no-install-recommends git build-essential', needs_root: true },
  message_for_admin: 'Please install git on this computer.',
  check_ids: ['P12'],
  leave_out: [{ component: 'autodock-gpu', loses: 'you will not be able to dock on this computer' }],
  wsl: false,
};

describe('PreflightRow', () => {
  const base = { id: 'P14', group: 'gpu', title: 'Graphics card', detail: 'NVIDIA RTX 5070 Laptop' };
  it('shows every status as a word, never only a shape (AC-SETUP.CHECK-04)', () => {
    for (const status of ['ok', 'note', 'fix', 'blocked', 'pending', 'skipped'] as const) {
      const { container, unmount } = render(wrap(<ul><PreflightRow check={{ ...base, status }} /></ul>));
      const pill = container.querySelector('[data-status]:not(li)');
      expect(pill?.textContent?.trim().length ?? 0, status).toBeGreaterThan(0);
      expect(container.querySelector('svg[aria-hidden="true"]'), status).not.toBeNull();
      unmount();
    }
  });
  it('renders the catalogue note of its state by id, with the server detail as the value', () => {
    render(wrap(<ul><PreflightRow check={{ ...base, status: 'fix', state_id: 'S06', measured: { name: 'Ubuntu' } }} /></ul>));
    expect(screen.getByText(installText('S06', 'title') ?? '')).toBeTruthy();
    expect(screen.getByText('NVIDIA RTX 5070 Laptop')).toBeTruthy();
  });
  it('shows the verbatim output of a failing tool in a code box (AC-SETUP.CHECK-02)', () => {
    render(wrap(<ul><PreflightRow check={{ ...base, status: 'fix', state_id: 'S09' }} stderr="Driver/library version mismatch" /></ul>));
    expect(screen.getByText('Driver/library version mismatch')).toBeTruthy();
    expect(screen.getByText(installText('S09', 'reported') ?? '')).toBeTruthy();
  });
  it('shows a command fix as a copyable block, not a button', () => {
    render(wrap(<ul><PreflightRow check={{ ...base, status: 'fix', fixes: [{ id: 'w', label: 'Move to WSL2', kind: 'command', command: { text: 'wsl --set-version Ubuntu 2', needs_root: false } }] }} /></ul>));
    expect(screen.getByText('wsl --set-version Ubuntu 2')).toBeTruthy();
  });
  // N081: a row that is still being checked drew a skeleton in place of its detail, whatever the detail said, so what the server had to say about it ("Looking for a
  // graphics card...", a result that is in but not final) never reached the page. The skeleton is for a row that has nothing to say yet.
  it('shows the detail of a row that is still being checked, beside the word for its status', () => {
    const { container } = render(wrap(<ul><PreflightRow check={{ ...base, status: 'pending', detail: 'Asking nvidia-smi for the cards...' }} /></ul>));
    expect(screen.getByText('Asking nvidia-smi for the cards...')).toBeTruthy();
    expect(container.querySelector('[data-status="pending"]')?.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });
  it('draws the skeleton for a row that is still being checked and has no detail yet', () => {
    const { container } = render(wrap(<ul><PreflightRow check={{ ...base, status: 'pending', detail: '' }} /></ul>));
    expect(screen.queryByText('NVIDIA RTX 5070 Laptop')).toBeNull();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });
  it('shows the detail of every other status as before', () => {
    for (const status of ['ok', 'note', 'fix', 'blocked', 'skipped'] as const) {
      const { unmount } = render(wrap(<ul><PreflightRow check={{ ...base, status }} /></ul>));
      expect(screen.getByText('NVIDIA RTX 5070 Laptop'), status).toBeTruthy();
      unmount();
    }
  });
});

describe('SystemStepCard', () => {
  it('has a command to copy and no password field, ever (I-1, L10)', () => {
    const { container } = render(wrap(<SystemStepCard step={step} onRecheck={() => undefined} />));
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.getByText('sudo apt-get install -y --no-install-recommends git build-essential')).toBeTruthy();
  });
  it('re-runs only its own checks when the person says she ran it', () => {
    const onRecheck = vi.fn();
    render(wrap(<SystemStepCard step={step} onRecheck={onRecheck} />));
    fireEvent.click(screen.getByRole('button', { name: installText('S02', 'recheck') ?? '' }));
    expect(onRecheck).toHaveBeenCalledTimes(1);
  });
  it('copies a plain message for an administrator', async () => {
    render(wrap(<SystemStepCard step={step} onRecheck={() => undefined} />));
    fireEvent.click(screen.getByRole('button', { name: installText('S02', 'copy_admin') ?? '' }));
    await waitFor(() => expect(written).toEqual(['Please install git on this computer.']));
  });
  it('offers to leave a part out and says what that loses', () => {
    const onLeaveOut = vi.fn();
    render(wrap(<SystemStepCard step={step} onRecheck={() => undefined} onLeaveOut={onLeaveOut} titles={{ 'autodock-gpu': 'AutoDock-GPU' }} />));
    expect(screen.getByText('you will not be able to dock on this computer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: installText('S02', 'leave_out', { component: 'AutoDock-GPU' }) ?? '' }));
    expect(onLeaveOut).toHaveBeenCalledWith('autodock-gpu');
  });
  it('says which packages are still missing after a re-check', () => {
    render(wrap(<SystemStepCard step={step} onRecheck={() => undefined} stillMissing={['git']} />));
    expect(screen.getByText(installText('S02', 'still_missing', { packages: 'git' }) ?? '')).toBeTruthy();
  });
  it('uses the WSL wording inside WSL', () => {
    render(wrap(<SystemStepCard step={{ ...step, wsl: true }} onRecheck={() => undefined} />));
    expect(screen.getAllByText(installText('S02', 'wsl') ?? '').length).toBeGreaterThan(0);
  });
});

const part = (over: Partial<InstallComponentState['steps'][number]['progress']>, phase: InstallComponentState['steps'][number]['phase']): InstallComponentState => ({
  id: 'autodock-gpu',
  title: 'AutoDock-GPU',
  status: 'running',
  waiting_for: null,
  step_index: 0,
  duration_s: null,
  error: null,
  smoke_test: null,
  steps: [
    {
      index: 0,
      title: 'Build',
      status: 'running',
      phase,
      started_at: null,
      finished_at: null,
      duration_s: null,
      progress: { attempt: 1, bytes_done: null, bytes_total: null, elapsed_s: 0, eta_s: null, indeterminate: false, last_line: null, lines: 0, rate_bps: null, ...over },
    },
  ],
});

describe('InstallStepRow', () => {
  it('never shows a percentage for a step that has none (AC-SETUP.INSTALL-02)', () => {
    const { container } = render(wrap(<ul><InstallStepRow gpu="RTX 5070" component={part({ indeterminate: true, elapsed_s: 200, lines: 412, last_line: '[ 48%] Building' }, 'compiling')} /></ul>));
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-valuenow')).toBeNull();
    expect(bar?.getAttribute('aria-valuetext') ?? '').not.toMatch(/%/);
    // The last line is the build tool's own output, quoted as it wrote it (L7); the progress itself carries no percentage.
    const own = container.cloneNode(true) as HTMLElement;
    own.querySelectorAll('[data-last-line]').forEach((el) => el.remove());
    const text = (own.textContent ?? '').replace(/\u00a0/g, ' ');
    expect(text).not.toMatch(/%/);
    expect(text).toContain('3 min 20 s');
    expect(text).toContain('412 lines of output');
    expect(screen.getByText(phaseText(part({ indeterminate: true, elapsed_s: 200 }, 'compiling').steps[0]!, 'RTX 5070').replace(/\u00a0/g, ' '))).toBeTruthy();
  });
  it('shows bytes, rate and time left for a download', () => {
    const MB = 1024 ** 2;
    const c = part({ bytes_done: 812 * MB, bytes_total: 3686 * MB, rate_bps: 4.1 * MB, eta_s: 660 }, 'downloading');
    render(wrap(<ul><InstallStepRow component={c} /></ul>));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('22');
    expect(screen.getByText(/Downloading 812 MB of 3\.6 GB/)).toBeTruthy();
  });
  it('says Waiting for the part that failed, not failed', () => {
    render(wrap(<ul><InstallStepRow titles={{ 'autodock-gpu': 'AutoDock-GPU' }} component={{ ...part({}, null), id: 'gnina', title: 'GNINA', status: 'not_attempted', waiting_for: 'autodock-gpu', steps: [] }} /></ul>));
    expect(screen.getByText('Waiting for AutoDock-GPU')).toBeTruthy();
  });
  it('words a part that was installed but cannot start, never Installed (S35)', () => {
    render(wrap(<ul><InstallStepRow component={{ ...part({}, null), status: 'installed_not_working', steps: [] }} /></ul>));
    expect(screen.getByText(installText('S35', 'chip') ?? '')).toBeTruthy();
  });
});

describe('LogViewer', () => {
  it('redacts credentials in what it shows and what it copies (AC-SETUP.INSTALL-05)', async () => {
    const rect = { width: 600, height: 300, top: 0, left: 0, right: 600, bottom: 300, x: 0, y: 0, toJSON: () => ({}) };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 300 });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 600 });
    const lines = [
      { id: 1, text: 'HTTPS_PROXY=http://alice:hunter2@proxy.example:3128' },
      { id: 2, text: 'Authorization: Bearer abcdef0123456789abcdef' },
      { id: 3, text: 'plain line', stream: 'stderr' },
    ];
    const { container } = render(wrap(<LogViewer lines={lines} parts={[]} component="" stream="" onFilter={() => undefined} initialRect={{ width: 600, height: 300 }} />));
    await waitFor(() => expect(container.querySelectorAll('[data-line]').length).toBe(3));
    expect(container.textContent).not.toContain('hunter2');
    expect(container.textContent).not.toContain('abcdef0123456789abcdef');
    expect(container.textContent).toContain('[redacted]');
    expect(container.textContent).toContain('stderr');
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/ }));
    await waitFor(() => expect(written.length).toBe(1));
    expect(written[0]).not.toContain('hunter2');
  });
});

describe('ComponentCard (UX_SPEC 7.1)', () => {
  it('has the primary action and chip of every row of the state table', () => {
    expect(cardPlan('installed')).toMatchObject({ primary: 'selftest', word: 'ready' });
    expect(cardPlan('check_stale')).toMatchObject({ primary: 'selftest', word: 'check_again' });
    expect(cardPlan('needs_repair')).toMatchObject({ primary: 'repair', word: 'needs_repair' });
    expect(cardPlan('installed_not_working')).toMatchObject({ primary: 'repair', word: 'needs_repair' });
    expect(cardPlan('needs_rebuild')).toMatchObject({ primary: 'rebuild', word: 'needs_rebuild' });
    expect(cardPlan('not_installed')).toMatchObject({ primary: 'install', secondary: ['see_plan'] });
    expect(cardPlan('not_available')).toMatchObject({ primary: 'why', secondary: ['another_computer'] });
    expect(cardPlan('update_available')).toMatchObject({ primary: 'update', secondary: ['skip_update'] });
    expect(cardPlan('installing')).toMatchObject({ primary: 'watch', secondary: ['pause', 'stop'] });
  });
  it('reads Needs repair with the decoded cause for a part whose self-test failed, never Installed (AC-ENGINES-01)', () => {
    const { container } = render(
      wrap(<ComponentCard id="gnina" title="GNINA" state="installed_not_working" cause={{ code: 'E_LIB_MISSING', text: 'It needs libcudnn.so.9.' }} onAction={{ repair: () => undefined, remove: () => undefined }} />),
    );
    expect(container.textContent).toContain('Needs repair');
    expect(container.textContent).toContain('E_LIB_MISSING');
    expect(container.textContent).not.toMatch(/\bReady\b/);
    expect(screen.getByRole('button', { name: 'Repair' })).toBeTruthy();
  });
  it('shows an action without a handler disabled, with its reason as text (2.8)', () => {
    render(wrap(<ComponentCard id="gnina" title="GNINA" state="installed" onAction={{ selftest: () => undefined }} disabledReasons={{ update: 'You have the pinned version.' }} />));
    expect(screen.getByText('You have the pinned version.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// H8: an engine with no self-test (Vina-GPU) stays in `check_again` for ever, because the server has nothing to check it with. Its card showed "Check again" in the amber of a
// pending check and offered a self-test it cannot run. The state stays what the server sent; the card says what is true: there is no self-test, so there is nothing to run again.
describe('ComponentCard of an engine that has no self-test', () => {
  const noTest = { selftest: () => undefined };

  it('keeps the state of the card, reads No self-test in a neutral chip, and offers neither Check again nor Run self-test', () => {
    expect(cardPlan('check_stale', { noSelfTest: true })).toMatchObject({ kind: 'info', word: 'no_selftest', primary: null, secondary: [] });
    const { container } = render(wrap(<ComponentCard id="vina-gpu" title="Vina-GPU" state="check_stale" noSelfTest selfTestText="This engine has no self-test." onAction={noTest} />));
    expect(container.querySelector('[data-component-card]')?.getAttribute('data-state')).toBe('check_stale');
    expect(container.querySelector('[data-status]')?.getAttribute('data-status')).toBe('info');
    expect(container.textContent).toContain('No self-test');
    expect(container.textContent).toContain('This engine has no self-test.');
    expect(container.textContent).not.toContain('Check again');
    expect(screen.queryByRole('button', { name: 'Run self-test' })).toBeNull();
  });

  it('does not change an engine that has one: Check again, amber, and the self-test to run', () => {
    expect(cardPlan('check_stale', { noSelfTest: false })).toMatchObject({ kind: 'heads_up', word: 'check_again', primary: 'selftest' });
    const { container } = render(wrap(<ComponentCard id="gnina" title="GNINA" state="check_stale" onAction={noTest} />));
    expect(container.querySelector('[data-status]')?.getAttribute('data-status')).toBe('heads_up');
    expect(container.textContent).toContain('Check again');
    expect(screen.getByRole('button', { name: 'Run self-test' })).toBeTruthy();
  });

  it('changes nothing for the other states: a broken engine with no self-test is still repaired, an installed one still updates', () => {
    expect(cardPlan('needs_repair', { noSelfTest: true })).toMatchObject({ primary: 'repair' });
    expect(cardPlan('update_available', { noSelfTest: true })).toMatchObject({ primary: 'update' });
    expect(cardPlan('installed', { noSelfTest: true })).toMatchObject({ primary: 'selftest' });
  });
});

describe('StorageBar', () => {
  const categories: StorageDoc['categories'] = [
    { id: 'software', bytes: 3 * 1024 ** 3, path: '~/.ligandry', actions: [] },
    { id: 'caches', bytes: 4 * 1024 ** 3, path: '~/.ligandry/cache', actions: [{ id: 'clear-downloads', label: 'Clear download caches', frees_bytes: 4 * 1024 ** 3, preview_url: '/x' }] },
  ];
  it('lists every category with a word and a size, and other programs caches only for information (AC-ENGINES-04)', () => {
    const onAction = vi.fn();
    render(wrap(<StorageBar categories={categories} freeBytes={400 * 1024 ** 3} totalBytes={500 * 1024 ** 3} onAction={onAction} otherCaches={[{ tool: 'uv', path: '~/.cache/uv', bytes: 2 * 1024 ** 3, note: 'x' }]} />));
    expect(screen.getByText('Software')).toBeTruthy();
    expect(screen.getByText('Caches')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear download caches' }));
    expect(onAction).toHaveBeenCalledWith('caches', expect.objectContaining({ id: 'clear-downloads' }));
    const others = document.querySelector('[data-other-caches]');
    expect(others?.textContent).toContain('uv');
    expect(within(others as HTMLElement).queryAllByRole('button')).toHaveLength(0);
  });
});

describe('SupportReportPreview', () => {
  it('copies exactly the text it shows (AC-DOCTOR-02)', async () => {
    const text = 'Ligandry 0.1.0 support report\n[fix] GNINA cannot start';
    const { container } = render(wrap(<SupportReportPreview text={text} />));
    expect((container.querySelector('[data-support-report]') as HTMLTextAreaElement).value).toBe(text);
    fireEvent.click(screen.getByRole('button', { name: installText('S00', 'x') ?? 'Copy this text' }));
    await waitFor(() => expect(written).toEqual([text]));
  });
});

describe('StateCard', () => {
  it('renders the final copy of a state by its id (UX_SPEC 3.7)', () => {
    render(wrap(<StateCard stateId="S05" params={{ size: '30 MB' }} />));
    expect(screen.getByRole('heading', { name: 'Supported, with limits' })).toBeTruthy();
    expect(screen.getByText(/GNINA needs glibc 2\.35 and this computer has 2\.31/)).toBeTruthy();
  });
  it('falls back to the server words when the copy has a placeholder it cannot fill', () => {
    render(wrap(<StateCard stateId="S22" fallbackTitle="github.com is not answering" />));
    expect(screen.getByRole('heading', { name: 'github.com is not answering' })).toBeTruthy();
  });
});
