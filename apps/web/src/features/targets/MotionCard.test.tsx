// The Motion card of a target: what it says when CABS-flex is not available, when the protein has no study, and when it has one (the numbers of the study, and how the pocket
// compares with the rest of the protein); where a target made from a model says it came from.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, type ReceptorDoc } from '../../shared/api';
import { formatDecimal } from '../../shared/lib';
import { CapabilitiesProvider } from '../../shared/shell';
import { TooltipProvider } from '../../shared/ui';
import { MotionCard } from './MotionCard';
import { labelsInBox, motionOf } from './motion';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const atom = (serial: number, seq: number, x: number) => `ATOM  ${String(serial).padStart(5)}  CA  ALA A${String(seq).padStart(4)}    ${formatDecimal(x, 3).padStart(8)}${'0.000'.padStart(8)}${'0.000'.padStart(8)}  1.00  0.00           C`;
// Four residues along x: 0, 10, 20 and 30 angstroms.
const PDB = [atom(1, 1, 0), atom(2, 2, 10), atom(3, 3, 20), atom(4, 4, 30), 'END'].join('\n');
const RESULT = {
  residues: [['A1', 0.5], ['A2', 0.6], ['A3', 4.0], ['A4', 5.0]].map(([label, v]) => ({ label, name: 'ALA', chain: 'A', number: 1, icode: '', rmsf_A: v })),
  rmsf: { min: 0.5, median: 2.3, mean: 2.5, max: 5 },
} as never;

describe('the motion of a target', () => {
  it('reads the residues of a pocket from the target\'s own file, and compares their median with the whole protein\'s', () => {
    const box = { center: [25, 0, 0], size: [20, 20, 20] };
    expect(labelsInBox(PDB, box)).toEqual(['A3', 'A4']);
    const motion = motionOf(RESULT, ['A3', 'A4']);
    expect(motion.median).toBe(2.3);
    expect(motion.max).toBe(5);
    expect(motion.pocket).toEqual({ count: 2, median: 4.5 });
    expect(motionOf(RESULT, null).pocket).toBeNull();
    expect(motionOf(RESULT, ['Z9']).pocket).toBeNull();
  });
});

async function mount(target: Partial<ReceptorDoc>, flags: Record<string, boolean> | null, box: { center: number[]; size: number[] } | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/', component: () => <MotionCard target={{ id: 't1', name: 'Ubiquitin', ...target } as ReceptorDoc} structureText={PDB} box={box} /> });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: ['/'] }) });
  render(
    <QueryClientProvider client={qc}>
      <CapabilitiesProvider flags={flags ?? {}} loaded={flags !== null}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </CapabilitiesProvider>
    </QueryClientProvider>,
  );
  await router.load();
}

function routes(studies: unknown[]) {
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/cabs/studies') return { data: { studies, total: studies.length } };
    if (path === '/api/cabs/studies/{study_id}/result') return { data: RESULT };
    throw new Error(`unmocked ${path}`);
  }) as never);
}

describe('the Motion card', () => {
  it('says CABS-flex is not available here, and where to read why, when the flag is off', async () => {
    routes([]);
    await mount({}, { cabs_flex: false });
    expect(await screen.findByText('CABS-flex is not available here.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See why on the CABS-flex page' }).getAttribute('href')).toBe('/cabs');
    expect(document.querySelector('[data-motion-run]')).toBeNull();
  });

  it('offers to study the motion of a protein that has no study, with the target chosen', async () => {
    routes([]);
    await mount({}, { cabs_flex: true });
    await screen.findByText(/No flexibility study of this protein yet/);
    const link = document.querySelector('[data-motion-run]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toContain('/cabs/new');
    expect(link.getAttribute('href')).toContain('kind=flex');
    expect(link.getAttribute('href')).toContain('target=t1');
  });

  it('shows the latest finished study: the sparkline, the median and the largest fluctuation, and the pocket against the protein', async () => {
    routes([{ id: 's1', kind: 'flex', status: 'done' }]);
    await mount({}, { cabs_flex: true }, { center: [25, 0, 0], size: [20, 20, 20] });
    await waitFor(() => expect(document.querySelector('[data-motion-state="done"]')).toBeTruthy());
    expect(document.querySelector('[data-sparkline]')).toBeTruthy();
    const card = document.querySelector('[data-motion-card]') as HTMLElement;
    expect(card.textContent).toContain('2.30');
    expect(card.textContent).toContain('5.00');
    expect(card.querySelector('[data-motion-pocket="yes"]')?.textContent).toMatch(/median of 2 residues inside the selected pocket, against 2\.30 for the whole protein/);
    expect(screen.getByRole('link', { name: 'Open the study' }).getAttribute('href')).toBe('/cabs/s1');
  });

  it('says where a target that was made from a model of a study came from', async () => {
    routes([]);
    await mount({ source: { kind: 'cabs', study_id: '3f9a1c0d7b42', model: 3 } as never }, { cabs_flex: true });
    const source = await waitFor(() => {
      const el = document.querySelector('[data-motion-source]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(source.textContent).toContain('model 3 of CABS-flex study');
    expect(source.querySelector('a')?.getAttribute('href')).toBe('/cabs/3f9a1c0d7b42');
  });
});
