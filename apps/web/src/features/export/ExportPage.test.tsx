// Unit tests for EXPORT (UX_SPEC 6.9, 6.10: AC-EXPORT-01, AC-EXPORT-02, AC-EXPORT-04, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { runQuery } from '../../shared/api';
import { unexplainedDisabledControls } from '../../shared/plan';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ExportPage } from './ExportPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
}));

const RUN_ID = 'run-test-export';

async function mountExport(stamp: 'rigid_body' | null = null) {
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

    // Untick all five default-checked checkboxes -> Build export bundle disables with visible reason.
    for (const label of [
      'Results table (results.csv)',
      'Saved poses (poses.sdf)',
      'Sealed scientific record (record.json)',
      'Per-molecule flexibility audit (flex_audit.json)',
      'Reproducible command script (run.sh)',
    ]) {
      fireEvent.click(screen.getByRole('checkbox', { name: label }));
    }

    const createBtn = screen.getByRole('button', { name: 'Build export bundle' });
    expect((createBtn as HTMLButtonElement).disabled).toBe(true);
    expect(unexplainedDisabledControls(container)).toEqual([]);
    expect(container.textContent).not.toMatch(/\/home\/|C:\\/);
  });

  it('AC-EXPORT-02: displays RigidStamp and rigid export notice when run carries rigid_body stamp', async () => {
    const { container } = await mountExport('rigid_body');
    expect(container.querySelector('[data-stamp="rigid_body"]')).toBeTruthy();
    expect(screen.getByText(/This screen used Rigid body \(your choice\)/)).toBeTruthy();
  });
});
