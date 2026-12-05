// Unit tests for RESULTS (UX_SPEC 6.3: AC-RESULTS-01, AC-RESULTS-02, AC-RESULTS-04, AC-RESULTS-05, AC-RESULTS-06, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, resultSummaryQuery, resultsQuery, runQuery } from '../../shared/api';
import { parseAggregates, resultAggregatesQuery } from '../../shared/charts';
import { unexplainedDisabledControls } from '../../shared/plan';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ResultsPage } from './ResultsPage';
import { vi } from 'vitest';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  useRunBanner: () => undefined,
  useSearchFocus: () => undefined,
}));

const RUN_ID = 'run-test-results';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 480 });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 960 });
});

async function mountResults(rows: unknown[], summaryOverride?: unknown, aggregates?: unknown, columns: unknown[] = [
  { id: 'autodock_dg', label: 'AutoDock-GPU dG', engine: 'autodock-gpu', unit: 'kcal/mol', kind: 'energy', primary: true },
], runOverride?: Record<string, unknown>) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  window.history.replaceState(null, '', `/screens/${RUN_ID}/results`);
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } },
  });
  qc.setQueryData(runQuery(RUN_ID).queryKey, {
    id: RUN_ID,
    name: 'Test Screen',
    status: 'finished',
    ...runOverride,
  } as never);
  qc.setQueryData(
    resultSummaryQuery(RUN_ID).queryKey,
    (summaryOverride ?? {
      text: 'Summary of docked molecules.',
      comparable: ['AutoDock-GPU free energy'],
      not_comparable: ['GNINA CNNscore vs AutoDock-GPU kcal/mol'],
      histogram: { bins: [-10, -9, -8, -7], counts: [2, 5, 3, 1] },
    }) as never,
  );
  if (aggregates) qc.setQueryData(resultAggregatesQuery(RUN_ID).queryKey, parseAggregates(aggregates));
  qc.setQueryData(resultsQuery(RUN_ID, { q: undefined }).queryKey, {
    columns,
    rows,
    total: rows.length,
  } as never);

  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results', component: ResultsPage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({
    routeTree: root.addChildren([page, stub]),
    history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/results`] }),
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
  await screen.findByRole('heading', { name: 'Results' });
  return { ...rendered, router };
}

describe('ResultsPage', () => {
  it('uses the actual structure-confidence quantity across columns, charts and the reading guide', async () => {
    const name = 'Boltz-2 structure confidence';
    const description = 'Higher values indicate greater structural confidence.';
    const values = [0.882, 0.895, 0.911];
    const rows = values.map((value, rank) => ({
      ligand: 'state-' + rank, rank: rank + 1,
      engines: { boltz2: { status: 'done', score: { state: 'value', value, unit: 'confidence', direction: 'higher_better' } } },
    }));
    const aggregates = {
      engines: ['boltz2'], n: 3, top_n: 3, row_cap: 100,
      distribution: { boltz2: { edges: [0.88, 0.90, 0.92], counts: [2, 1], n: 3, unit: 'confidence', direction: 'higher_better' } },
      size: { boltz2: { n: 3, names: rows.map((r) => r.ligand), points: values.map((v, i) => [i + 3, v]) } },
    };
    const cols = [{ id: 'boltz2', engine: 'boltz2', label: name, description, unit: 'confidence', direction: 'higher_better', primary: true }];
    const { container } = await mountResults(rows, { text: 'Completed.' }, aggregates, cols);
    const header = await screen.findByRole('columnheader', { name: /Boltz-2 structure confidence/ });
    expect(header.textContent).toContain('higher ranks first');
    expect(container.textContent).not.toContain('structure confidence (confidence)');
    expect(container.textContent).toContain(description);
    expect(container.textContent).toContain('0.88 to 0.92 confidence');
    expect(screen.getByRole('option', { name: /state-0: 3, .*confidence/ })).toBeTruthy();
    expect(container.textContent).not.toContain('kcal/mol');
  });

  it('prints the free-bond count the real server sends as a plain number, never "not known yet" beside a chart drawn from the same numbers', async () => {
    const real = (ligand: string, rank: number, free: number) => ({
      ligand, rank, status: 'done',
      flex: { mode: 'flexible', free_bonds: free, engine_confirmed: { 'autodock-gpu': { value: free, basis: 'engine' } }, rdkit: 1, frozen_by_user: 0, flags: [], valid: true, basis: 'audit' },
      scores: { autodock_dg: { state: 'value', value: -6.9, unit: 'kcal/mol', basis: 'autodock-gpu' } },
    });
    const { container } = await mountResults([real('lig-a', 1, 5), real('lig-b', 2, 4)]);
    expect((container.querySelector('[data-result-row="lig-a"]') as HTMLElement).textContent).toContain('5 free bonds');
    expect((container.querySelector('[data-result-row="lig-b"]') as HTMLElement).textContent).toContain('4 free bonds');
    expect(container.textContent).not.toContain('not known yet');
  });

  it('says on the page, not only in a toast, that the evaluation limit ended the searches before the engine\'s own convergence test', async () => {
    const row = (ligand: string, rank: number, capped: boolean) => ({
      ligand, rank, status: 'done',
      engines: { 'autodock-gpu': { status: 'done', score: { state: 'value', value: -6.9, unit: 'kcal/mol', direction: 'lower_better' }, notices: capped ? [`ADG-NOT-CONVERGED:${ligand}`] : [] } },
    });
    const { container } = await mountResults([row('lig-a', 1, true), row('lig-b', 2, true), row('lig-c', 3, false)]);
    expect(screen.getByText('The evaluation limit ended 2 of 3 searches before the engine\'s own convergence test was met.')).toBeTruthy();
    expect(container.querySelector('[data-search-budget="autodock-gpu"]')!.textContent).toMatch(/can change, in either direction, with a larger search budget/);
    expect(container.textContent).not.toMatch(/\{\w+\}/);
  });

  it('prints no search-budget banner when no search was capped', async () => {
    const { container } = await mountResults([{ ligand: 'lig-a', rank: 1, status: 'done', engines: { 'autodock-gpu': { status: 'done', score: { state: 'value', value: -6.9, unit: 'kcal/mol' }, notices: [] } } }]);
    expect(container.querySelector('[data-search-budget]')).toBeNull();
  });

  it('AC-RESULTS-01, AC-RESULTS-05, AC-RESULTS-06 & AC-NEW-04: renders all 8 Figure states, struck-through ENGINE_DISAGREES row, ScoreHistogram with table twin, and leaves zero unexplained disabled controls', async () => {
    const eightRows = [
      { rank: 1, ligand: 'lig-value', status: 'done', control: 'binder', scores: { autodock_dg: { state: 'value', value: -9.4, unit: 'kcal/mol', basis: 'autodock-gpu' } } },
      { rank: 2, ligand: 'lig-zero', status: 'done', scores: { autodock_dg: { state: 'zero', value: 0, unit: 'kcal/mol', basis: 'autodock-gpu' } } },
      { rank: 3, ligand: 'lig-estimated', status: 'done', scores: { autodock_dg: { state: 'estimated', value: -8.1, unit: 'kcal/mol', basis: 'heuristic' } } },
      { rank: null, ligand: 'lig-pending', status: 'running', scores: { autodock_dg: { state: 'pending', basis: 'autodock-gpu' } } },
      { rank: null, ligand: 'lig-na', status: 'skipped', scores: { autodock_dg: { state: 'not_applicable', reason: 'Skipped by policy', basis: 'autodock-gpu' } } },
      { rank: null, ligand: 'lig-missing', status: 'done', scores: { autodock_dg: { state: 'missing', reason: 'Not reported', basis: 'autodock-gpu' } } },
      { rank: null, ligand: 'lig-nonfinite', status: 'failed', scores: { autodock_dg: { state: 'nonfinite', raw: 'NaN', basis: 'autodock-gpu' } } },
      { rank: null, ligand: 'lig-failed', status: 'failed', scores: { autodock_dg: { state: 'failed', reason: 'Engine exited 1', basis: 'autodock-gpu' } } },
      { rank: null, ligand: 'lig-disagrees', status: 'done', invalid: 'ENGINE_DISAGREES', scores: { autodock_dg: { state: 'value', value: -8.7, unit: 'kcal/mol', basis: 'autodock-gpu' } } },
    ];

    const { container } = await mountResults(eightRows);

    for (const st of ['value', 'zero', 'estimated', 'missing', 'not_applicable', 'nonfinite', 'pending', 'failed']) {
      expect(container.querySelector(`[data-figure-state="${st}"]`)).toBeTruthy();
    }

    const disagreeRow = container.querySelector('[data-result-row="lig-disagrees"]');
    expect(disagreeRow?.querySelector('[data-invalid="ENGINE_DISAGREES"]')).toBeTruthy();

    // Histogram renders and toggles to its table twin (AC-RESULTS-06).
    expect(container.querySelector('[data-score-histogram]')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    expect(container.querySelector('[data-chart-frame] table')).toBeTruthy();

    // Status filter displays active filter chip and Clear filters resets it (AC-RESULTS-04).
    fireEvent.click(screen.getByRole('radio', { name: /Problems/i }));
    expect(container.querySelector('[data-active-filter]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Clear filters/i }));
    expect(container.querySelector('[data-active-filter]')).toBeNull();

    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('AC-RESULTS-02: caps rendered DOM rows via virtualisation even when 5,000 rows are loaded', async () => {
    const manyRows = Array.from({ length: 5000 }, (_, i) => ({
      rank: i + 1,
      ligand: `mol-${i + 1}`,
      status: 'done',
      scores: { autodock_dg: { state: 'value', value: -7.5, unit: 'kcal/mol', basis: 'autodock-gpu' } },
    }));

    const { container } = await mountResults(manyRows);
    const renderedNodes = container.querySelectorAll('[data-result-row]');
    expect(renderedNodes.length).toBeGreaterThan(0);
    expect(renderedNodes.length).toBeLessThanOrEqual(80);
  });

  const finalDoc = (named: boolean) => ({
    engines: ['gnina', 'autodock-gpu'],
    n: 4,
    top_n: 20,
    row_cap: 20000,
    distribution: {
      gnina: { edges: [3, 4, 5], counts: [2, 2], n: 4, unit: null, direction: 'higher_better', control: null, control_band: null },
      'autodock-gpu': { edges: [-10, -9, -8, -7, -6], counts: [1, 1, 1, 1], n: 4, unit: 'kcal/mol', direction: 'lower_better', control: null, control_band: null },
    },
    size: {
      'autodock-gpu': {
        n: 4,
        points: [[2, -9.1], [5, -8.2], [6, -7.3], [9, -6.1]],
        names: named ? ['lig-a', 'lig-b', 'lig-c', 'lig-d'] : null,
        bins2d: null,
        slope_per_bond: { value: 0.3, basis: 'the torsional coefficient of the scoring function' },
      },
    },
  });
  const mk = (ligand: string, rank: number, score: number, free: number) => ({
    rank,
    ligand,
    status: 'done',
    flex: { mode: 'flexible', free, label: `${free} free bonds` },
    scores: { autodock_dg: { state: 'value', value: score, unit: 'kcal/mol', basis: 'autodock-gpu' } },
  });
  const rows4 = [mk('lig-a', 1, -9.1, 2), mk('lig-b', 2, -8.2, 5), mk('lig-c', 3, -7.3, 6), mk('lig-d', 4, -6.1, 9)];

  it('draws one lane per engine from the server numbers, filters the table from a typed range and picks a row from the free-bonds chart', async () => {
    const { container } = await mountResults(rows4, { text: 'Summary.', histogram: { bins: [-10], counts: [4] } }, finalDoc(true));

    // The primary column's engine leads, whatever order the server listed them in.
    const lanes = container.querySelectorAll('[data-landscape-lane]');
    expect([...lanes].map((l) => l.getAttribute('data-landscape-lane'))).toEqual(['ad', 'gn']);

    // A typed range shows its exact count from the rows the page holds, then filters the table.
    fireEvent.change(screen.getByLabelText('Min score'), { target: { value: '-9' } });
    fireEvent.change(screen.getByLabelText('Max score'), { target: { value: '-7' } });
    expect(container.querySelector('[data-live-count]')!.textContent).toBe('2 of 4 molecules · −9.0 to −7.0 kcal/mol');
    fireEvent.click(screen.getByRole('button', { name: 'Filter range' }));
    expect(container.querySelector('[data-active-filter]')).toBeTruthy();
    expect(container.querySelector('[data-result-row="lig-d"]')).toBeNull();
    expect(container.querySelector('[data-result-row="lig-a"]')).toBeNull();
    expect(container.querySelector('[data-result-row="lig-b"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Clear filters/i }));
    expect(container.querySelector('[data-result-row="lig-d"]')).toBeTruthy();

    // Free bonds against score from the server's own dots, with the reference slope and what it rests on; a dot picked by keyboard marks its row.
    expect(screen.getByRole('heading', { name: 'Score against free bonds' })).toBeTruthy();
    expect(screen.getByText(/by itself\. Basis: the torsional coefficient of the scoring function/)).toBeTruthy();
    expect(container.querySelector('[data-reference-label]')!.textContent).toBe('0.30 kcal/mol per free bond');
    const listbox = screen.getByRole('listbox');
    fireEvent.focus(listbox);
    fireEvent.keyDown(listbox, { key: 'End' });
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(container.querySelector('[data-result-row][data-selected="true"]')!.getAttribute('data-result-row')).toBe('lig-d');
    expect(container.querySelector('[data-picked]')!.getAttribute('data-picked')).toBe('lig-d');
    fireEvent.click(screen.getByRole('button', { name: 'Clear the pick' }));
    expect(container.querySelector('[data-result-row][data-selected="true"]')).toBeNull();
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('says plainly when the server sent no molecule names, and a dot then picks nothing', async () => {
    const { container } = await mountResults(rows4, { text: 'Summary.', histogram: { bins: [-10], counts: [4] } }, finalDoc(false));
    expect(container.querySelector('[data-no-names]')!.textContent).toMatch(/sent no molecule names with the dots/);
    const listbox = screen.getByRole('listbox');
    fireEvent.focus(listbox);
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(container.querySelector('[data-picked]')).toBeNull();
    expect(container.querySelector('[data-result-row][data-selected="true"]')).toBeNull();
  });

  it('draws no free-bonds chart when the server sent none, and a single lane from the summary', async () => {
    const { container } = await mountResults(rows4, { text: 'Summary.', histogram: { bins: [-10, -9, -8, -7], counts: [1, 1, 1, 1] } });
    expect(screen.queryByRole('heading', { name: 'Score against free bonds' })).toBeNull();
    expect(container.querySelectorAll('[data-landscape-lane]')).toHaveLength(1);
  });

  it('says so when the server sent 2D bins instead of dots', async () => {
    const doc = finalDoc(true);
    (doc.size['autodock-gpu'] as unknown as Record<string, unknown>).points = null;
    (doc.size['autodock-gpu'] as unknown as Record<string, unknown>).names = null;
    (doc.size['autodock-gpu'] as unknown as Record<string, unknown>).bins2d = { counts: [[1]] };
    const { container } = await mountResults(rows4, { text: 'Summary.', histogram: { bins: [-10], counts: [4] } }, doc);
    expect(container.querySelector('[data-size-binned]')!.textContent).toMatch(/too many molecules to show score against free bonds as dots/);
  });

  it('supports non-blocking diverse chemotype shortlisting and Ligand Efficiency (LE) sorting', async () => {
    const rows = [
      {
        rank: 1,
        ligand: 'hit-large-scaffold-a1',
        status: 'done',
        heavy_atoms: 30,
        ligand_efficiency: { state: 'value', value: 0.30, unit: 'kcal/(mol·atom)', direction: 'higher_better', basis: 'derived:le' },
        chemotype: { cluster_id: 1, cluster_size: 2, is_rep: true, representative: 'hit-large-scaffold-a1' },
        scores: { autodock_dg: { state: 'value', value: -9.0, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
      {
        rank: 2,
        ligand: 'hit-analog-scaffold-a2',
        status: 'done',
        heavy_atoms: 31,
        ligand_efficiency: { state: 'value', value: 0.28, unit: 'kcal/(mol·atom)', direction: 'higher_better', basis: 'derived:le' },
        chemotype: { cluster_id: 1, cluster_size: 2, is_rep: false, representative: 'hit-large-scaffold-a1' },
        scores: { autodock_dg: { state: 'value', value: -8.7, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
      {
        rank: 3,
        ligand: 'fragment-compact-b1',
        status: 'done',
        heavy_atoms: 12,
        ligand_efficiency: { state: 'value', value: 0.55, unit: 'kcal/(mol·atom)', direction: 'higher_better', basis: 'derived:le' },
        chemotype: { cluster_id: 2, cluster_size: 1, is_rep: true, representative: 'fragment-compact-b1' },
        scores: { autodock_dg: { state: 'value', value: -6.6, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
    ];

    const { container } = await mountResults(rows, {
      text: 'Summary with diversity.',
      comparable: ['AutoDock-GPU free energy'],
      diversity: { clusters: 2, clustered: 3 },
    });

    // All 3 rows are shown by default (non-restrictive).
    expect(container.querySelectorAll('[data-result-row]').length).toBe(3);

    // Toggling "Diverse leads" keeps only the 2 cluster representatives.
    fireEvent.click(screen.getByRole('radio', { name: /Diverse leads/i }));
    const diverseNodes = Array.from(container.querySelectorAll('[data-result-row]')).map((el) => el.getAttribute('data-result-row'));
    expect(diverseNodes).toEqual(['hit-large-scaffold-a1', 'fragment-compact-b1']);

    // Sorting by Ligand efficiency (LE) places the compact high-LE fragment first.
    const sortSelect = screen.getByLabelText('Sort');
    fireEvent.change(sortSelect, { target: { value: 'le' } });
    const sortedNodes = Array.from(container.querySelectorAll('[data-result-row]')).map((el) => el.getAttribute('data-result-row'));
    expect(sortedNodes).toEqual(['fragment-compact-b1', 'hit-large-scaffold-a1']);
  });

  it('displays formal charge column, protomer-grouped scaffold badges, diverse-leads hidden notice, small-set nuance, and charged LE cautions', async () => {
    const rows = [
      {
        rank: 1,
        ligand: 'lig_state_anion',
        status: 'done',
        heavy_atoms: 22,
        formal_charge: -1,
        protonation: { parent: 'lig', label: 'pH 7.4 · -1 · 82%', probability: 0.82, ph: 7.4 },
        ligand_efficiency: { state: 'value', value: 0.41, unit: 'kcal/(mol·atom)', direction: 'higher_better', basis: 'derived:le' },
        chemotype: { cluster_id: 1, cluster_size: 2, is_rep: true, representative: 'lig_state_anion', protomer_count: 2, is_protomer_group: true },
        scores: { autodock_dg: { state: 'value', value: -9.0, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
      {
        rank: 2,
        ligand: 'lig_state_neutral',
        status: 'done',
        heavy_atoms: 22,
        formal_charge: 0,
        protonation: { parent: 'lig', label: 'pH 7.4 · 0 · 18%', probability: 0.18, ph: 7.4 },
        ligand_efficiency: { state: 'value', value: 0.35, unit: 'kcal/(mol·atom)', direction: 'higher_better', basis: 'derived:le' },
        chemotype: { cluster_id: 1, cluster_size: 2, is_rep: false, representative: 'lig_state_anion', protomer_count: 2, is_protomer_group: true },
        scores: { autodock_dg: { state: 'value', value: -7.7, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
    ];

    const { container } = await mountResults(rows, {
      text: 'Summary for small protomer set.',
      comparable: ['AutoDock-GPU free energy'],
      diversity: { clusters: 1, clustered: 2 },
      found: {
        rule: {
          kind: 'top_fraction',
          fraction: 0.05,
          n: 1,
          small_set: true,
          effective_fraction: 0.5,
          text: 'Hits: top 5% by AutoDock-GPU free energy (small set: rank 1 of 2 = 50%, 1 molecule)',
        },
      },
    });

    // Charge column displays formal charges and charged LE caution banner/tag appear
    expect(container.querySelector('[data-result-row="lig_state_anion"] [data-charge="-1"]')!.textContent).toBe('−1');
    expect(container.querySelector('[data-result-row="lig_state_neutral"] [data-charge="0"]')!.textContent).toBe('0');
    expect(container.querySelector('[data-result-row="lig_state_anion"] [data-protonation-label]')!.textContent).toContain('pH 7.4 · -1 · 82%');
    expect(container.querySelector('[data-result-row="lig_state_anion"] [data-charged-le="true"]')!.textContent).toContain('charged');
    expect(container.querySelector('[data-result-row="lig_state_neutral"] [data-charged-le="true"]')).toBeNull();
    expect(container.querySelector('[data-charged-le-banner]')).toBeTruthy();

    // Protomer-grouped scaffold badge and small-set rule nuance
    expect(container.querySelector('[data-result-row="lig_state_anion"]')!.textContent).toContain('Scaffold #1 (2 protomers)');
    expect(container.querySelector('[data-small-set-rule]')!.textContent).toMatch(/Small set/i);

    // Toggling Diverse leads shows hidden protomer indicator
    fireEvent.click(screen.getByRole('radio', { name: /Diverse leads/i }));
    expect(container.querySelectorAll('[data-result-row]').length).toBe(1);
    expect(container.querySelector('[data-diverse-hidden]')!.textContent).toMatch(/1 sibling protomers or cluster members are hidden/i);
  });

  it('distinguishes multi-skeleton clusters (e.g. stereoisomers) from protomer groups while Diverse leads hides non-representatives', async () => {
    const rows = [
      {
        rank: 1,
        ligand: 'ibuprofen_R',
        status: 'done',
        heavy_atoms: 15,
        formal_charge: -1,
        chemotype: {
          cluster_id: 1,
          cluster_size: 2,
          is_rep: true,
          representative: 'ibuprofen_R',
          protomer_count: 1,
          skeleton_count: 2,
          is_protomer_group: false,
        },
        scores: { autodock_dg: { state: 'value', value: -7.8, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
      {
        rank: 2,
        ligand: 'ibuprofen_S',
        status: 'done',
        heavy_atoms: 15,
        formal_charge: -1,
        chemotype: {
          cluster_id: 1,
          cluster_size: 2,
          is_rep: false,
          representative: 'ibuprofen_R',
          protomer_count: 1,
          skeleton_count: 2,
          is_protomer_group: false,
        },
        scores: { autodock_dg: { state: 'value', value: -7.1, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
    ];

    const { container } = await mountResults(rows, {
      text: 'Stereoisomer cluster summary.',
      comparable: ['AutoDock-GPU free energy'],
      diversity: { clusters: 1, clustered: 2 },
    });

    const repRow = container.querySelector('[data-result-row="ibuprofen_R"]')!;
    expect(repRow.textContent).toContain('Cluster #1 (2)');
    expect(repRow.textContent).not.toContain('protomers');

    fireEvent.click(screen.getByRole('radio', { name: /Diverse leads/i }));
    expect(Array.from(container.querySelectorAll('[data-result-row]')).map((el) => el.getAttribute('data-result-row'))).toEqual(['ibuprofen_R']);
    expect(container.querySelector('[data-diverse-hidden]')!.textContent).toMatch(/1 sibling protomers or cluster members are hidden/i);
  });

  it('shows hit-gated banner and suppresses unvalidated hit badges when control ROC-AUC gates hits (O7)', async () => {
    const rows = [
      {
        rank: 1,
        ligand: 'lig_candidate',
        status: 'done',
        heavy_atoms: 18,
        scores: { autodock_dg: { state: 'value', value: -9.1, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
    ];
    const { container } = await mountResults(rows, {
      text: '0 validated hits (1 candidate(s) withheld).',
      comparable: ['AutoDock-GPU free energy'],
      found: {
        hits: 0,
        hit_names: [],
        total: 1,
        text: '0 validated hits (1 candidate(s) withheld). Control ROC-AUC was <= 0.50.',
        hit_gated: true,
        hit_gate: {
          gated: true,
          reason_code: 'HIT_GATED_LOW_AUC',
          reason: 'Control separation is no better than random (ROC-AUC 0.42 <= 0.50); positive hit calls are withheld.',
          auc: 0.42,
          auc_threshold: 0.5,
          raw_hits: 1,
          raw_hit_names: ['lig_candidate'],
          failed_controls: [],
        },
        rule: { kind: 'top_n', text: 'top 1' },
      },
      hit_gated: true,
      hit_gate: {
        gated: true,
        reason_code: 'HIT_GATED_LOW_AUC',
        reason: 'Control separation is no better than random (ROC-AUC 0.42 <= 0.50); positive hit calls are withheld.',
        auc: 0.42,
        auc_threshold: 0.5,
        raw_hits: 1,
        raw_hit_names: ['lig_candidate'],
        failed_controls: [],
      },
      enrichment: {
        roc_auc: { state: 'value', value: 0.42, unit: '0 to 1', direction: 'higher_better', basis: 'enrichment' },
        bedroc: { state: 'value', value: 0.18, unit: '0 to 1', direction: 'higher_better', basis: 'enrichment' },
        ef_1: { state: 'value', value: 0.5, basis: 'enrichment' },
        ef_5: { state: 'value', value: 0.5, basis: 'enrichment' },
        n_actives: 2,
        n_decoys: 2,
      },
    });

    const banner = container.querySelector('[data-testid="hit-gated-banner"]');
    expect(banner).toBeTruthy();
    expect(banner?.getAttribute('data-hit-gated')).toBe('true');
    expect(banner?.textContent).toContain('0.42');
    expect(banner?.textContent).toMatch(/Control separation is no better than random/i);
    expect(container.querySelectorAll('[data-hit-badge]').length).toBe(0);
  });

  it('prefers hitGate.auc over enrichment.roc_auc in the hit-gated banner when they differ', async () => {
    const rows = [
      {
        rank: 1,
        ligand: 'lig_candidate',
        status: 'done',
        heavy_atoms: 18,
        scores: { autodock_dg: { state: 'value', value: -9.4, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
    ];
    const { container } = await mountResults(rows, {
      text: '0 validated hits (1 candidate(s) withheld). Control ROC-AUC was <= 0.50.',
      comparable: ['AutoDock-GPU free energy'],
      found: {
        hits: 0,
        hit_names: [],
        total: 1,
        text: '0 validated hits (1 candidate(s) withheld). Control ROC-AUC was <= 0.50.',
        hit_gated: true,
        hit_gate: {
          gated: true,
          reason_code: 'HIT_GATED_LOW_AUC',
          reason: 'Control separation is no better than random (ROC-AUC 0.42 <= 0.50); positive hit calls are withheld.',
          auc: 0.42,
          auc_threshold: 0.5,
          raw_hits: 1,
          raw_hit_names: ['lig_candidate'],
          failed_controls: [],
        },
        rule: { kind: 'top_n', text: 'top 1' },
      },
      hit_gated: true,
      hit_gate: {
        gated: true,
        reason_code: 'HIT_GATED_LOW_AUC',
        reason: 'Control separation is no better than random (ROC-AUC 0.42 <= 0.50); positive hit calls are withheld.',
        auc: 0.42,
        auc_threshold: 0.5,
        raw_hits: 1,
        raw_hit_names: ['lig_candidate'],
        failed_controls: [],
      },
      enrichment: {
        roc_auc: { state: 'value', value: 0.65, unit: '0 to 1', direction: 'higher_better', basis: 'enrichment' },
        bedroc: { state: 'value', value: 0.31, unit: '0 to 1', direction: 'higher_better', basis: 'enrichment' },
        ef_1: { state: 'value', value: 1.2, basis: 'enrichment' },
        ef_5: { state: 'value', value: 1.1, basis: 'enrichment' },
        n_actives: 2,
        n_decoys: 4,
      },
    });

    const banner = container.querySelector('[data-testid="hit-gated-banner"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('0.42');
    expect(banner?.textContent).not.toContain('0.65');
  });

  it('renders hit badge on validated hit_names when not gated', async () => {
    const rows = [
      {
        rank: 1,
        ligand: 'lig_valid_hit',
        status: 'done',
        heavy_atoms: 18,
        scores: { autodock_dg: { state: 'value', value: -9.6, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      },
    ];
    const { container } = await mountResults(rows, {
      text: '1 of 1 molecule is a hit.',
      comparable: ['AutoDock-GPU free energy'],
      found: {
        hits: 1,
        hit_names: ['lig_valid_hit'],
        total: 1,
        text: '1 of 1 molecule is a hit.',
        hit_gated: false,
        rule: { kind: 'top_n', text: 'top 1' },
      },
      hit_gated: false,
    });

    expect(container.querySelector('[data-testid="hit-gated-banner"]')).toBeNull();
    expect(container.querySelectorAll('[data-hit-badge]').length).toBe(1);
  });

  // N029: the summary lists at most 200 hit names (`hit_names_truncated` says when it is shorter than `hits`); whether a molecule is a hit is `is_hit` of its row.
  it('N029: draws the hit badge on every row the server marks as a hit, even when the summary\'s capped list of names does not hold it', async () => {
    const row = (ligand: string, rank: number, isHit: boolean) => ({
      rank, ligand, status: 'done', is_hit: isHit,
      scores: { autodock_dg: { state: 'value', value: -9 + rank / 10, unit: 'kcal/mol', basis: 'autodock-gpu' } },
    });
    const rows = [row('lig_first', 1, true), row('lig_second', 2, true), row('lig_third', 3, false), row('lig_beyond_the_list', 4, true)];
    const { container } = await mountResults(rows, {
      text: '3 of 4 molecules are hits.',
      found: { hits: 3, hit_names: ['lig_first'], hit_names_truncated: true, total: 4, text: '3 of 4 molecules are hits.', hit_gated: false, rule: { kind: 'top_n', text: 'top 3' } },
      hit_gated: false,
    });
    const badged = Array.from(container.querySelectorAll('[data-result-row]')).filter((tr) => tr.querySelector('[data-hit-badge]')).map((tr) => tr.getAttribute('data-result-row'));
    expect(badged).toEqual(['lig_first', 'lig_second', 'lig_beyond_the_list']);
  });

  it('N029: a row that says it is not a hit has no badge, and a withheld hit call (hit gate) shows none at all', async () => {
    const row = (ligand: string, isHit: boolean) => ({ rank: 1, ligand, status: 'done', is_hit: isHit, scores: { autodock_dg: { state: 'value', value: -9, unit: 'kcal/mol', basis: 'autodock-gpu' } } });
    const open = await mountResults([row('lig_listed_but_not_a_hit', false)], { text: '0 hits.', found: { hits: 0, hit_names: ['lig_listed_but_not_a_hit'], total: 1, text: '0 hits.', hit_gated: false }, hit_gated: false });
    expect(open.container.querySelector('[data-hit-badge]')).toBeNull();
    cleanup();
    const gated = await mountResults([row('lig_gated', true)], { text: '0 validated hits.', hit_gated: true, hit_gate: { gated: true, reason_code: 'HIT_GATED_LOW_AUC', reason: 'Control ROC-AUC 0.42 <= 0.50.', auc: 0.42, auc_threshold: 0.5, raw_hits: 1, raw_hit_names: ['lig_gated'] } });
    expect(gated.container.querySelector('[data-hit-badge]')).toBeNull();
  });

  it('surfaces cofactor-free receptor warning banner when extension engines excluded cofactors', async () => {
    const rows = [
      {
        rank: 1,
        ligand: 'lig_b2',
        status: 'done',
        heavy_atoms: 18,
        scores: { boltz2: { state: 'value', value: 0.85, unit: 'confidence', basis: 'boltz2' } },
      },
    ];
    const { container } = await mountResults(rows, {
      text: 'Completed.',
      cofactor_warnings: [
        { engine: 'boltz2', receptor_mode: 'sequence_only', cofactors_excluded: true, excluded_cofactors: ['ZN', 'CA'], waters_excluded: true },
      ],
    });
    const banner = container.querySelector('[data-results-cofactor-warning]') as HTMLElement;
    expect(banner).toBeTruthy();
    // N049: the engine is named as the interface names it (the chip's name), not by the id the server uses
    expect(banner.textContent).toContain('Boltz-2');
    expect(banner.textContent).not.toContain('boltz2');
    expect(banner.textContent).toContain('ZN, CA');
  });

  it('uses apo sequence-only wording instead of excluded cofactors when apo receptor has no cofactors or waters', async () => {
    const rows = [
      {
        rank: 1,
        ligand: 'lig_b2_apo',
        status: 'done',
        heavy_atoms: 18,
        scores: { boltz2: { state: 'value', value: 0.85, unit: 'confidence', basis: 'boltz2' } },
      },
    ];
    const { container } = await mountResults(rows, {
      text: 'Completed.',
      cofactor_warnings: [
        { engine: 'boltz2', receptor_mode: 'sequence_only', cofactors_excluded: false, excluded_cofactors: [], waters_excluded: false },
      ],
    });
    const banner = container.querySelector('[data-results-cofactor-warning]') as HTMLElement;
    expect(banner).toBeTruthy();
    expect(banner.textContent).toContain('Boltz-2');
    expect(banner.textContent).not.toContain('boltz2');
    expect(banner.textContent).toContain('sequence-only prediction; no cofactors or waters in input');
    expect(banner.textContent).not.toContain('excluded');
  });
});

// ---- F097: the AutoDock4Zn NA-TZ capture, in words ----------------------------------------------------------------------------
describe('ResultsPage and the NA-TZ capture', () => {
  /** What the server keeps of a result whose maps carry TZ pseudo-atoms (API_CONTRACT 5.9a, ligandry/natz.py `result_stat`). */
  const NA_TZ = { tz_atoms: 1, pool: 20, pool_near: 7, pool_captured: 4, na_atoms: 2, top_run: 3, top: { min_distance_A: 0.31, atom: 12, n_na: 2, captured: true, near: true }, retyped: [], capture_A: 1.0, near_A: 2.6 };
  const capturedRow = {
    ligand: 'lig-na',
    rank: 1,
    status: 'done',
    flags: ['ADG-NA-TZ-CAPTURE'],
    engines: { 'autodock-gpu': { status: 'done', score: { state: 'value', value: -9.1, unit: 'kcal/mol', direction: 'lower_better' }, na_tz: NA_TZ } },
  };
  const SUMMARY_TEXT =
    '1 of 3 top-ranked poses has an NA-typed atom within 1 Å of a TZ pseudo-atom; 14 of 60 poses of the pool have one within 2.6 Å. The AutoDock4Zn grid rewards that contact more than an oxygen coordinating the zinc: read these top poses as a possible artefact of the grid, not as binding to the zinc.';
  const naSummary = (extra: Record<string, unknown> = {}) => ({
    text: 'Completed.',
    na_tz: { measured: 3, with_na: 2, top_captured: 1, captured: ['lig-na'], pool_poses: 60, pool_near: 14, retyped_molecules: 0, capture_A: 1.0, near_A: 2.6, text: SUMMARY_TEXT, ...extra },
  });

  it('F097: names the flag in words and opens the pose\'s numbers, instead of a bare code', async () => {
    const { container } = await mountResults([capturedRow]);
    const cell = container.querySelector('[data-result-row="lig-na"]')!;
    const trigger = screen.getByRole('button', { name: /NA-TZ capture of lig-na/ });
    expect(trigger.textContent).toContain('NA-TZ capture');
    expect(cell.textContent).not.toContain('ADG-NA-TZ-CAPTURE');
    fireEvent.click(trigger);
    expect(await screen.findByText('The top pose holds a nitrogen typed NA 0.31 Å from a TZ pseudo-atom (atom 12).')).toBeTruthy();
    expect(screen.getByText(/The AutoDock4Zn maps reward an atom typed NA that sits on a TZ pseudo-atom/)).toBeTruthy();
    expect(screen.getByText(/7 of the 20 poses of this molecule have an NA atom within 2.6 Å of a TZ atom/)).toBeTruthy();
    expect(screen.getByText('ADG-NA-TZ-CAPTURE')).toBeTruthy();
  });

  it('F097: says what it can when the row carries the flag but not the measurement', async () => {
    const bare = { ligand: 'lig-bare', rank: 1, status: 'done', flags: ['ADG-NA-TZ-CAPTURE'], scores: { autodock_dg: { state: 'value', value: -9.1, unit: 'kcal/mol', basis: 'autodock-gpu' } } };
    await mountResults([bare]);
    fireEvent.click(screen.getByRole('button', { name: /NA-TZ capture of lig-bare/ }));
    expect(await screen.findByText('The top pose holds a nitrogen typed NA on a TZ pseudo-atom.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\{\w+\}/);
  });

  it('F097: prints the sentence the server wrote for the whole run, as a heads-up when a top pose is captured', async () => {
    const { container } = await mountResults([capturedRow], naSummary());
    const banner = container.querySelector('[data-na-tz-summary]')!;
    expect(banner.textContent).toContain(SUMMARY_TEXT);
    expect(banner.querySelector('[data-banner]')!.getAttribute('data-banner')).toBe('heads_up');
  });

  it('F097: is an information line when nothing was captured, and says how many molecules were retyped by choice', async () => {
    const { container } = await mountResults([capturedRow], naSummary({ top_captured: 0, captured: [], retyped_molecules: 2, text: 'No top-ranked pose of 3 measured has an NA-typed atom within 1 Å of a TZ pseudo-atom; 4 of 60 poses of the pool have one within 2.6 Å.' }));
    const banner = container.querySelector('[data-na-tz-summary]')!;
    expect(banner.querySelector('[data-banner]')!.getAttribute('data-banner')).toBe('info');
    expect(banner.textContent).toContain('2 molecules were docked with their NA atoms retyped to N, your choice, written in the plan.');
  });

  it('F097: has no NA-TZ line for a run that was not measured', async () => {
    const { container } = await mountResults([{ ligand: 'plain', rank: 1, status: 'done', scores: {} }]);
    expect(container.querySelector('[data-na-tz-summary]')).toBeNull();
  });
});

// ---- F205: another screen is another view -------------------------------------------------------------------------------------
describe('ResultsPage when the screen changes under the page', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('F205: the search text and status filter typed on one screen are not carried to the next', async () => {
    const row = { ligand: 'lig-a', rank: 1, status: 'done', scores: { autodock_dg: { state: 'value', value: -7.5, unit: 'kcal/mol', basis: 'autodock-gpu' } } };
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
      if (path === '/api/runs/{id}') return { data: { id: 'other-screen', name: 'Other screen', status: 'done' } };
      if (path === '/api/runs/{id}/results') return { data: { columns: [], rows: [row], total: 1 } };
      return { data: {} };
    }) as never);
    const { container, router } = await mountResults([row]);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ketone' } });
    fireEvent.click(screen.getByRole('radio', { name: /Problems/i }));
    expect(container.querySelector('[data-active-filter]')).toBeTruthy();

    // Ctrl+K, "find screen": the browser's location moves to the other screen's results, the same page component stays mounted.
    window.history.replaceState(null, '', '/screens/other-screen/results');
    void router.navigate({ to: '/screens/$id/results', params: { id: 'other-screen' } });
    await waitFor(() => expect(container.querySelector('[data-results-page="other-screen"]')).toBeTruthy());
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    expect(container.querySelector('[data-active-filter]')).toBeNull();
  });
});

// ---- F213: the search the server runs -----------------------------------------------------------------------------------------
describe('ResultsPage search', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const score = { autodock_dg: { state: 'value', value: -7.5, unit: 'kcal/mol', basis: 'autodock-gpu' } };
  const named = (ligand: string, rank: number, extra: Record<string, unknown> = {}) => ({ ligand, rank, status: 'done', scores: score, ...extra });

  it('F213: keeps a molecule the server found by its SMILES or tag, though its name does not contain the text, and keeps the table while it asks', async () => {
    const all = [named('benznidazole', 1), named('lig-007', 2, { smiles: 'CC(=O)c1ccccc1' })];
    let release: (doc: unknown) => void = () => undefined;
    const qCalls: Array<string | undefined> = [];
    vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { query?: { q?: string } } }) => {
      if (path === '/api/runs/{id}/results') {
        const q = init?.params?.query?.q;
        qCalls.push(q);
        // The server's rule: the name, the SMILES or a tag contains the text. Held back until the test lets it answer.
        return { data: await new Promise((resolve) => { release = resolve; }) };
      }
      return { data: {} };
    }) as never);
    const { container } = await mountResults(all);
    expect(container.querySelectorAll('[data-result-row]')).toHaveLength(2);

    const box = screen.getByRole('searchbox');
    fireEvent.change(box, { target: { value: 'C' } });
    fireEvent.change(box, { target: { value: 'CC' } });
    fireEvent.change(box, { target: { value: 'CC(=O)' } });
    // Typing does not swap the table for a skeleton, and asks the server once the typing stops (not once per key).
    expect(container.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
    expect(container.querySelectorAll('[data-result-row]')).toHaveLength(2);
    await waitFor(() => expect(qCalls).toEqual(['CC(=O)']));
    expect(container.querySelectorAll('[data-result-row]')).toHaveLength(2);

    await act(async () => {
      release({ columns: [], rows: [named('lig-007', 1, { smiles: 'CC(=O)c1ccccc1' })], total: 1 });
    });
    await waitFor(() => expect(container.querySelectorAll('[data-result-row]')).toHaveLength(1));
    expect(container.querySelector('[data-result-row="lig-007"]')).toBeTruthy();
    expect(screen.queryByText('Nothing matches these filters.')).toBeNull();
  });
});

// ---- F203: a screen that is not over ------------------------------------------------------------------------------------------
describe('ResultsPage while the screen behind it is not over', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const oneRow = [{ ligand: 'lig-a', rank: 1, status: 'done', scores: { autodock_dg: { state: 'value', value: -7.5, unit: 'kcal/mol', basis: 'autodock-gpu' } } }];
  const COUNTS = { counts: { done: 1, failed: 0, skipped: 0 }, expected: { ligands: 4, pairs: 4, per_engine: { 'autodock-gpu': 4 } } };

  it('says a stopped screen holds only what was docked, and a finished one says nothing', async () => {
    const { container } = await mountResults(oneRow, undefined, undefined, undefined, { status: 'stopped', ...COUNTS });
    const notice = container.querySelector('[data-run-state="stopped"]')!;
    expect(notice.textContent).toContain('This screen was stopped before it finished: 1 of 4 molecules docked.');
    expect(notice.textContent).toContain('not the whole set');
    cleanup();
    const finished = await mountResults(oneRow, undefined, undefined, undefined, { status: 'done', ...COUNTS });
    expect(finished.container.querySelector('[data-run-state]')).toBeNull();
  });

  it('says a screen found interrupted stopped when Ligandry stopped', async () => {
    const { container } = await mountResults(oneRow, undefined, undefined, undefined, { status: 'interrupted', ...COUNTS });
    expect(container.querySelector('[data-run-state="interrupted"]')!.textContent).toContain('This screen stopped when Ligandry stopped');
  });

  it('follows a running screen every 5 s, reads the results once more when it ends, and then stops asking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls: string[] = [];
    let status = 'running';
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
      calls.push(path);
      if (path === '/api/runs/{id}') return { data: { id: RUN_ID, name: 'Test Screen', status, ...COUNTS } };
      if (path === '/api/runs/{id}/results') return { data: { columns: [], rows: oneRow, total: 1 } };
      return { data: { text: 'Summary.' } };
    }) as never);
    const { container } = await mountResults(oneRow, undefined, undefined, undefined, { status: 'running', ...COUNTS });
    expect(container.querySelector('[data-run-state="running"]')!.textContent).toContain('This screen is still running: 1 of 4 molecules docked.');

    calls.length = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5100);
    });
    expect(calls).toContain('/api/runs/{id}');
    expect(calls).toContain('/api/runs/{id}/results');
    expect(calls).toContain('/api/runs/{id}/results/summary');

    // The screen ends: the page reads the run, sees it is over, reads the results one last time and no longer polls.
    status = 'done';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5100);
    });
    expect(container.querySelector('[data-run-state]')).toBeNull();
    calls.length = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(calls).toEqual([]);
  });
});
