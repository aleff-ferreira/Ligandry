// The hosted workstation's two pages and what they stand on: the conversion of a time limit, the way a list is split for the operator, My submissions (every state in words,
// Cancel only while it waits, the link once it runs, the operator's note and the error) and the operator's page (the strip, the queue, Approve with a time limit, Reject, Stop,
// and the keys).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Submission } from '../../shared/approval';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { approveSubmission, deadlineSeconds, rejectSubmission, stopSubmission } from './client';
import { anyOpen, clampIndex, openCount, resultLink, splitForOperator, waitedSeconds } from './model';
import { OperatorPage } from './OperatorPage';
import { SubmissionsPage } from './SubmissionsPage';

vi.mock('../../shared/shell', async (importOriginal) => ({ ...(await importOriginal<typeof ShellModule>()), useBreadcrumb: () => undefined }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const stage = (id: string, seconds: number, resource = 'cpu') => ({ id, label: id, seconds, resource, threads: 1 });
const estimate = (over: Record<string, unknown> = {}) => ({
  kind: 'cabs.flex', title: 'Protein flexibility', summary: '76 residues, 250 snapshots', seconds: { low: 88, typical: 126, high: 182 }, evidence: 'calibrated',
  stages: [stage('setup', 2), stage('sampling', 120)],
  hardware: { gpu: { needed: false, device: null, vram_mib: null, gpu_seconds: 0 }, cpu: { threads: 4, core_seconds: 370 }, memory_mib: 548, disk_mib: 9 },
  cost: { gpu_hours: 0, cpu_core_hours: 0.1, energy_kwh: 0.001, money: null }, notes: [], warnings: [], ...over,
});
const sub = (over: Partial<Submission> & { id: string }): Submission => ({
  kind: 'cabs.flex', title: 'Protein flexibility: Ubiquitin', summary: '76 residues, 250 snapshots', state: 'pending', created_at: ago(10), decided_at: null, decided_by: null, note: null, started_at: null, stopped: false,
  owner: { id: 7, username: 'marina' }, estimate: estimate() as never, result: null, error: null, limits: null, queue: null, ...over,
});

describe('the pure side', () => {
  it('turns a time limit in minutes into the seconds the gateway takes, and into no limit for anything that is not one', () => {
    expect(deadlineSeconds(30)).toBe(1800);
    expect(deadlineSeconds(1)).toBe(60);
    expect(deadlineSeconds(0.5)).toBeNull();
    expect(deadlineSeconds(0)).toBeNull();
    expect(deadlineSeconds(null)).toBeNull();
    expect(deadlineSeconds(Number.NaN)).toBeNull();
  });

  it('splits what the operator reads into the queue (oldest first), what runs (a stopped job does not) and what has an answer (newest first)', () => {
    const list = [
      sub({ id: 'new', created_at: ago(5) }),
      sub({ id: 'old', created_at: ago(50) }),
      sub({ id: 'run', state: 'started', created_at: ago(90) }),
      sub({ id: 'cut', state: 'started', stopped: true, created_at: ago(95), decided_at: ago(20) }),
      sub({ id: 'no', state: 'rejected', created_at: ago(300), decided_at: ago(200) }),
      sub({ id: 'boot', state: 'approved', created_at: ago(30) }),
    ];
    const split = splitForOperator(list);
    expect(split.pending.map((s) => s.id)).toEqual(['old', 'new']);
    expect(split.running.map((s) => s.id)).toEqual(['run', 'boot']);
    expect(split.history.map((s) => s.id)).toEqual(['cut', 'no']);
  });

  it('counts what is open, knows whether anything still moves, and says how long a job has waited', () => {
    expect(openCount({ pending: 2, approved: 1, starting: 0, started: 4 })).toBe(3);
    expect(openCount(undefined)).toBe(0);
    expect(anyOpen([sub({ id: 'a', state: 'rejected' })])).toBe(false);
    expect(anyOpen([sub({ id: 'a', state: 'rejected' }), sub({ id: 'b' })])).toBe(true);
    expect(anyOpen(undefined)).toBe(false);
    expect(Math.round(waitedSeconds(sub({ id: 'a', created_at: ago(10) }), NOW))).toBe(600);
    expect(waitedSeconds(sub({ id: 'a', created_at: ago(-5) }), NOW)).toBe(0);
  });

  it('links a started job to its run or its study, and keeps the keyboard inside the list', () => {
    expect(resultLink(sub({ id: 'a', result: { run_id: 'run-1' } }))).toEqual({ to: '/screens/$id', params: { id: 'run-1' } });
    expect(resultLink(sub({ id: 'a', result: { study_id: 's1' } }))).toEqual({ to: '/cabs/$studyId', params: { studyId: 's1' } });
    expect(resultLink(sub({ id: 'a' }))).toBeNull();
    expect([clampIndex(-1, 3), clampIndex(1, 3), clampIndex(9, 3), clampIndex(2, 0)]).toEqual([0, 1, 2, 0]);
  });
});

function answers(table: Record<string, (init?: RequestInit) => { status?: number; body: unknown }>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const key = Object.keys(table).find((k) => url === k || url.startsWith(`${k}?`));
    if (!key) return new Response(JSON.stringify({ detail: `unmocked ${url}` }), { status: 404, headers: { 'content-type': 'application/json' } });
    const { status = 200, body } = table[key]!(init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
}

describe('the client', () => {
  it('sends the approval with the note and the time limit in seconds, and leaves out what was not given', async () => {
    const fetchMock = answers({ '/api/operator/submissions/a1/approve': () => ({ body: sub({ id: 'a1', state: 'approved' }) }) });
    await approveSubmission('a1', { note: ' go ', minutes: 30 });
    await approveSubmission('a1', {});
    await approveSubmission('a1', { minutes: 0.2 });
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)))).toEqual([{ note: 'go', deadline_seconds: 1800 }, {}, {}]);
  });

  it('sends a rejection with its note, and a stop with nothing', async () => {
    const fetchMock = answers({ '/api/operator/submissions/a1/reject': () => ({ body: sub({ id: 'a1', state: 'rejected' }) }), '/api/operator/submissions/a1/stop': () => ({ body: sub({ id: 'a1', stopped: true }) }) });
    await rejectSubmission('a1', ' too long ');
    await rejectSubmission('a1');
    await stopSubmission('a1');
    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), JSON.parse(String((init as RequestInit).body))])).toEqual([
      ['/api/operator/submissions/a1/reject', { note: 'too long' }],
      ['/api/operator/submissions/a1/reject', {}],
      ['/api/operator/submissions/a1/stop', {}],
    ]);
  });
});

