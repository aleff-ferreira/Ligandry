import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api, recordQuery, runQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { RecordPage } from './RecordPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
}));

const RUN_ID = 'run-record-test';

describe('RecordPage', () => {
  it('merges observed scalar and tool versions safely, shows GNINA 1.3 citation and wheel provenance without crashing on nested objects', async () => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } },
    });
    qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Record Test', status: 'finished' } as never);
    qc.setQueryData(recordQuery(RUN_ID).queryKey, {
      run_id: RUN_ID,
      plan_hash: 'a'.repeat(64),
      record_hash: 'b'.repeat(64),
      sealed_at: '2026-11-26T17:00:00Z',
      plan: { plan_id: '0123456789ab', plan_hash: 'a'.repeat(64), sentence_plain: 'Docked 1 molecule.' },
      sentence: [],
      sentence_plain: 'Docked 1 molecule.',
      methods: 'Docking used GNINA.',
      citations: [
        {
          engine: 'GNINA',
          text: 'McNutt A. T., Li Y., Meli R., Aggarwal R., Koes D. R. GNINA 1.3: the next increment in molecular docking with deep learning. J. Cheminform. 17, 28 (2025).',
          bibtex: '@article{mcnutt2025gnina, year={2025}}',
        },
      ],
      environment: {
        host: { arch: 'x86_64', distro_version: '24.04', gpus: ['RTX 5070'] },
        components: [
          { id: 'ligandry', version: '0.3.6', sha256: 'c1d2e3f4'.repeat(8), source: 'installed wheel' },
          { id: 'boltz2', version: 'Boltz 2.2.1', sha256: null, source: 'installed' },
        ],
      },
      observed: {
        versions: {
          gnina: 'v1.3.3',
          tools: { meeko: '0.8.0', rdkit: '2024.03.5' },
          autogrid: { version: '4.2.6' },
        },
      },
      inputs: {
        receptor: { filename: 'tr.pdb', sha256: 'd'.repeat(64) },
        library: { name: 'Test Lib', sha256: 'e'.repeat(64) },
      },
      commands: [{ engine: 'gnina', argv: ['gnina', '--seed', '42'] }],
      seeds: [],
      decisions: [],
      acks: [],
      policies: [],
    } as never);

    const root = createRootRoute({ component: () => <Outlet /> });
    const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/record', component: RecordPage });
    const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
    const router = createRouter({
      routeTree: root.addChildren([page, stub]),
      history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/record`] }),
    });

    const { container } = render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await router.load();
    await screen.findByText('Docked 1 molecule.');

    expect(container.textContent).toContain('v1.3.3');
    expect(container.textContent).toContain('Boltz 2.2.1');
    expect(container.textContent).toContain('0.8.0');
    expect(container.textContent).toContain('GNINA 1.3');
    expect(container.querySelector('[data-record-provenance]')?.textContent).toContain('installed wheel');
    expect(container.querySelector('[data-record-provenance]')?.textContent).toContain('sha256:c1d2e3f4c1d2');
  });

  it('does not let stale torch string in observed.versions.boltz2 overwrite valid Boltz 2.2.1 component version', async () => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } },
    });
    qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Boltz Torch Guard', status: 'finished' } as never);
    qc.setQueryData(recordQuery(RUN_ID).queryKey, {
      run_id: RUN_ID,
      plan_hash: 'a'.repeat(64),
      record_hash: 'b'.repeat(64),
      sealed_at: '2026-11-26T17:00:00Z',
      plan: { plan_id: '0123456789ab', plan_hash: 'a'.repeat(64), sentence_plain: 'Predicted 1 complex.' },
      sentence: [],
      sentence_plain: 'Predicted 1 complex.',
      methods: 'Prediction used Boltz-2.',
      citations: [],
      environment: {
        host: { arch: 'x86_64', distro_version: '24.04', gpus: ['RTX 5070'] },
        components: [
          { id: 'ligandry', version: '0.3.6', sha256: null, source: 'git checkout' },
          { id: 'boltz2', version: 'Boltz 2.2.1', sha256: null, source: 'installed' },
          { id: 'gnina', version: 'v1.3.3', sha256: null, source: 'installed' },
        ],
      },
      observed: {
        versions: {
          boltz2: 'torch 2.8.0+cu128',
          gnina: null,
          tools: { meeko: '0.8.0', rdkit: '2024.03.5' },
          autogrid: { version: '4.2.6' },
        },
      },
      inputs: {
        receptor: { filename: 'tr.pdb', sha256: 'd'.repeat(64) },
        library: { name: 'Test Lib', sha256: 'e'.repeat(64) },
      },
      commands: [],
      seeds: [],
      decisions: [],
      acks: [],
      policies: [],
    } as never);

    const root = createRootRoute({ component: () => <Outlet /> });
    const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/record', component: RecordPage });
    const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
    const router = createRouter({
      routeTree: root.addChildren([page, stub]),
      history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/record`] }),
    });

    const { container } = render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await router.load();
    await screen.findByText('Predicted 1 complex.');

    expect(container.textContent).toContain('Boltz 2.2.1');
    expect(container.textContent).not.toContain('torch 2.8.0+cu128');
    expect(container.textContent).toContain('v1.3.3');
    expect(container.textContent).toContain('0.8.0');
  });
});

