import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { poseContactsQuery, posesQuery, resultQuery, resultSummaryQuery, resultsQuery, runQuery } from '../../shared/api';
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

  it('shows cofactor-free, paired-receptor clash banners, and non-donor zinc clash section in Contacts tab', async () => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } },
    });
    qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Metal Run', status: 'finished' } as never);
    qc.setQueryData(resultsQuery(RUN_ID, { q: undefined }).queryKey, {
      columns: [],
      rows: [{ ligand: 'lig_zn', rank: 1, status: 'done' }],
      total: 1,
    } as never);
    qc.setQueryData(resultQuery(RUN_ID, 'lig_zn').queryKey, {
      ligand: 'lig_zn',
      status: 'done',
      smiles: 'CCO',
      engines: {
        boltz2: { status: 'done', receptor_mode: 'sequence_only', cofactors_excluded: true, excluded_cofactors: ['ZN'], waters_excluded: true },
      },
      scores: [],
      contacts: [{ residue: 'M:ZN301', atoms: 'ZN — O17', distance_A: 2.15, interaction: 'proximity' }],
    } as never);
    qc.setQueryData(posesQuery(RUN_ID, 'lig_zn').queryKey, {
      ligand: 'lig_zn',
      poses: [{
        pose_id: 'lig_zn-1',
        engine: 'autodock-gpu',
        rank: 1,
        score: { state: 'value', value: -8.5, unit: 'kcal/mol', basis: 'dlg:lig_zn' },
        rmsd_to_best: { state: 'zero', value: 0, unit: 'A', basis: 'dlg:cluster' },
        url: '/api/runs/r/poses/lig_zn-1',
        checks: { passed: true },
      }],
      engines: {
        dynamicbind: {
          available: true, frame: 'receptor',
          cofactors_excluded: true, excluded_cofactors: ['ZN'],
          poses: [{
            pose_id: 'lig_zn-3',
            index: 1,
            checks_frame: 'paired_receptor',
            checks: {
              passed: false,
              passed_count: 3,
              total_checks: 4,
              bond_lengths_ok: true,
              intramolecular_clash_free: true,
              intramolecular_clashes: 0,
              min_intra_distance_A: null,
              intermolecular_clash_free: false,
              intermolecular_clashes: 1,
              min_inter_distance_A: 1.48,
              in_box: true,
            },
          }],
        },
      },
    } as never);
    qc.setQueryData(poseContactsQuery(RUN_ID, 'lig_zn', 'lig_zn-1', 4).queryKey, {
      pose_id: 'lig_zn-1',
      cutoff_A: 4,
      residues: [{ chain: 'M', resname: 'ZN', resnum: 301, icode: null, min_distance_A: 2.15, atoms_within: 2, ligand_atoms: [0, 1] }],
      pairs: [
        { chain: 'M', resname: 'ZN', resnum: 301, receptor_atom: 'ZN', receptor_element: 'ZN', ligand_atom: 'O17', ligand_element: 'O', distance_angstrom: 2.15, is_metal_donor: true, non_donor_metal_clash: false },
        { chain: 'M', resname: 'ZN', resnum: 301, receptor_atom: 'ZN', receptor_element: 'ZN', ligand_atom: 'C9', ligand_element: 'C', distance_angstrom: 2.42, is_metal_donor: false, non_donor_metal_clash: true, non_donor_metal_cutoff_A: 2.8 },
      ],
    } as never);

    const root = createRootRoute({ component: () => <Outlet /> });
    const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results/$ligand', component: MoleculePage });
    const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
    const router = createRouter({
      routeTree: root.addChildren([page, stub]),
      history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/results/lig_zn`] }),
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
    await screen.findByRole('heading', { name: 'lig_zn' });

    const cofBanner = container.querySelector('[data-molecule-cofactor-warning]') as HTMLElement;
    expect(cofBanner).toBeTruthy();
    expect(cofBanner.textContent).toContain('ZN');
    // N049: engines are named as the interface names them, not by the id the server uses
    expect(cofBanner.textContent).toContain('Boltz-2');
    expect(cofBanner.textContent).not.toContain('boltz2');
    const clashBanner = container.querySelector('[data-molecule-paired-clash-warning]') as HTMLElement;
    expect(clashBanner).toBeTruthy();
    expect(clashBanner.textContent).toContain('intermolecular_clash');
    expect(clashBanner.textContent).toContain('DynamicBind');
    expect(clashBanner.textContent).not.toContain('dynamicbind');

    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Contacts' }));
    const nonDonor = await screen.findByText('Non-donor zinc clashes (short C–Zn / non-donor contacts)');
    expect(nonDonor).toBeTruthy();
    expect(container.querySelector('[data-zinc-non-donors]')?.textContent).toContain('C9 2.42 Å');
    expect(container.querySelector('[data-zinc-donors]')?.textContent).toContain('O17 2.15 Å');
  });

  // N032: a contact the server typed `metal_coordination` (B6) read as "Proximity" in the table and in the pocket diagram.
  it('N032: says a metal coordination is a metal coordination, in the contacts table and in the pocket diagram', async () => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
    qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Metal Run', status: 'finished' } as never);
    qc.setQueryData(resultsQuery(RUN_ID, { q: undefined }).queryKey, { columns: [], rows: [{ ligand: 'lig_metal', rank: 1, status: 'done' }], total: 1 } as never);
    qc.setQueryData(resultQuery(RUN_ID, 'lig_metal').queryKey, {
      ligand: 'lig_metal',
      status: 'done',
      smiles: 'CCO',
      scores: [],
      contacts: [
        { residue: 'M:ZN301', atoms: 'ZN — O17', distance_A: 2.15, interaction: 'metal_coordination' },
        { residue: 'A:GLU18', atoms: 'OE1 — N3', distance_A: 3.1, interaction: 'proximity' },
      ],
    } as never);
    const root = createRootRoute({ component: () => <Outlet /> });
    const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results/$ligand', component: MoleculePage });
    const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
    const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/results/lig_metal`] }) });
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
    await screen.findByRole('heading', { name: 'lig_metal' });
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Contacts' }));
    const rows = Array.from(container.querySelectorAll('tbody tr')).filter((tr) => tr.textContent?.includes('ZN301'));
    expect(rows[0]?.textContent).toContain('Metal coordination');
    expect(rows[0]?.textContent).not.toContain('Proximity');
    expect(container.querySelector('[data-pocket-diagram-2d]')?.textContent).toContain('Metal coordination');
    expect(container.querySelector('[data-diagram-spoke="M:ZN301"] [data-diagram-glyph="metal_coordination"]')).not.toBeNull();
  });
});
