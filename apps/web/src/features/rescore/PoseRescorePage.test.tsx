// N048: the pose the rescore page sends is the engine's own pose number (the number in the pose's id: run 92 of an AutoDock-GPU search), not a rank.
// The page called it "Pose rank" and offered Pose #1 to #3 whatever pose the molecule page had linked to, so a link to pose 92 showed "Pose #1" and sent 92.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, posesQuery, rescoresQuery, resultsQuery, runQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { PoseRescorePage } from './PoseRescorePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
}));

const RUN = 'run-rescore-test';

afterEach(() => vi.restoreAllMocks());

async function mount(search: { ligand?: string; engine?: string; pose?: number }, poseNumbers: number[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(runQuery(RUN).queryKey, { id: RUN, name: 'Rescore screen', status: 'done', config: {} } as never);
  qc.setQueryData(resultsQuery(RUN, {}).queryKey, { columns: [], rows: [{ ligand: 'lig_a', rank: 1, status: 'done' }], total: 1 } as never);
  qc.setQueryData(rescoresQuery(RUN, search.ligand).queryKey, { rows: [] } as never);
  qc.setQueryData(posesQuery(RUN, 'lig_a').queryKey, {
    engines: { 'autodock-gpu': { poses: poseNumbers.map((index) => ({ pose_id: `k-${index}`, index })) }, gnina: { poses: [{ pose_id: 'g-1', index: 1 }, { pose_id: 'g-2', index: 2 }] } },
  } as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/rescore', component: () => <PoseRescorePage search={search} /> });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: [`/screens/${RUN}/rescore`] }) });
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
  await screen.findByRole('heading', { name: 'Saved-pose rescoring (fixed geometry)' });
  return view;
}

describe('PoseRescorePage: the pose is the engine\'s pose number (N048)', () => {
  it('calls it a pose number and offers the numbers the engine\'s poses have, with the one linked to selected', async () => {
    await mount({ ligand: 'lig_a', engine: 'autodock-gpu', pose: 92 }, [1, 4, 92]);
    const select = screen.getByLabelText('Pose number') as HTMLSelectElement;
    expect(screen.queryByLabelText('Pose rank')).toBeNull();
    expect(Array.from(select.options).map((o) => [o.value, o.textContent])).toEqual([['1', 'Pose 1'], ['4', 'Pose 4'], ['92', 'Pose 92']]);
    expect(select.value).toBe('92');
  });

  it('keeps the number it was linked to even when the engine lists no such pose, and offers the first three when it lists none', async () => {
    await mount({ ligand: 'lig_a', engine: 'autodock-gpu', pose: 7 }, [1, 2]);
    expect(Array.from((screen.getByLabelText('Pose number') as HTMLSelectElement).options).map((o) => o.value)).toEqual(['1', '2', '7']);
    cleanup();
    await mount({ ligand: 'lig_a', engine: 'autodock-gpu' }, []);
    expect(Array.from((screen.getByLabelText('Pose number') as HTMLSelectElement).options).map((o) => o.value)).toEqual(['1', '2', '3']);
  });

  it('sends the number shown', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue({ data: { treatments: [] }, response: new Response(null, { status: 200 }) } as never);
    await mount({ ligand: 'lig_a', engine: 'autodock-gpu', pose: 92 }, [1, 4, 92]);
    fireEvent.click(screen.getByRole('button', { name: 'Run fixed-pose rescore' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]?.[0]).toBe('/api/runs/{id}/rescore');
    expect((post.mock.calls[0]?.[1] as unknown as { body: { pose_rank: number; source_engine: string } }).body).toMatchObject({ pose_rank: 92, source_engine: 'autodock-gpu' });
  });
});
