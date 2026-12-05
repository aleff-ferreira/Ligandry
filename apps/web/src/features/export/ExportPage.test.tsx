// Unit tests for EXPORT (UX_SPEC 6.9, 6.10: AC-EXPORT-01, AC-EXPORT-02, AC-EXPORT-04, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api, runQuery } from '../../shared/api';
import { unexplainedDisabledControls } from '../../shared/plan';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ExportPage } from './ExportPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
}));

const RUN_ID = 'run-test-export';

async function mountExport(stamp: 'rigid_body' | null = null, runOverride: Record<string, unknown> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(runQuery(RUN_ID).queryKey, {
    id: RUN_ID,
    name: 'Export Screen',
    status: 'finished',
    banner: stamp
      ? {
          protein: 'Protein rigid',
          molecules: 'Rigid molecules',
          seed: 'Seed 42',
          plan_short: 'abcd1234',
          stamp,
        }
      : null,
    ...runOverride,
  } as never);

  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/export', component: ExportPage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({
    routeTree: root.addChildren([page, stub]),
    history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/export`] }),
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
  await screen.findByRole('heading', { name: 'Export' });
  return rendered;
}

describe('ExportPage', () => {
  it('AC-EXPORT-01, AC-EXPORT-04 & AC-NEW-04: ticks Sealed scientific record (record.json) by default, shows no host paths, and explains disabled Build button when all files are unticked', async () => {
    const { container } = await mountExport(null);

    const recordCheckbox = screen.getByRole('checkbox', { name: 'Sealed scientific record (record.json)' });
    expect(recordCheckbox.getAttribute('aria-checked')).toBe('true');

    // Untick all default-checked checkboxes -> Build export bundle disables with visible reason.
    for (const label of [
      'Results table (results.csv)',
      'Spreadsheet workbook (table.xlsx)',
      'Saved poses (poses.sdf)',
      'Sealed scientific record (record.json)',
      'Per-molecule flexibility audit (flex_audit.json)',
      'Standalone summary report (report.html)',
      'Publication figures (figures/*.svg)',
      'Reproducible command script (run.sh)',
      'Grid maps used for docking',
      'Aligned receptor-ligand complexes (complexes/*.pdb)',
    ]) {
      fireEvent.click(screen.getByRole('checkbox', { name: label }));
    }

    const createBtn = screen.getByRole('button', { name: 'Build export bundle' });
    expect((createBtn as HTMLButtonElement).disabled).toBe(true);
    expect(unexplainedDisabledControls(container)).toEqual([]);
    expect(container.textContent).not.toMatch(/\/home\/|C:\\/);
  });

  it('F203: says an export of a screen that is still running holds only what is finished, and says nothing for a finished one', async () => {
    const counts = { counts: { done: 2 }, expected: { ligands: 5, pairs: 5, per_engine: { gnina: 5 } } };
    const running = await mountExport(null, { status: 'running', paused: false, ...counts });
    const notice = running.container.querySelector('[data-run-state="running"]')!;
    expect(notice.textContent).toContain('This screen is still running: 2 of 5 molecules docked.');
    expect(notice.textContent).toContain('An export made now holds only what is finished');
    cleanup();
    const stopped = await mountExport(null, { status: 'stopped', ...counts });
    expect(stopped.container.querySelector('[data-run-state="stopped"]')!.textContent).toContain('An export holds only the molecules that were docked');
    cleanup();
    const done = await mountExport(null, { status: 'done', ...counts });
    expect(done.container.querySelector('[data-run-state]')).toBeNull();
  });

  it('AC-EXPORT-02: displays RigidStamp and rigid export notice when run carries rigid_body stamp', async () => {
    const { container } = await mountExport('rigid_body');
    expect(container.querySelector('[data-stamp="rigid_body"]')).toBeTruthy();
    expect(screen.getByText(/This screen used Rigid body \(your choice\)/)).toBeTruthy();
  });

  it('auto-enables aligned PDB complexes for PyMOL/ChimeraX, switches SLURM preview target, and renders archive manifest preview', async () => {
    const postSpy = vi.spyOn(api, 'POST').mockResolvedValue({
      data: {
        files: [
          { path: 'ligandry_screen/table.csv', bytes_estimate: 2400, count: 6 },
          { path: 'ligandry_screen/complexes/', bytes_estimate: 360000, count: 6 },
          { path: 'ligandry_screen/complexes/load.pml', bytes_estimate: 2000, count: 6 },
          { path: 'ligandry_screen/run.sbatch', bytes_estimate: 60000, count: null },
        ],
        total_bytes_estimate: 424400,
        caps: [],
        molecules: 6,
      },
      response: new Response(null, { status: 200 }),
    } as never);

    try {
      const { container } = await mountExport(null);

      const complexesBox = screen.getByRole('checkbox', {
        name: 'Aligned receptor-ligand complexes (complexes/*.pdb)',
      });
      expect(complexesBox.getAttribute('aria-checked')).toBe('true');

      fireEvent.click(screen.getByRole('radio', { name: 'PyMOL (load.pml)' }));
      expect(complexesBox.getAttribute('aria-checked')).toBe('true');

      fireEvent.click(screen.getByRole('radio', { name: 'HPC SLURM job (run.sbatch)' }));
      expect(screen.getByRole('button', { name: 'Preview SLURM script' })).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Preview archive manifest' }));
      await screen.findByText('ligandry_screen/complexes/load.pml');
      expect(postSpy).toHaveBeenCalledWith(
        '/api/runs/{id}/exports/preview',
        expect.objectContaining({
          body: expect.objectContaining({
            include: expect.objectContaining({
              table_xlsx: true,
              figures: true,
              complexes_pdb: true,
              viewer_script: 'pymol',
              script: { format: 'slurm', flavor: 'ligandry' },
            }),
          }),
        }),
      );
      expect(container.querySelector('[data-export-manifest]')).toBeTruthy();
      expect(screen.getByText('ligandry_screen/run.sbatch')).toBeTruthy();
      expect(container.textContent).not.toMatch(/\/home\/|C:\\/);
    } finally {
      postSpy.mockRestore();
    }
  });
});


