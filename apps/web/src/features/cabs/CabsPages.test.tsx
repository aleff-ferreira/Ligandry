// The CABS-flex pages with the documents of the server: the studio (workflows, studies, the card that says CABS-flex is not installed), the new-study form (a peptide that is
// checked as it is typed, the estimate that follows the form) and a study (running, and finished with its tabs).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../shared/api';
import type * as ApiModule from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { CapabilitiesProvider } from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { CabsNewPage } from './CabsNewPage';
import { CabsStudioPage } from './CabsStudioPage';
import { CabsStudyPage } from './CabsStudyPage';

vi.mock('../../shared/shell', async (importOriginal) => ({ ...(await importOriginal<typeof ShellModule>()), useBreadcrumb: () => undefined }));
vi.mock('../../shared/api', async (importOriginal) => ({ ...(await importOriginal<typeof ApiModule>()), openStream: () => ({ close: () => undefined }) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ISO = '2026-12-17T10:00:00Z';
const CAPS = {
  installed: true, ready: true, reason: null, fixes: [], engine: 'toolchain', hosted: false, kinds: ['flex', 'peptide', 'dock'], presets: ['quick', 'standard', 'thorough'], modes: ['flexible', 'rigid'],
  citation: { authors: 'Nithin C', title: 'CABS-flex standalone 3', journal: 'Bioinformatics 2026', doi: '10.1093/bioinformatics/btag876' },
  also_cite: [{ authors: 'Heo L, Feig M', title: 'One bead per residue can describe all-atom protein structures', journal: 'Structure 2024', doi: '10.1016/j.str.2023.10.013', for: 'the all-atom rebuild' }],
  versions: { cabs: '3.0.26' }, modeller: false, cyclic: false,
};
const study = (over: Record<string, unknown> = {}) => ({
  id: 's1', kind: 'flex', name: 'Protein flexibility: Ubiquitin', status: 'done', stage: null, created_at: ISO, started_at: ISO, finished_at: ISO, job_id: null,
  target: { id: 't1', name: 'Ubiquitin' }, chains: ['A'], peptide: null, preset: 'quick', sizes: { residues: 76 }, estimate_seconds: 126, total_seconds: 98, error: null,
  headline: { models: 10, rmsf_median_A: 0.89, rmsf_max_A: 6.35, ca_rmsd_max_A: 3.2 }, ...over,
});
const stage = (id: string, seconds: number) => ({ id, label: id, seconds, resource: 'cpu', threads: 1 });
const ESTIMATE = {
  kind: 'cabs.flex', title: 'Protein flexibility', summary: '76 residues, 250 snapshots', seconds: { low: 88, typical: 126, high: 182 }, evidence: 'calibrated',
  stages: [stage('setup', 2), stage('build', 3), stage('sampling', 35), stage('cluster', 5), stage('reconstruct', 80), stage('analyse', 1)],
  hardware: { gpu: { needed: false, device: null, vram_mib: null, gpu_seconds: 0 }, cpu: { threads: 4, core_seconds: 370 }, memory_mib: 548, disk_mib: 9 },
  cost: { gpu_hours: 0, cpu_core_hours: 0.1, energy_kwh: 0.001, money: null }, notes: [], warnings: [],
};
const RESULT = {
  schema: 1, kind: 'flex', versions: { cabs: '3.0.26' }, input: { sha256: 'ab12', residues: 6, chains: ['A'] }, settings: { preset: 'quick', seed: 7, models: 2 }, command: ['-i', '/x/in.pdb'], timings_s: { setup: 0.5, sampling: 30 }, total_s: 98,
  residues: ['MET', 'GLN', 'ILE', 'PHE', 'VAL', 'LYS'].map((name, i) => ({ chain: 'A', number: i + 1, icode: '', name, label: `A${i + 1}`, rmsf_A: [0.5, 0.6, 0.5, 0.7, 3.1, 4.2][i], ss: i < 3 ? 'E' : 'C' })),
  rmsf: { min: 0.5, median: 0.65, mean: 1.6, max: 4.2 },
  models: [{ n: 1, file: 'models/model_01.pdb', ca_rmsd_to_input_A: 2.3, radius_of_gyration_A: 11.5, cluster_size: 55, cluster_fraction: 0.22 }, { n: 2, file: 'models/model_02.pdb', ca_rmsd_to_input_A: 2.8, ca_rmsd_to_first_A: 1.7, radius_of_gyration_A: 11.6, cluster_size: 43, cluster_fraction: 0.17 }],
  contacts: { cutoff_A: 5, min_separation: 4, models: 2, pairs: [[0, 4, 1, 1], [1, 5, 0.2, 1], [0, 5, 0.9, 0]] }, docking: null, landscape: null,
  files: [{ name: 'ensemble.pdb', kind: 'ensemble', bytes: 1200 }, { name: 'models/model_01.pdb', kind: 'model', bytes: 600 }], notices: [],
};

function routes(map: Record<string, unknown>) {
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (!(path in map)) throw new Error(`unmocked ${path}`);
    const hit = map[path];
    return { data: typeof hit === 'function' ? (hit as () => unknown)() : hit };
  }) as never);
}

