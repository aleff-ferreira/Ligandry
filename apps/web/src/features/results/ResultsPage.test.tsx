// Unit tests for RESULTS (UX_SPEC 6.3: AC-RESULTS-01, AC-RESULTS-02, AC-RESULTS-04, AC-RESULTS-05, AC-RESULTS-06, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { resultSummaryQuery, resultsQuery, runQuery } from '../../shared/api';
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

async function mountResults(rows: unknown[], summaryOverride?: unknown) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  window.history.replaceState(null, '', `/screens/${RUN_ID}/results`);
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } },
  });
  qc.setQueryData(runQuery(RUN_ID).queryKey, {
    id: RUN_ID,
    name: 'Test Screen',
    status: 'finished',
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
  qc.setQueryData(resultsQuery(RUN_ID, { q: undefined }).queryKey, {
    columns: [
      { id: 'autodock_dg', label: 'AutoDock-GPU dG', engine: 'autodock-gpu', unit: 'kcal/mol', kind: 'energy', primary: true },
    ],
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
  return rendered;
}

describe('ResultsPage', () => {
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
});
