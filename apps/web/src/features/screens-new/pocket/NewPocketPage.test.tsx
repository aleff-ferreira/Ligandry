// Component tests for NEW.POCKET (UX_SPEC 4.2: AC-NEW.POCKET-01..05, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, keys, type BoxCheckDoc, type Draft, type ReceptorDoc } from '../../../shared/api';
import { planFixtures as f, unexplainedDisabledControls, wizard, type DraftTransport } from '../../../shared/plan';
import { CapabilitiesProvider, type FeatureFlags } from '../../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../../shared/ui';
import { NewPocketPage } from './NewPocketPage';

const RECEPTOR_DOC = {
  id: 'a1b2c3d4e5f6',
  name: 'Trypanosoma cruzi TR',
  filename: '1bzl.pdb',
  format: 'pdb',
  sha256: '0000000000000000000000000000000000000000000000000000000000000000',
  atoms: 7420,
  heavy_atoms: 7420,
  hydrogens: 0,
  chains: [{ id: 'A', residues: 486, keep: true, kind: 'protein', gaps: [] }],
  hetero: [{ key: 'FAD', resname: 'FAD', count: 2, atoms: 106, category: 'cofactor', per_engine: [] }],
  pockets: [
    {
      id: 'b1b2c3d4e5f6',
      name: 'Thesis pocket',
      box: { center: [59, 58.5, 49], size: [30, 26.25, 26.25], spacing: 0.375 },
    },
  ],
} as unknown as ReceptorDoc;

const SAMPLE_PDB = [
  'ATOM      1  CA  ALA A   1      58.000  58.000  49.000  1.00 20.00           C',
  'ATOM      2  CA  GLY A   2      60.000  59.000  50.000  1.00 20.00           C',
  'END',
].join('\n');

function bindDraft(initial: Draft) {
  let doc = initial;
  const plan = f.planDoc({ draft_id: doc.id, draft_hash: doc.draft_hash });
  const transport: DraftTransport = {
    listDrafts: async () => [doc],
    createDraft: async () => doc,
    patchDraft: async (_id, _etag, patchBody) => {
      doc = { ...doc, ...(patchBody as Partial<Draft>), pocket: { ...doc.pocket, ...((patchBody as Partial<Draft>).pocket ?? {}) } };
      return doc;
    },
    computePlan: async () => plan,
    getPlan: async () => plan,
  };
  wizard.bind({ transport });
  return () => doc;
}

async function mountPocket(flags: FeatureFlags = {}, seedClient?: (client: QueryClient) => void) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  client.setQueryData(keys.receptor(RECEPTOR_DOC.id), RECEPTOR_DOC);
  client.setQueryData(['receptor-structure', RECEPTOR_DOC.id, 'cleaned'], SAMPLE_PDB);
  seedClient?.(client);

  const root = createRootRoute({ component: () => <Outlet /> });
  const route = createRoute({ getParentRoute: () => root, path: '$', component: () => <NewPocketPage /> });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ['/screens/new/pocket'] }),
  });

  const view = render(
    <QueryClientProvider client={client}>
      <CapabilitiesProvider flags={flags} loaded={true}>
        <TooltipProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </TooltipProvider>
      </CapabilitiesProvider>
    </QueryClientProvider>,
  );
  await router.load();
  return { ...view, client };
}

