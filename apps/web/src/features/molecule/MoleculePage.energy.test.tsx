// F177: the Energy tab of the molecule page follows the pose on show, like the other tabs. The terms used to be those of AutoDock-GPU's best pose whatever pose was
// selected, and the source line printed the opaque pose id.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { posesQuery, resultQuery, resultsQuery, runQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { MoleculePage } from './MoleculePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  usePageShortcut: () => undefined,
}));

const RUN_ID = 'run-energy-test';
const figure = (value: number) => ({ state: 'value', value, unit: 'kcal/mol', direction: 'lower_better', basis: 'autodock-gpu' });
const pose = (poseId: string, index: number, energy: number) => ({ pose_id: poseId, index, scores: { energy: figure(energy) }, rmsd_to_best_A: figure(index === 1 ? 0 : 2.1), cluster: { size: 1 } });

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

async function mount(search: string) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  window.history.replaceState(null, '', `/screens/${RUN_ID}/results/lig_a${search}`);
  const requested: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    requested.push(String(input));
    if (String(input).includes('/energy')) {
      const poseId = new URL(String(input), 'http://x').searchParams.get('pose_id');
      return new Response(JSON.stringify({ available: true, engine: 'autodock-gpu', pose_id: poseId ?? 'best', run: poseId?.endsWith('-2') ? 2 : 1, terms: { vdw: figure(poseId?.endsWith('-2') ? -5.5 : -7.5) } }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Energy run', status: 'finished' } as never);
  qc.setQueryData(resultsQuery(RUN_ID, { q: undefined }).queryKey, { columns: [], rows: [{ ligand: 'lig_a', rank: 1, status: 'done' }], total: 1 } as never);
  qc.setQueryData(resultQuery(RUN_ID, 'lig_a').queryKey, { ligand: 'lig_a', status: 'done', smiles: 'CCO', scores: { autodock_dg: figure(-9.5) }, explain: {}, flex: null, medchem: null, sar_neighbors: [] } as never);
  qc.setQueryData(posesQuery(RUN_ID, 'lig_a').queryKey, {
    receptor_url: `/api/runs/${RUN_ID}/receptor`,
    engines: { 'autodock-gpu': { best_pose_id: 'pose-1', poses: [pose('pose-1', 1, -9.5), pose('pose-2', 2, -8.1)] } },
  } as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results/$ligand', component: MoleculePage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/results/lig_a${search}`] }) });
  const view = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByRole('heading', { name: 'lig_a' });
  return { ...view, requested };
}

describe('MoleculePage: the Energy tab follows the selected pose', () => {
  it('asks for the pose named in the address, with its engine, and not for the best pose first', async () => {
    const { requested } = await mount('?pose=pose-2');
    await waitFor(() => expect(requested.some((u) => u.includes('/energy'))).toBe(true));
    const energy = requested.filter((u) => u.includes('/energy'));
    expect(energy).toEqual([`/api/runs/${RUN_ID}/results/lig_a/energy?engine=autodock-gpu&pose_id=pose-2`]);
  });

  it('asks for the best pose by its id when none is selected, and says which run the terms are read from, not the pose id', async () => {
    const { container, requested } = await mount('');
    await waitFor(() => expect(requested.some((u) => u.includes('/energy'))).toBe(true));
    expect(requested.filter((u) => u.includes('/energy'))).toEqual([`/api/runs/${RUN_ID}/results/lig_a/energy?engine=autodock-gpu&pose_id=pose-1`]);
    await userEvent.click(screen.getByRole('tab', { name: /Energy/ }));
    await waitFor(() => expect(container.textContent).toContain("Read from the engine's own output for run 1, the pose shown here."));
    expect(container.textContent).not.toContain('pose-1.');
  });
});
