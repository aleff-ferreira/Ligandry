// N046: the Flexibility tab of the molecule page. The real molecule document never carries the audit: it names the route that does (`urls.flex`,
// API_CONTRACT 7.13), so the tab used to say "No data" for every molecule. The tab now asks that route, only when it is opened (the route measures
// the frozen bonds over the molecule's poses), and prints what it answers: the FlexAudit, or, for a molecule that came as a PDBQT and was never
// audited, what is known.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, posesQuery, resultQuery, resultsQuery, runQuery, toAppError } from '../../shared/api';
import { golden } from '../../shared/chem';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import type * as ViewerModule from '../../shared/viewer';
import adgMolecule from './fixtures/real/adg.molecule.json';
import adgPoses from './fixtures/real/adg.poses.json';
import adgRun from './fixtures/real/adg.run.json';
import { MoleculePage } from './MoleculePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  usePageShortcut: () => undefined,
}));

// WebGL is not there in jsdom: the viewer is a stand-in.
vi.mock('../../shared/viewer', async (importOriginal) => ({
  ...(await importOriginal<typeof ViewerModule>()),
  ViewerShell: () => <div data-viewer-stub="" />,
}));

const RUN = 'c3c288c2716f';
const LIGAND = adgMolecule.ligand;
const FLEX_PATH = '/api/runs/{id}/results/{ligand}/flex';

/** What `GET .../results/{ligand}/flex` answers for an audited molecule: the audit with the engines' counts filled in, plus the ledger row and the reasons (AuditOut). */
const auditedDoc = () => ({
  ...golden().benznidazoleAfterRun,
  ligand: LIGAND,
  safe_name: LIGAND,
  row: { name: LIGAND, safe_name: LIGAND, source: 'smiles', free: 5, flags: [], audited: true, state: 'audited' },
  reasons: {},
});

/** The same route for a molecule that came as a PDBQT: `record.flex_after_run` has no audit to start from, so counts, bonds and flags are empty. */
const unauditedDoc = () => ({
  schema: 1,
  ligand: LIGAND,
  safe_name: LIGAND,
  counts: {},
  bonds: [],
  flags: [],
  source: { kind: 'supplied_pdbqt', file: null, conformer: 'supplied PDBQT', input_sha: null },
  engine_confirmed: { 'autodock-gpu': { value: 4, basis: 'engine', source: 'dlg:Number of rotatable bonds' }, gnina: { value: null, basis: 'n/a', source: null } },
  frozen_verified: { state: 'not_verifiable', reason: 'the poses of this molecule were not measured against its audit' },
  results: [{ engine: 'autodock-gpu', status: 'done', flags: [], valid: true }],
  row: { name: LIGAND, safe_name: LIGAND, source: 'supplied_pdbqt', free: null, flags: [], audited: false, state: 'supplied' },
  reasons: {},
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function mount(flex: () => unknown) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const flexCalls: Array<{ id: string; ligand: string }> = [];
  vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { path?: { id: string; ligand: string } } }) => {
    if (path === FLEX_PATH) {
      flexCalls.push(init?.params?.path ?? { id: '', ligand: '' });
      return { data: flex() };
    }
    return { data: {} };
  }) as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(runQuery(RUN).queryKey, adgRun as never);
  qc.setQueryData(resultsQuery(RUN, {}).queryKey, { columns: [], rows: [{ ligand: LIGAND, rank: 1, status: 'done' }], total: 1 } as never);
  qc.setQueryData(resultQuery(RUN, LIGAND).queryKey, adgMolecule as never);
  qc.setQueryData(posesQuery(RUN, LIGAND).queryKey, adgPoses as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results/$ligand', component: MoleculePage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: [`/screens/${RUN}/results/${LIGAND}`] }) });
  const view = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { ...view, router, flexCalls };
}

async function openFlexTab(flex: () => unknown) {
  const m = mount(flex);
  await m.router.load();
  await screen.findByRole('heading', { name: LIGAND });
  await userEvent.click(screen.getByRole('tab', { name: 'Flexibility audit' }));
  return m;
}

describe('MoleculePage: the Flexibility tab reads the audit from the route the molecule names (N046)', () => {
  it('does not ask for the audit before the tab is opened: the route measures the frozen bonds over the poses', async () => {
    const m = mount(auditedDoc);
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    expect(adgMolecule.urls.flex).toBe(`/api/runs/${RUN}/results/${LIGAND}/flex`);
    expect(m.flexCalls).toEqual([]);
  });

  it('prints the audit the route answers, with what the engines confirmed, and never says "No data"', async () => {
    const m = await openFlexTab(auditedDoc);
    const panel = await waitFor(() => {
      const found = m.container.querySelector(`[data-flex-audit-panel="${LIGAND}"]`);
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(m.flexCalls).toEqual([{ id: RUN, ligand: LIGAND }]);
    expect(panel.querySelector('[data-audit-free]')?.textContent).toBe('5 free bonds');
    expect(panel.querySelector('[data-confirmed="autodock-gpu"]')?.textContent).toContain('the engine confirmed');
    expect(m.container.textContent).not.toContain('No data');
  });

  it('says what is known about a molecule that came as a PDBQT, instead of an empty audit', async () => {
    const m = await openFlexTab(unauditedDoc);
    const note = await waitFor(() => {
      const found = m.container.querySelector('[data-flex-unaudited]');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(note.textContent).toContain('came as a PDBQT file from you');
    expect(note.textContent).toContain('AutoDock-GPU');
    expect(note.textContent).toContain('AutoDock-GPU: engine confirmed 4');
    expect(note.textContent).toContain('GNINA does not report this');
    expect(m.container.querySelector('[data-flex-audit-panel]')).toBeNull();
    expect(m.container.textContent).not.toContain('No data');
  });

  it('shows the server\'s words when the route fails, and asks again on Try again', async () => {
    let failing = true;
    const m = await openFlexTab(() => {
      if (failing) throw toAppError(500, { code: 'E_INTERNAL', severity: 'failure', title: 'The audit could not be read.', fixes: [] });
      return auditedDoc();
    });
    expect(await screen.findByText('The audit could not be read.')).toBeTruthy();
    failing = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(m.container.querySelector(`[data-flex-audit-panel="${LIGAND}"]`)).toBeTruthy());
    expect(m.flexCalls).toHaveLength(2);
  });
});