async function mount(component: () => React.JSX.Element, path: string, routePath: string, flags: Record<string, boolean> | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } } });
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: routePath, component });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: [path] }) });
  const rendered = render(
    <QueryClientProvider client={qc}>
      <CapabilitiesProvider flags={flags ?? {}} loaded={flags !== null}>
        <TooltipProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </TooltipProvider>
      </CapabilitiesProvider>
    </QueryClientProvider>,
  );
  await router.load();
  return rendered;
}

describe('the studio', () => {
  it('shows the three workflows and each study with its status, kind, target and what it found', async () => {
    routes({ '/api/cabs/capabilities': CAPS, '/api/cabs/studies': { studies: [study(), study({ id: 's2', kind: 'dock', name: 'Peptide docking: Ubiquitin + HKLVQ', status: 'failed', headline: null, error: { code: 'E_CABS_FAILED', title: 'CABS-flex stopped without an answer.' } })], total: 2 } });
    const { container } = await mount(CabsStudioPage, '/cabs', '/cabs');
    expect(await screen.findByRole('heading', { name: 'See how a protein moves' })).toBeTruthy();
    expect([...container.querySelectorAll('[data-workflow]')].map((e) => e.getAttribute('data-workflow'))).toEqual(['flex', 'peptide', 'dock']);
    const done = await waitFor(() => {
      const row = container.querySelector('[data-study="s1"]');
      expect(row).toBeTruthy();
      return row as HTMLElement;
    });
    expect(done.getAttribute('data-study-status')).toBe('done');
    expect(within(done).getByText('Done')).toBeTruthy();
    expect(done.textContent).toContain('median 0.89 Å');
    expect(done.textContent).toContain('Ubiquitin · A');
    const failed = container.querySelector('[data-study="s2"]') as HTMLElement;
    expect(within(failed).getByText('Failed')).toBeTruthy();
    expect(failed.textContent).toContain('CABS-flex stopped without an answer.');
  });

  it('says so, and offers the install, when CABS-flex is not installed; the workflows are then closed with the reason', async () => {
    routes({
      '/api/cabs/capabilities': { ...CAPS, installed: false, ready: false, reason: { code: 'E_CABS_TOOL_MISSING', title: 'CABS-flex is not installed.', cause: 'The component was not found.' }, fixes: [{ id: 'install', label: 'Install CABS-flex', kind: 'install', component: 'cabs-flex' }] },
      '/api/cabs/studies': { studies: [], total: 0 },
    });
    const { container } = await mount(CabsStudioPage, '/cabs', '/cabs');
    expect(await screen.findByRole('heading', { name: 'CABS-flex is not installed' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Install CABS-flex' })).toBeTruthy();
    expect(container.querySelectorAll('[data-workflow-blocked]')).toHaveLength(3);
    expect(container.querySelector('[data-cabs-reason]')?.textContent).toContain('The component was not found.');
  });

  it('closes a workflow whose flag is off, with the reason, and says there are no studies yet', async () => {
    routes({ '/api/cabs/capabilities': CAPS, '/api/cabs/studies': { studies: [], total: 0 } });
    const { container } = await mount(CabsStudioPage, '/cabs', '/cabs', { cabs_flex: true, cabs_peptide: false, cabs_dock: true });
    await screen.findByText(/No studies yet/);
    expect(container.querySelector('[data-workflow="peptide"]')?.hasAttribute('data-workflow-blocked')).toBe(true);
    expect(container.querySelector('[data-workflow="flex"]')?.hasAttribute('data-workflow-blocked')).toBe(false);
  });
});

describe('the new-study form', () => {
  it('checks the peptide as it is typed, counts its residues and says which position is wrong', async () => {
    routes({ '/api/cabs/capabilities': CAPS, '/api/receptors': { rows: [], next_cursor: null, total: 0 } });
    const { container } = await mount(CabsNewPage, '/cabs/new?kind=peptide', '/cabs/new');
    const box = await screen.findByRole('textbox', { name: /Peptide sequence/ });
    await userEvent.type(box, 'HKXLV');
    expect(await screen.findByText(/Position 3 is “X”/)).toBeTruthy();
    expect(container.querySelector('[data-cabs-residue-count]')?.getAttribute('data-cabs-residue-count')).toBe('5');
    expect(container.querySelector('[data-cabs-submit]')?.getAttribute('aria-disabled') ?? container.querySelector('[data-cabs-submit]')?.hasAttribute('disabled')).toBeTruthy();
  });

  it('prices the request a moment after the last change and shows the card, with the warnings the server gave', async () => {
    routes({ '/api/cabs/capabilities': CAPS, '/api/receptors': { rows: [], next_cursor: null, total: 0 } });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ...ESTIMATE, kind: 'cabs.peptide', warnings: ['5,000 models were asked for but the simulation keeps 250 snapshots.'] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await mount(CabsNewPage, '/cabs/new?kind=peptide', '/cabs/new');
    await userEvent.type(await screen.findByRole('textbox', { name: /Peptide sequence/ }), 'HKLVQ');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled(), { timeout: 3000 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('/api/cabs/estimate');
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({ kind: 'peptide', peptide: { sequence: 'HKLVQ' }, preset: 'standard' });
    expect(await screen.findByText('5,000 models were asked for but the simulation keeps 250 snapshots.')).toBeTruthy();
    expect(screen.getByText('What this study would take')).toBeTruthy();
  });

  it('has no upper bound on the fields the server no longer caps', async () => {
    routes({ '/api/cabs/capabilities': CAPS, '/api/receptors': { rows: [], next_cursor: null, total: 0 } });
    await mount(CabsNewPage, '/cabs/new?kind=peptide', '/cabs/new');
    await screen.findByRole('textbox', { name: /Peptide sequence/ });
    expect(screen.getByRole('textbox', { name: /Peptide sequence/ }).hasAttribute('maxlength')).toBe(false);
    // Only the seed has a ceiling (2^31 - 1, what the engine takes); how many models, replicas, cycles and steps, and how long the peptide, are not capped here.
    const ceilings = screen.queryAllByText(/At most/);
    expect(ceilings).toHaveLength(1);
    expect(ceilings[0]!.textContent).toContain('2147483647');
  });
});

describe('a study', () => {
  it('while it runs, shows the six stages with where it is, the time left, and what it was priced at', async () => {
    routes({
      '/api/cabs/studies/{study_id}': { ...study({ status: 'running', stage: 'sampling', job_id: 'job-1', total_seconds: null, headline: null }), plan: {}, estimate: ESTIMATE, notes: [], notices: [], versions: null, timings: null, input: null },
      '/api/jobs/{id}': { job_id: 'job-1', progress: { phase: 'sampling', done: 300, total: 1000, indeterminate: false, elapsed_s: 40 }, status: 'running' },
      '/api/cabs/capabilities': CAPS,
    });
    const { container } = await mount(CabsStudyPage, '/cabs/s1', '/cabs/$studyId');
    await waitFor(() => expect(container.querySelector('[data-cabs-running]')).toBeTruthy());
    expect([...container.querySelectorAll('[data-stage]')].map((e) => [e.getAttribute('data-stage'), e.getAttribute('data-stage-state')])).toEqual([
      ['setup', 'done'], ['build', 'done'], ['sampling', 'running'], ['cluster', 'pending'], ['reconstruct', 'pending'], ['analyse', 'pending'],
    ]);
    expect(screen.getByRole('button', { name: 'Stop the study' })).toBeTruthy();
    expect(screen.getByText('Expected for this study')).toBeTruthy();
  });

  it('when it has finished, offers the tabs of what it found, and the three papers to cite', async () => {
    routes({
      '/api/cabs/studies/{study_id}': { ...study(), plan: {}, estimate: ESTIMATE, notes: [], notices: [], versions: null, timings: null, input: null },
      '/api/cabs/studies/{study_id}/result': RESULT,
      '/api/cabs/capabilities': CAPS,
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('ATOM      1  CA  MET A   1       0.000   0.000   0.000  1.00  1.00           C\nEND\n', { status: 200 }));
    await mount(CabsStudyPage, '/cabs/s1', '/cabs/$studyId');
    expect(await screen.findByRole('heading', { name: 'Protein flexibility: Ubiquitin' })).toBeTruthy();
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Overview', 'Flexibility', 'Ensemble', 'Contacts', 'Files', 'Provenance']);
    expect(await screen.findByText('Median fluctuation')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Flexibility' }));
    expect(await screen.findByText('Fluctuation of each residue')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Provenance' }));
    const cites = await screen.findByText('How to cite');
    expect(cites).toBeTruthy();
    expect(document.querySelectorAll('[data-citation]')).toHaveLength(2);
    expect(document.querySelector('a[href="https://doi.org/10.1016/j.str.2023.10.013"]')).toBeTruthy();
  });

  it('shows the Landscape tab only when the result has a landscape, and nothing at all when it has none', async () => {
    const landscape = { snapshots: 2500, replicas: 10, unit: 'CABS interaction energy, lower is tighter', points: [[1, -60, 1], [20, -30, 2]], best: { energy: -60, peptide_rmsd_A: 1 }, funnel: { lowest: 100, within_3A: 0.2, within_5A: 0.3, median_rmsd_A: 9.1 }, energy_range: [-60, 0], models: [{ n: 1, peptide_rmsd_A: 0, energy: -60 }] };
    const dock = { ...RESULT, kind: 'dock', contacts: null, landscape, docking: { peptide_chains: ['P'], receptor_chains: ['A'], per_model: [{ n: 1, receptor_residues: ['A44'], pairs: [['P1', 'A44', 3.2]] }], hotspots: [{ label: 'A44', fraction: 1 }] } };
    routes({ '/api/cabs/studies/{study_id}': { ...study({ kind: 'dock' }), plan: {}, estimate: ESTIMATE, notes: [], notices: [], versions: null, timings: null, input: null }, '/api/cabs/studies/{study_id}/result': dock, '/api/cabs/capabilities': CAPS });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('END\n', { status: 200 }));
    await mount(CabsStudyPage, '/cabs/s1?tab=landscape', '/cabs/$studyId');
    expect(await screen.findByText('Binding landscape')).toBeTruthy();
    expect(document.querySelector('[data-cabs-funnel]')?.textContent).toContain('Within 3 Å');
    cleanup();
    routes({ '/api/cabs/studies/{study_id}': { ...study({ kind: 'dock' }), plan: {}, estimate: ESTIMATE, notes: [], notices: [], versions: null, timings: null, input: null }, '/api/cabs/studies/{study_id}/result': { ...dock, landscape: null }, '/api/cabs/capabilities': CAPS });
    await mount(CabsStudyPage, '/cabs/s1', '/cabs/$studyId');
    await screen.findAllByRole('tab');
    expect(screen.queryByRole('tab', { name: 'Landscape' })).toBeNull();
  });
});