describe('NEW.POCKET page', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => wizard.reset());

  it('AC-NEW.POCKET-01 & AC-NEW.POCKET-05: shows no default box, disables Continue with reason, gates pocket_scan honestly, and leaves zero unexplained disabled controls', async () => {
    const emptyPocketDraft = f.draftDoc({
      target: { receptor_id: RECEPTOR_DOC.id },
      pocket: { box: null, spacing: 0.375, padding: 4, source: null, pocket_id: null, reference_file_id: null },
    });
    bindDraft(emptyPocketDraft);

    const { container } = await mountPocket({ pocket_scan: false, redock_check: false }, (client) => {
      client.setQueryData(['box-check', RECEPTOR_DOC.id, undefined, undefined, 0.375, ['autodock_gpu', 'vina_gpu'], emptyPocketDraft.molecules.library_id, null], null);
    });

    const cont = await screen.findByRole('button', { name: 'Continue to Molecules' });
    expect((cont as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Choose a way and define a box before continuing.')).toBeTruthy();
    expect(container.querySelector('[data-grid-readout]')).toBeNull();

    // pocket_scan=false: Find pockets for me is disabled with reason and renders no scan section
    expect(container.querySelector('[data-pocket-scan]')).toBeNull();
    expect(screen.getAllByText('Not available yet in this version').length).toBeGreaterThan(0);

    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('AC-NEW.POCKET-03 & AC-NEW.POCKET-04: applying a saved pocket shows Å + grid points together, keyboard nudge updates coordinates and marks edited, and Ctrl+Z undoes', async () => {
    const user = userEvent.setup();
    const draft = f.draftDoc({
      target: { receptor_id: RECEPTOR_DOC.id },
      pocket: { box: null, spacing: 0.375, padding: 4, source: null, pocket_id: null, reference_file_id: null },
    });
    const getDoc = bindDraft(draft);

    const { container } = await mountPocket({ pocket_scan: false, redock_check: false }, (client) => {
      // Seed box-check query cache with null so no network call is needed
      client.setQueryDefaults(['box-check'], { queryFn: async () => null });
    });

    const savedBtn = await screen.findByRole('button', { name: /Use Thesis pocket/ });
    await user.click(savedBtn);

    // AC-NEW.POCKET-04: intervals, grid points, spacing and Å appear together
    await waitFor(() => {
      const readout = container.querySelector('[data-grid-readout]');
      expect(readout?.textContent).toContain('80 × 70 × 70 intervals = 81 × 71 × 71 grid points at 0.375 Å (30.00 × 26.25 × 26.25 Å)');
    });

    const cont = screen.getByRole('button', { name: 'Continue to Molecules' }) as HTMLButtonElement;
    expect(cont.disabled).toBe(false);

    // AC-NEW.POCKET-03: keyboard ArrowRight on Centre handle nudges X by +0.5 Å and marks edited
    const centreHandle = screen.getByRole('button', { name: 'Centre' });
    centreHandle.focus();
    fireEvent.keyDown(centreHandle, { key: 'ArrowRight' });

    await waitFor(() => {
      expect(getDoc().pocket.box?.center[0]).toBeCloseTo(59.5, 4);
    });

    // Undo via ViewerShell Undo button restores 59.0
    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    await user.click(undoBtn);
    await waitFor(() => {
      expect(getDoc().pocket.box?.center[0]).toBeCloseTo(59, 4);
    });
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('AC-NEW.POCKET-02: displays ADG-BOX-MAX blocker from server box check before any map build', async () => {
    const oversizedDraft = f.draftDoc({
      target: { receptor_id: RECEPTOR_DOC.id },
      pocket: {
        box: { center: [59, 58.5, 49], size: [60, 60, 60] },
        spacing: 0.375,
        padding: null,
        source: { way: 'coordinates', detail: null },
        pocket_id: null,
        reference_file_id: null,
      },
    });
    bindDraft(oversizedDraft);

    const checkDoc: BoxCheckDoc = {
      box: {
        center: [59, 58.5, 49],
        size: [60, 60, 60],
        size_snapped: [60, 60, 60],
        spacing: 0.375,
        intervals: [160, 160, 160],
        points: [161, 161, 161],
        volume_A3: 216000,
        padding: null,
        source: { way: 'coordinates', detail: null },
      },
      checks: [
        {
          id: 'n-adg-box-max',
          code: 'ADG-BOX-MAX',
          severity: 'blocker',
          title: 'Box exceeds AutoDock-GPU grid ceiling (161 > 128 grid points on X, Y, Z)',
          cause: 'AutoDock-GPU map grids support at most 128 grid points per axis.',
          effect: 'AutoDock-GPU cannot build maps for this box.',
          fixes: [],
        } as unknown as BoxCheckDoc['checks'][number],
      ],
      residues_inside: { count: 94, names: ['A:461'] },
      buried_fraction: 0.42,
      per_engine: {
        autodock_gpu: { status: 'blocked', notice_ids: ['n-adg-box-max'], limit: { max_points: 128, max_edge_A: 47.625 } },
        vina_gpu: { status: 'ok', notice_ids: [], limit: { max_points: null, max_edge_A: null } },
      },
      cost: {
        maps_bytes: 18_400_000,
        autogrid_seconds: { low: 14, high: 28 },
        evidence: 'estimate',
        basis: 'box_check:161x161x161',
        cached: false,
        cache_key: null,
        receptor_atoms: 7420,
      },
      longest_molecule: null,
    };

    const enabledEngines = oversizedDraft.engines.filter((e) => e.use !== false).map((e) => e.id);
    const { container } = await mountPocket({ pocket_scan: false, redock_check: false }, (client) => {
      client.setQueryData(
        ['box-check', RECEPTOR_DOC.id, [59, 58.5, 49], [60, 60, 60], 0.375, enabledEngines, oversizedDraft.molecules.library_id, null],
        checkDoc,
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/Box exceeds AutoDock-GPU grid ceiling/)).toBeTruthy();
    });
    expect(screen.getByText('blocked')).toBeTruthy();
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('runs cognate redock job, polls status, and renders RMSD figure + pass tag against server threshold (O7)', async () => {
    const baseDraft = f.draftDoc();
    const boxedDraft = f.draftDoc({
      id: 'drf-redock',
      target: { ...baseDraft.target, receptor_id: RECEPTOR_DOC.id },
      pocket: {
        ...baseDraft.pocket,
        box: { center: [59, 58.5, 49], size: [30, 26.25, 26.25] },
        source: { way: 'ligand', detail: 'FAD' },
      },
      engines: [{ ...baseDraft.engines[0]!, id: 'autodock-gpu', use: true, preset: 'balanced' }],
    });
    bindDraft(boxedDraft);

    const checkDoc: BoxCheckDoc = {
      box: {
        center: [59, 58.5, 49],
        size: [30, 26.25, 26.25],
        size_snapped: [30, 26.25, 26.25],
        spacing: 0.375,
        intervals: [80, 70, 70],
        points: [81, 71, 71],
        volume_A3: 20671.875,
        source: { way: 'ligand', detail: 'FAD' },
        snapped_notes: [],
      },
      checks: [],
      residues_inside: { count: 42, names: ['A:461'] },
      buried_fraction: 0.55,
      per_engine: {
        'autodock-gpu': { status: 'ok', notice_ids: [], limit: { max_points: 128, max_edge_A: 47.625 } },
      },
      cost: {
        autogrid_seconds: { low: 1, high: 3 },
        maps_bytes: 1024,
        evidence: 'estimate',
        basis: 'autodock-gpu',
        cached: false,
        cache_key: null,
        receptor_atoms: 7420,
      },
      longest_molecule: null,
    } as unknown as BoxCheckDoc;

    const postSpy = vi.spyOn(api, 'POST').mockImplementation(async (url: string) => {
      if (url === '/api/receptors/{id}/redock') {
        return { data: { job_id: 'job-redock-1', kind: 'receptor.redock', status: 'queued' } } as never;
      }
      if (url === '/api/receptors/{id}/box/check') {
        return { data: checkDoc } as never;
      }
      return { data: {} } as never;
    });
    const getSpy = vi.spyOn(api, 'GET').mockImplementation(async (url: string) => {
      if (url === '/api/engines') {
        return { data: [{ id: 'autodock-gpu', name: 'AutoDock-GPU', state: 'ready', installed: true }] } as never;
      }
      if (url === '/api/receptors/{id}') {
        return { data: RECEPTOR_DOC } as never;
      }
      if (url === '/api/jobs/{id}') {
        return { data: { job_id: 'job-redock-1', kind: 'receptor.redock', status: 'finished' } } as never;
      }
      if (url === '/api/receptors/{id}/redock') {
        return {
          data: {
            run_id: 'run-redock-1',
            pose_id: 'pose-1',
            rmsd_A: { state: 'value', value: 1.14, unit: 'Å', basis: 'redock:symmetry_rmsd' },
            threshold_A: { value: 2.0, source: 'Pose redocking standard (< 2.0 Å)' },
            pass: true,
            seconds: 1.8,
            engine: 'autodock-gpu',
            sentence: 'Cognate ligand FAD redocked to 1.14 Å RMSD (< 2.0 Å threshold).',
          },
        } as never;
      }
      return { data: {} } as never;
    });

    try {
      const { container } = await mountPocket({ redock_check: true }, (client) => {
        client.setQueryData(keys.receptor(RECEPTOR_DOC.id), RECEPTOR_DOC);
        client.setQueryData(
          ['box-check', RECEPTOR_DOC.id, [59, 58.5, 49], [30, 26.25, 26.25], null, ['autodock-gpu'], undefined, null],
          checkDoc,
        );
      });

      const runBtn = container.querySelector('[data-testid="redock-run-btn"]') as HTMLButtonElement;
      expect(runBtn).toBeTruthy();
      fireEvent.click(runBtn);

      await waitFor(() => {
        expect(postSpy).toHaveBeenCalledWith('/api/receptors/{id}/redock', expect.objectContaining({ params: { path: { id: RECEPTOR_DOC.id } } }));
      });

      await waitFor(() => {
        const res = container.querySelector('[data-testid="redock-result"]');
        expect(res).toBeTruthy();
        expect(res?.textContent).toContain('1.14');
        expect(res?.textContent).toMatch(/Cognate ligand FAD redocked/i);
        expect(res?.textContent).toMatch(/Pose redocking standard/i);
      });
      expect(getSpy).toHaveBeenCalled();
    } finally {
      postSpy.mockRestore();
      getSpy.mockRestore();
    }
  });

  it('excludes metal, ion, and additive hetero groups from redockable reference options on metalloproteins', async () => {
    const metalloproteinDoc = {
      ...RECEPTOR_DOC,
      id: 'mmp1-zn-only',
      name: 'MMP-1 catalytic zinc',
      hetero: [
        { key: 'ZN', resname: 'ZN', chain: 'A', count: 1, atoms: 1, category: 'metal', role_label: 'zinc ion', per_engine: [] },
        { key: 'GOL', resname: 'GOL', chain: 'A', count: 1, atoms: 6, category: 'additive', role_label: 'glycerol', per_engine: [] },
      ],
    } as unknown as ReceptorDoc;

    const draft = f.draftDoc({
      id: 'drf-zn-only',
      target: { receptor_id: metalloproteinDoc.id },
      pocket: {
        box: { center: [10, 10, 10], size: [20, 20, 20] },
        spacing: 0.375,
        padding: 4,
        source: { way: 'coordinates', detail: null },
        pocket_id: null,
        reference_file_id: null,
      },
    });
    bindDraft(draft);

    const { container } = await mountPocket({ redock_check: true }, (client) => {
      client.setQueryData(keys.receptor(metalloproteinDoc.id), metalloproteinDoc);
      client.setQueryData(['receptor-structure', metalloproteinDoc.id, 'cleaned'], SAMPLE_PDB);
      client.setQueryDefaults(['box-check'], { queryFn: async () => null });
    });

    const runBtn = (await screen.findByTestId('redock-run-btn')) as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
    expect(screen.getAllByText('No molecule to compare with. Add a known binder as a control in the Molecules step instead.').length).toBeGreaterThan(0);
    // ZN remains available for pocket centering ("Around a molecule already in the structure"), only redocking is disabled
    const wayRadio = screen.getByRole('radio', { name: /Around a molecule already in the structure/ }) as HTMLInputElement;
    expect(wayRadio.disabled).toBe(false);
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });
});
