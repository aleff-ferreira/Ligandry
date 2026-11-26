import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { resultQuery, resultSummaryQuery, resultsQuery, runQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { MoleculePage } from './MoleculePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  usePageShortcut: () => undefined,
}));

const RUN_ID = 'run-molecule-test';

describe('MoleculePage', () => {
  it('shows formal charge badge, protonation provenance, and charged-protomer LE/LLE cautions when formal_charge != 0', async () => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } },
    });
    qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Test Run', status: 'finished' } as never);
    qc.setQueryData(resultsQuery(RUN_ID, { q: undefined }).queryKey, {
      columns: [],
      rows: [{ ligand: 'lig_cation', rank: 1, status: 'done' }],
      total: 1,
    } as never);
    qc.setQueryData(resultQuery(RUN_ID, 'lig_cation').queryKey, {
      ligand: 'lig_cation',
      status: 'done',
      smiles: 'C[NH+](C)CCC',
      formal_charge: 1,
      protonation: { parent: 'lig', label: 'pH 7.4 · +1 · 94%', probability: 0.94, ph: 7.4 },
      heavy_atoms: 22,
      chemotype: { cluster_id: 1, cluster_size: 3, is_rep: true, representative: 'lig_cation', protomer_count: 3, is_protomer_group: true },
      ligand_efficiency: { state: 'value', value: 0.43, unit: 'kcal/(mol·atom)', direction: 'higher_better', basis: 'derived:le' },
      lle: { state: 'value', value: 6.1, unit: 'pKd - logP', direction: 'higher_better', basis: 'derived:lle' },
      scores: { autodock_dg: { state: 'value', value: -9.5, unit: 'kcal/mol', basis: 'autodock-gpu' } },
      explain: {},
      flex: null,
      medchem: null,
      sar_neighbors: [],
    } as never);

    const root = createRootRoute({ component: () => <Outlet /> });
    const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results/$ligand', component: MoleculePage });
    const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
    const router = createRouter({
      routeTree: root.addChildren([page, stub]),
      history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/results/lig_cation`] }),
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
    await screen.findByRole('heading', { name: 'lig_cation' });

    expect(container.querySelector('[data-molecule-charge="1"]')!.textContent).toContain('+1');
    expect(container.textContent).toContain('pH 7.4 · +1 · 94%');
    expect(container.textContent).toContain('Scaffold #1 lead (3 protomers)');
    expect(container.querySelector('[data-charged-le-caution]')!.textContent).toMatch(/charge \+1.*uncalibrated formal-charge electrostatics/i);
    expect(container.querySelector('[data-charged-lle-caution]')!.textContent).toMatch(/Crippen logP is computed on the charged species/i);
  });

  it('suppresses hit badge and shows hit-gated banner when result summary is hit_gated (O7)', async () => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } },
    });
    qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Gated Run', status: 'finished' } as never);
    qc.setQueryData(resultsQuery(RUN_ID, { q: undefined }).queryKey, {
      columns: [],
      rows: [{ ligand: 'lig_gated', rank: 1, status: 'done' }],
      total: 1,
    } as never);
    qc.setQueryData(resultSummaryQuery(RUN_ID).queryKey, {
      text: '0 validated hits (1 candidate(s) withheld).',
      hit_gated: true,
      hit_gate: {
        gated: true,
        reason_code: 'HIT_GATED_LOW_AUC',
        reason: 'Control ROC-AUC 0.42 <= 0.50; positive hit calls are withheld.',
        auc: 0.42,
        auc_threshold: 0.5,
        raw_hits: 1,
        raw_hit_names: ['lig_gated'],
      },
    } as never);
    qc.setQueryData(resultQuery(RUN_ID, 'lig_gated').queryKey, {
      ligand: 'lig_gated',
      status: 'done',
      smiles: 'CCO',
      is_hit: false,
      hit_gated: true,
      hit_gate: {
        gated: true,
        reason_code: 'HIT_GATED_LOW_AUC',
        reason: 'Control ROC-AUC 0.42 <= 0.50; positive hit calls are withheld.',
      },
      scores: [],
    } as never);

    const root = createRootRoute({ component: () => <Outlet /> });
    const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results/$ligand', component: MoleculePage });
    const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
    const router = createRouter({
      routeTree: root.addChildren([page, stub]),
      history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/results/lig_gated`] }),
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
    await screen.findByRole('heading', { name: 'lig_gated' });

    expect(container.querySelector('[data-hit-badge]')).toBeNull();
    const banner = container.querySelector('[data-testid="hit-gated-banner"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('0.42');
  });
});