async function mount(component: () => React.JSX.Element, path: string, routePath: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } } });
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: routePath, component });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: [path] }) });
  const rendered = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  return rendered;
}

const TESTER = { account: 7, username: 'marina', operator: false, approval: true };
const OPERATOR = { account: 1, username: 'operator', operator: true, approval: true };

describe('My submissions', () => {
  const list = [
    sub({ id: 'p1', queue: { position: 2, ahead_seconds: 600 } }),
    sub({ id: 'r1', kind: 'screen', title: 'Screen: 100,000 molecules', state: 'rejected', decided_at: ago(60), decided_by: 'operator', note: 'Please send the first 5,000.', estimate: null }),
    sub({ id: 's1', state: 'started', started_at: ago(8), result: { study_id: 'st1' } }),
    sub({ id: 'x1', state: 'started', stopped: true, note: 'Stopped at its time limit.' }),
    sub({ id: 'f1', state: 'failed', error: { code: 'E_CABS_FAILED', title: 'CABS-flex stopped without an answer.', cause: 'Cannot allocate memory.' } }),
  ];

  it('shows each submission with the word of its state, the queue position of one that waits, the note, the error, and the way to its study', async () => {
    answers({ '/api/hosted/session': () => ({ body: TESTER }), '/api/submissions': () => ({ body: { submissions: list, counts: { pending: 1, rejected: 1, started: 2, failed: 1 } } }) });
    const { container } = await mount(SubmissionsPage, '/submissions', '/submissions');
    expect(await screen.findByRole('heading', { name: 'My submissions' })).toBeTruthy();
    await waitFor(() => expect(container.querySelectorAll('[data-submission]')).toHaveLength(5));
    const card = (id: string) => container.querySelector(`[data-submission="${id}"]`) as HTMLElement;
    expect(within(card('p1')).getByText('Waiting for approval')).toBeTruthy();
    expect(card('p1').querySelector('[data-submission-queue]')?.textContent).toMatch(/Number 2 in the queue/);
    expect(within(card('p1')).getByRole('button', { name: 'Cancel the submission' })).toBeTruthy();
    expect(within(card('r1')).getByText('Not approved')).toBeTruthy();
    expect(card('r1').querySelector('[data-submission-note]')?.textContent).toContain('Please send the first 5,000.');
    expect(within(card('s1')).getByText('Running')).toBeTruthy();
    expect(card('s1').querySelector('a[data-submission-open]')?.getAttribute('href')).toBe('/cabs/st1');
    expect(container.querySelector('a button')).toBeNull();
    expect(within(card('x1')).getByText('Stopped')).toBeTruthy();
    expect(card('x1').querySelector('[data-submission-state]')).toBeNull();
    expect(card('x1').getAttribute('data-stopped')).toBe('true');
    expect(card('x1').textContent).toContain('It did not fail');
    expect(within(card('f1')).getByText('Failed')).toBeTruthy();
    expect(card('f1').querySelector('[data-submission-error]')?.textContent).toContain('Cannot allocate memory.');
    for (const id of ['r1', 's1', 'x1', 'f1']) expect(card(id).querySelector('[data-submission-cancel]')).toBeNull();
  });

  it('cancels a waiting submission and says so', async () => {
    const fetchMock = answers({
      '/api/hosted/session': () => ({ body: TESTER }),
      '/api/submissions': () => ({ body: { submissions: [list[0]!], counts: { pending: 1 } } }),
      '/api/submissions/p1/cancel': () => ({ body: sub({ id: 'p1', state: 'cancelled' }) }),
    });
    await mount(SubmissionsPage, '/submissions', '/submissions');
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel the submission' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => String(url) === '/api/submissions/p1/cancel' && (init as RequestInit).method === 'POST')).toBe(true));
    expect(await screen.findByText('Submission cancelled.')).toBeTruthy();
  });

  it('says it is only on the hosted workstation when the server has no such endpoint', async () => {
    answers({});
    await mount(SubmissionsPage, '/submissions', '/submissions');
    expect(await screen.findByText('This page is only on the hosted workstation.')).toBeTruthy();
  });

  it('shows an empty list as words, and offers everything the account sent when only the open ones are empty', async () => {
    answers({ '/api/hosted/session': () => ({ body: TESTER }), '/api/submissions': () => ({ body: { submissions: [], counts: { rejected: 2 } } }) });
    await mount(SubmissionsPage, '/submissions', '/submissions');
    expect((await screen.findByRole('radio', { name: 'All' })).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(await screen.findByRole('radio', { name: 'Open (0)' }));
    expect(await screen.findByText(/Nothing is waiting/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show everything you sent' })).toBeTruthy();
  });
});

describe("the operator's page", () => {
  const OVERVIEW = {
    hardware: { gpu: { name: 'NVIDIA GeForce RTX 4090', memory_total_mib: 24564, memory_used_mib: 9210, utilization_percent: 37 }, cpu: { threads: 64, load_1m: 3.2, load_percent: 5 }, memory: { total_mib: 128000, available_mib: 71400 }, disk: { free_gib: 812.4 } },
    queue: { pending: 2, approved: 0, started: 1, pending_seconds: 3600 }, accounts: { active: 3, limit: 8 },
  };
  const queue = [
    sub({ id: 'a1', title: 'Peptide docking: Ubiquitin + HKLVQ', owner: { id: 3, username: 'alice' }, created_at: ago(40), queue: { position: 1, ahead_seconds: 0 }, estimate: estimate({ cost: { gpu_hours: 0, cpu_core_hours: 0.1, energy_kwh: 0.001, money: { amount: 0.07, currency: 'BRL', basis: '0.85 per kWh' } }, warnings: ['Takes about 1 h of sampling.'] }) as never }),
    sub({ id: 'b2', title: 'Screen: 12,000 molecules', kind: 'screen', owner: { id: 5, username: 'bruno' }, created_at: ago(5), queue: { position: 2, ahead_seconds: 1800 } }),
    sub({ id: 'c3', title: 'Boltz-2 on 40 molecules', kind: 'screen', owner: { id: 5, username: 'bruno' }, state: 'started', created_at: ago(500), started_at: ago(480), limits: { deadline_seconds: 5400 }, result: { run_id: 'run-9' } }),
  ];
  const table = (over: Record<string, ReturnType<Parameters<typeof answers>[0][string]>> = {}) => ({
    '/api/hosted/session': () => ({ body: OPERATOR }),
    '/api/operator/overview': () => ({ body: OVERVIEW }),
    '/api/operator/submissions': () => ({ body: { submissions: queue, counts: { pending: 2, started: 1 } } }),
    ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, () => v])),
  });

  it('gives the scrollable decision history a labelled keyboard stop', async () => {
    const past = sub({ id: 'done', state: 'rejected', decided_at: ago(5) });
    answers(table({ '/api/operator/submissions': { body: { submissions: [past], counts: { rejected: 1 } } } }));
    const { container } = await mount(OperatorPage, '/operator', '/operator');
    const history = await waitFor(() => {
      const el = container.querySelector('[data-operator-history]')?.closest('[role="region"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(history.tabIndex).toBe(0);
    expect(history.getAttribute('aria-labelledby')).toBe('operator-history');
    expect(container.querySelector('#operator-history')?.textContent).toBeTruthy();
  });

  it('pins a physical device, refuses invalid limits, and only commits a successful approval', async () => {
    const gpu = { index: 1, memory_mib: 24576, free_mib: 19900, name: 'Test card', temperature: 29, load: 2, state: 'ready', revision: '1234567890abcdef' };
    const inventory = { nodes: [{ id: 'test', online: true, checked: 1234567, engines: ['autodock-gpu'], gpus: [gpu], ram_mib: 10240, cpu_threads: 12, available_mib: 8192, scratch_free_gib: 124 }], minimum_mib: { 'autodock-gpu': 512 }, as_of: 1234567 };
    const fetchMock = answers(table({
      '/api/hosted/session': { body: { ...OPERATOR, placement: true } },
      '/api/operator/devices': { body: inventory },
      '/api/operator/submissions/b2/approve': { body: sub({ id: 'b2', state: 'approved', placement: 'test:1' }) },
    }));
    const { container } = await mount(OperatorPage, '/operator', '/operator');
    expect(await screen.findByText('Test card')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Most free' }));
    expect((container.querySelector('[data-device] input') as HTMLInputElement).checked).toBe(true);
    await userEvent.click(within(container.querySelector('[data-review-card="b2"]') as HTMLElement).getByRole('button', { name: /^Approve/ }));
    const dialog = await screen.findByRole('dialog');
    const limit = within(dialog).getByRole('textbox', { name: /Time limit/ });
    await userEvent.type(limit, 'forty');
    const confirm = within(dialog).getByRole('button', { name: /Approve on Test · GPU 1/ });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await userEvent.clear(limit);
    await userEvent.click(within(dialog).getByRole('button', { name: /Approve on Test · GPU 1/ }));
    const approved = () => fetchMock.mock.calls.find(([url]) => String(url) === '/api/operator/submissions/b2/approve');
    await waitFor(() => expect(approved()).toBeTruthy());
    expect(JSON.parse(String((approved()![1] as RequestInit).body))).toEqual({ target: 'test:1@1234567890abcdef' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Automatic' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the machine, then the queue as cards that make the cost readable at a glance, then what runs', async () => {
    answers(table());
    const { container } = await mount(OperatorPage, '/operator', '/operator');
    expect(await screen.findByRole('heading', { name: "Operator's page" })).toBeTruthy();
    const strip = await waitFor(() => {
      const el = container.querySelector('[data-operator-overview]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(strip.textContent).toContain('NVIDIA GeForce RTX 4090');
    expect(strip.textContent).toContain('37% busy');
    expect(container.querySelector('[data-placement]')).toBeNull();
    expect(strip.textContent).toContain('2 jobs');
    const cards = [...container.querySelectorAll('[data-review-card]')];
    expect(cards.map((c) => c.getAttribute('data-review-card'))).toEqual(['a1', 'b2']);
    const first = cards[0] as HTMLElement;
    expect(first.textContent).toContain('@alice');
    expect(first.querySelector('[data-estimate-cell="money"]')?.textContent).toContain('0.07 BRL');
    expect(cards[1]!.querySelector('[data-estimate-cell="money"]')?.textContent).toContain('Not priced');
    expect(first.textContent).toContain('Takes about 1 h of sampling.');
    expect(cards[1]!.querySelector('[data-queue-ahead]')?.textContent).toMatch(/1 job ahead/);
    expect(container.querySelector('[data-running="c3"]')).toBeTruthy();
  });

  it('approves a job with a time limit in minutes (sent as seconds) and a note, and the card leaves the queue at once', async () => {
    // The server's list changes once the job is approved, as the real one does.
    let approved = false;
    const fetchMock = answers({
      ...table(),
      '/api/operator/submissions': () => ({ body: { submissions: queue.map((s) => (approved && s.id === 'a1' ? { ...s, state: 'approved' as const, queue: null } : s)), counts: { pending: 1, started: 1 } } }),
      '/api/operator/submissions/a1/approve': () => {
        approved = true;
        return { body: sub({ id: 'a1', state: 'approved' }) };
      },
    });
    const { container } = await mount(OperatorPage, '/operator', '/operator');
    await screen.findAllByRole('button', { name: /^Approve/ });
    await userEvent.click(within(container.querySelector('[data-review-card="a1"]') as HTMLElement).getByRole('button', { name: /^Approve/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Time limit/ }), '45');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Note for the owner/ }), 'Go ahead');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and start' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/operator/submissions/a1/approve')).toBe(true));
    const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/operator/submissions/a1/approve')!;
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ note: 'Go ahead', deadline_seconds: 2700 });
    await waitFor(() => expect(container.querySelector('[data-review-card="a1"]')).toBeNull());
  });

  it('rejects with a note, and stops a running job after asking', async () => {
    const fetchMock = answers(table({ '/api/operator/submissions/b2/reject': { body: sub({ id: 'b2', state: 'rejected' }) }, '/api/operator/submissions/c3/stop': { body: sub({ id: 'c3', stopped: true }) } }));
    const { container } = await mount(OperatorPage, '/operator', '/operator');
    await screen.findAllByRole('button', { name: /^Reject/ });
    await userEvent.click(within(container.querySelector('[data-review-card="b2"]') as HTMLElement).getByRole('button', { name: /^Reject/ }));
    const reject = await screen.findByRole('dialog');
    await userEvent.type(within(reject).getByRole('textbox', { name: /Note for the owner/ }), 'Too large');
    await userEvent.click(within(reject).getByRole('button', { name: 'Reject the job' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/operator/submissions/b2/reject')).toBe(true));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop the job' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/operator/submissions/c3/stop')).toBe(true));
  });

  it('works from the keyboard: j and k move between the waiting jobs, a opens the approval of the one in front, r the rejection', async () => {
    answers(table());
    const { container } = await mount(OperatorPage, '/operator', '/operator');
    await waitFor(() => expect(container.querySelectorAll('[data-review-card]')).toHaveLength(2));
    expect(container.querySelector('[data-review-card="a1"]')?.getAttribute('data-selected')).toBe('true');
    fireEvent.keyDown(window, { key: 'j' });
    await waitFor(() => expect(container.querySelector('[data-review-card="b2"]')?.getAttribute('data-selected')).toBe('true'));
    fireEvent.keyDown(window, { key: 'a' });
    expect(await screen.findByRole('dialog', { name: /Approve Screen: 12,000 molecules/ })).toBeTruthy();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.keyDown(window, { key: 'k' });
    fireEvent.keyDown(window, { key: 'r' });
    expect(await screen.findByRole('dialog', { name: /Reject Peptide docking/ })).toBeTruthy();
  });

  it('says so, and shows nothing of the queue, to an account that is not the operator', async () => {
    answers({ '/api/hosted/session': () => ({ body: TESTER }) });
    await mount(OperatorPage, '/operator', '/operator');
    expect(await screen.findByText(/This page is for the operator/)).toBeTruthy();
    expect(document.querySelector('[data-operator-queue]')).toBeNull();
  });

  it('shows an empty queue as words', async () => {
    answers({ ...table(), '/api/operator/submissions': () => ({ body: { submissions: [], counts: {} } }) });
    await mount(OperatorPage, '/operator', '/operator');
    expect(await screen.findByText('No job is waiting for approval.')).toBeTruthy();
  });
});