// ---- F260, F208: the shapes the real server sends -------------------------------------------------------------------------------
/** A finished one-engine screen as `GET /api/runs/{id}/record` answers it (fake engine; the host is a Record sealed before F260 was fixed). */
function realRecord(over: Record<string, unknown> = {}) {
  return {
    run_id: RUN_ID,
    plan_hash: 'a'.repeat(64),
    record_hash: 'b'.repeat(64),
    sealed_at: '2026-11-26T17:00:00Z',
    plan: { plan_id: '0123456789ab', plan_hash: 'a'.repeat(64) },
    sentence: [],
    sentence_plain: 'Docked 3 molecules.',
    methods: 'Docking used a test engine.',
    citations: [],
    environment: {
      host: {
        os: 'linux',
        distro: 'ubuntu',
        arch: 'x86_64',
        wsl: true,
        gpus: [{ index: 0, name: 'NVIDIA GeForce RTX 5070 Laptop GPU', memory_mb: 8151, driver: '592.02', compute_cap: '12.0' }],
        glibc: '2.39',
        distro_version: 'ubuntu',
        driver: null,
        prefix: '<ligandry>',
      },
      components: [{ id: 'ligandry', version: '0.3.7', sha256: null, source: 'git checkout' }],
    },
    inputs: {
      receptor: { id: null, filename: 'rec.pdb', sha256: 'c'.repeat(64) },
      library: { id: null, name: null, sha256: null, total: null, selected: null },
    },
    commands: [],
    seeds: {},
    effective_seeds: { apifake: [] },
    decisions: [],
    acks: [],
    policies: [],
    ...over,
  };
}

async function mountRecord(record: unknown, { verify }: { verify?: unknown } = {}) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  vi.restoreAllMocks();
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false }, mutations: { retry: false } },
  });
  qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Record Test', status: 'done' } as never);
  qc.setQueryData(recordQuery(RUN_ID).queryKey, record as never);
  const postSpy = vi.spyOn(api, 'POST').mockResolvedValue({ data: verify ?? {}, error: undefined, response: new Response(null, { status: 200 }) } as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/record', component: RecordPage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({
    routeTree: root.addChildren([page, stub]),
    history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/record`] }),
  });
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
  await screen.findByText('Docked 3 molecules.');
  return { ...rendered, postSpy, router, qc };
}

describe('RecordPage against the real record document', () => {
  it('distinguishes assignments from the coordinator, preserving GPU zero and the runtime digest', async () => {
    const runtime = 'sha256:' + '9'.repeat(64);
    const { container } = await mountRecord(realRecord({ observed: { execution_nodes: {
      'gnina/first': { node: 'alpha', gpu: { index: 0, name: 'Example GPU', driver: '123' }, runtime, gpu_checked_at: 1797550000 },
      'gnina/second': { node: 'coordinator' },
      'gnina/incomplete': { node: 'beta', gpu: { index: '0' } },
    } } }));
    const panel = container.querySelector('[data-record-hardware]');
    expect(panel?.textContent).toContain('gnina/first');
    expect(panel?.textContent).toContain('Alpha');
    expect(panel?.textContent).toContain('GPU 0 · Example GPU');
    expect(panel?.textContent).toContain('Coordinator');
    expect(panel?.textContent).not.toContain('incomplete');
    expect(panel?.textContent).toContain(runtime);
    expect(panel?.textContent).toContain('GPU verified');
    expect(screen.getByText('Coordinator fingerprint')).toBeTruthy();
  });

  it('F260: prints the GPU and driver of a Record whose host lists GPU objects, never [object Object]', async () => {
    const { container } = await mountRecord(realRecord());
    expect(container.querySelector('[data-record-hardware]')).toBeNull();
    const hostText = container.querySelector('[data-record-host]')?.textContent ?? '';
    expect(container.textContent).not.toContain('[object Object]');
    expect(hostText).toContain('NVIDIA GeForce RTX 5070 Laptop GPU');
    expect(hostText).toContain('driver 592.02');
  });

  it('F208: a molecule set the Record never held is "not recorded", not a warning, and each input gets its own verdict row', async () => {
    // POST /record/verify of a screen started from molecules typed in: the protein matches, the library has nothing to compare.
    const { container, postSpy } = await mountRecord(realRecord(), {
      verify: { receptor: { matches: true, sha256_now: 'c'.repeat(64) }, library: { matches: null } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify input hashes' }));
    await waitFor(() => expect(postSpy).toHaveBeenCalled());
    await screen.findByText('All recorded input hashes match the files on disk.');
    expect(container.textContent).not.toContain('check the reported file status');
    const target = container.querySelector('[data-verify-row="target"]')!;
    expect(target.textContent).toContain('Matches');
    expect(target.textContent).toContain('cccccc');
    expect(container.querySelector('[data-verify-row="library"]')!.textContent).toContain('Not recorded');
  });

  it('F208: a changed or missing protein file is a heads-up that names the file, with the hash now', async () => {
    const { container, postSpy } = await mountRecord(realRecord(), {
      verify: { receptor: { matches: false, sha256_now: 'd'.repeat(64) }, library: { matches: null } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify input hashes' }));
    await waitFor(() => expect(postSpy).toHaveBeenCalled());
    await screen.findByText(/no longer matches the Record/);
    const target = container.querySelector('[data-verify-row="target"]')!;
    expect(target.textContent).toContain('Differs from the Record');
    expect(target.textContent).toContain('rec.pdb');
    expect(target.textContent).toContain('dddddd');
  });

  it('F208: a protein file that is gone says so', async () => {
    const { container, postSpy } = await mountRecord(realRecord(), {
      verify: { receptor: { matches: false, sha256_now: null }, library: { matches: null } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify input hashes' }));
    await waitFor(() => expect(postSpy).toHaveBeenCalled());
    await screen.findByText(/no longer matches the Record/);
    expect(container.querySelector('[data-verify-row="target"]')!.textContent).toContain('File not found');
  });

  it('F208: an engine without a seed shows "no seed recorded", never "seed 0 (plan)"', async () => {
    const { container } = await mountRecord(realRecord({ seeds: { apifake: [] }, effective_seeds: { apifake: [] } }));
    const row = container.querySelector('[data-record-seed="apifake"]')!;
    expect(row.textContent).toContain('No seed recorded');
    expect(row.textContent).not.toMatch(/\b0\b/);
  });

  it('F208: every planned seed is listed, with what the engine reported beside it', async () => {
    const { container } = await mountRecord(realRecord({ seeds: { apifake: [11, 22, 33] }, effective_seeds: { apifake: [22] } }));
    const row = container.querySelector('[data-record-seed="apifake"]')!;
    expect(row.textContent).toContain('Planned: 11, 22, 33');
    expect(row.textContent).toContain('Reported by the engine: 22');
  });

  it('F205: the notes typed for one screen are not carried to the next screen, where they could be saved into its Record', async () => {
    const { router, qc } = await mountRecord(realRecord({ notes: { text: 'alpha notes', tags: [] } }));
    const notes = () => screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement;
    await waitFor(() => expect(notes().value).toBe('alpha notes'));
    fireEvent.change(notes(), { target: { value: 'alpha notes, edited' } });

    // "Find screen" in the command palette: the same page component, another screen whose Record has no notes.
    qc.setQueryData(runQuery('other-screen').queryKey, { id: 'other-screen', name: 'Other', status: 'done' } as never);
    qc.setQueryData(recordQuery('other-screen').queryKey, realRecord({ run_id: 'other-screen', sentence_plain: 'Docked the other screen.', notes: undefined }) as never);
    void router.navigate({ to: '/screens/$id/record', params: { id: 'other-screen' } });
    await screen.findByText('Docked the other screen.');
    expect(notes().value).toBe('');
  });

  it('F208: a seed of the legacy list shape still prints', async () => {
    const { container } = await mountRecord(realRecord({ seeds: [{ engine: 'gnina', value: 4242, source: 'plan' }] }));
    expect(container.querySelector('[data-record-seed="gnina"]')!.textContent).toContain('4242');
  });
});
