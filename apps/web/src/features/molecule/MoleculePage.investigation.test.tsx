// The molecule page as one investigation: a single 3D view that the tabs share, and a residue that is in front in the view, the table
// and the map at once. The view itself is a stand-in here (jsdom has no WebGL): what is checked is what the page hands it and does
// with what it says, and that it is the same view when the person goes from one tab to another.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { poseContactsQuery, posesQuery, resultQuery, resultsQuery, runQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import type * as ViewerModule from '../../shared/viewer';
import { MoleculePage } from './MoleculePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  usePageShortcut: () => undefined,
}));

interface StageProps {
  contacts?: { pose: string; pairs: Array<{ residue: string; atom: string; ligandElement: string; ligandIndex: number; ligandAtom?: string; distance: number }>; spot?: string | null } | null;
  look?: { residue: string; nonce: number } | null;
  onResidueHover?: (residue: string | null) => void;
  onResidueClick?: (residue: string | null) => void;
}
const stage = vi.hoisted(() => ({ props: null as unknown as StageProps, mounts: 0, unmounts: 0 }));
vi.mock('../../shared/viewer', async (importOriginal) => {
  const { useEffect } = await import('react');
  return {
    ...(await importOriginal<typeof ViewerModule>()),
    ViewerShell: (props: StageProps) => {
      stage.props = props;
      useEffect(() => {
        stage.mounts += 1;
        return () => {
          stage.unmounts += 1;
        };
      }, []);
      return <div data-viewer-stub="" />;
    },
  };
});

const RUN = 'run-investigation';
const LIGAND = 'lig_a';

const pair = (resname: string, resnum: number, atom: string, ligand: string, element: string, index: number, distance: number) => ({
  chain: 'A', resname, resnum: String(resnum), receptor_atom: atom, receptor_element: atom[0], ligand_atom: ligand, ligand_element: element, ligand_atom_index: index, distance_angstrom: distance,
});

function mount() {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  // The files of the molecule never come in this file: what is under test is what the page does with what it has.
  vi.stubGlobal('fetch', () => new Promise(() => undefined));
  // The view of the test before this one was taken out of the page after its test, not before: count from here.
  stage.mounts = 0;
  stage.unmounts = 0;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(runQuery(RUN).queryKey, { id: RUN, name: 'Investigation', status: 'finished' } as never);
  qc.setQueryData(resultsQuery(RUN, { q: undefined }).queryKey, { columns: [], rows: [{ ligand: LIGAND, rank: 1, status: 'done' }, { ligand: 'lig_b', rank: 2, status: 'done' }], total: 2 } as never);
  qc.setQueryData(resultQuery(RUN, LIGAND).queryKey, { ligand: LIGAND, status: 'done', smiles: 'CCO', scores: [], engines: {}, contacts: [] } as never);
  qc.setQueryData(posesQuery(RUN, LIGAND).queryKey, {
    ligand: LIGAND,
    poses: [{ pose_id: 'lig_a-1', engine: 'autodock-gpu', rank: 1, score: { state: 'value', value: -8, unit: 'kcal/mol', basis: 'dlg:lig_a' }, rmsd_to_best: { state: 'zero', value: 0, unit: 'A', basis: 'dlg:cluster' }, url: `/api/runs/${RUN}/poses/lig_a-1`, checks: { passed: true } }],
    engines: {},
  } as never);
  qc.setQueryData(poseContactsQuery(RUN, LIGAND, 'lig_a-1', 4).queryKey, {
    pose_id: 'lig_a-1',
    cutoff_A: 4,
    residues: [
      { chain: 'A', resname: 'LEU', resnum: 399, icode: null, min_distance_A: 3.31, atoms_within: 2, ligand_atoms: [1, 2] },
      { chain: 'A', resname: 'TYR', resnum: 110, icode: null, min_distance_A: 2.75, atoms_within: 2, ligand_atoms: [3] },
      { chain: 'A', resname: 'ASP', resnum: 112, icode: null, min_distance_A: 3.4, atoms_within: 1, ligand_atoms: [21] },
    ],
    pairs: [
      pair('TYR', 110, 'OH', 'O3', 'O', 20, 2.75),
      pair('TYR', 110, 'CE1', 'C8', 'C', 7, 3.62),
      pair('LEU', 399, 'CD1', 'C2', 'C', 1, 3.31),
      pair('ASP', 112, 'OD1', 'O4', 'O', 21, 3.4),
    ],
  } as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results/$ligand', component: MoleculePage });
  const stubRoute = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stubRoute]), history: createMemoryHistory({ initialEntries: [`/screens/${RUN}/results/${LIGAND}`] }) });
  const view = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { ...view, router, qc };
}

afterEach(() => {
  vi.unstubAllGlobals();
  stage.props = null as unknown as StageProps;
  stage.mounts = 0;
  stage.unmounts = 0;
});

async function open() {
  const m = mount();
  await m.router.load();
  await screen.findByRole('heading', { name: LIGAND });
  await waitFor(() => expect(m.container.querySelector('[data-viewer-stub]')).not.toBeNull());
  return m;
}

describe('one 3D view for the whole page', () => {
  it('is the same view in the Pose tab and the Contacts tab, and is not made again on the way', async () => {
    const { container } = await open();
    const user = userEvent.setup();
    const first = container.querySelector('[data-viewer-stub]');
    expect(first?.closest('[role="tabpanel"]')?.getAttribute('id')).toMatch(/content-pose$/);
    await user.click(screen.getByRole('tab', { name: 'Contacts' }));
    const second = container.querySelector('[data-viewer-stub]');
    expect(second, 'the very same element').toBe(first);
    expect(second?.closest('[role="tabpanel"]')?.getAttribute('id')).toMatch(/content-contacts$/);
    await user.click(screen.getByRole('tab', { name: 'Physical checks' }));
    expect(first?.isConnected, 'with no tab that shows it, it is kept, out of the page').toBe(false);
    await user.click(screen.getByRole('tab', { name: 'Pose and 3D' }));
    expect(container.querySelector('[data-viewer-stub]')).toBe(first);
    expect([stage.mounts, stage.unmounts]).toEqual([1, 0]);
  });

  it('hands the view the pairs of the pose on show, in the words of the table', async () => {
    await open();
    await waitFor(() => expect(stage.props.contacts).toBeTruthy());
    const { pose, pairs, spot } = stage.props.contacts!;
    expect(pose).toBe('lig_a-1');
    expect(spot ?? null).toBeNull();
    expect(pairs).toEqual([
      { residue: 'A:TYR110', atom: 'OH', ligandElement: 'O', ligandIndex: 20, ligandAtom: 'O3', distance: 2.75 },
      { residue: 'A:TYR110', atom: 'CE1', ligandElement: 'C', ligandIndex: 7, ligandAtom: 'C8', distance: 3.62 },
      { residue: 'A:LEU399', atom: 'CD1', ligandElement: 'C', ligandIndex: 1, ligandAtom: 'C2', distance: 3.31 },
      { residue: 'A:ASP112', atom: 'OD1', ligandElement: 'O', ligandIndex: 21, ligandAtom: 'O4', distance: 3.4 },
    ]);
  });
});

describe('stepping to the next molecule', () => {
  it('keeps the view while the numbers of the next molecule are on their way, and the view is the same one when they come', async () => {
    const { container, router, qc } = await open();
    const first = container.querySelector('[data-viewer-stub]');
    expect(first).not.toBeNull();
    act(() => {
      void router.navigate({ to: '/screens/$id/results/$ligand', params: { id: RUN, ligand: 'lig_b' } });
    });
    // lig_b has nothing yet: its name, a skeleton where its numbers will be, and the view.
    expect(await screen.findByRole('heading', { name: 'lig_b' })).toBeTruthy();
    expect(container.querySelector('[data-molecule-scores]')).toBeNull();
    expect(container.querySelector('[data-viewer-stub]'), 'the very same view').toBe(first);
    expect([stage.mounts, stage.unmounts]).toEqual([1, 0]);
    act(() => {
      qc.setQueryData(resultQuery(RUN, 'lig_b').queryKey, { ligand: 'lig_b', status: 'done', smiles: 'CCN', scores: [], engines: {}, contacts: [] } as never);
      qc.setQueryData(posesQuery(RUN, 'lig_b').queryKey, { ligand: 'lig_b', poses: [], engines: {} } as never);
    });
    await waitFor(() => expect(container.querySelector('[data-molecule-scores]')).not.toBeNull());
    expect(container.querySelector('[data-viewer-stub]')).toBe(first);
    expect([stage.mounts, stage.unmounts]).toEqual([1, 0]);
  });
});

describe('a residue in front of the person', () => {
  const rowOf = (container: HTMLElement, residue: string) => container.querySelector(`[data-contact-row="${residue}"]`) as HTMLElement;

  it('is in front in the table and the view when the pointer is on its row, and not when it leaves', async () => {
    const { container } = await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Contacts' }));
    const row = rowOf(container, 'A:LEU399');
    await user.hover(row);
    expect(row.hasAttribute('data-spot')).toBe(true);
    expect(stage.props.contacts?.spot).toBe('A:LEU399');
    await user.unhover(row);
    expect(row.hasAttribute('data-spot')).toBe(false);
    expect(stage.props.contacts?.spot ?? null).toBeNull();
  });

  it('is in front on the map when the pointer is on it in the view, and the other way round', async () => {
    const { container } = await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Contacts' }));
    act(() => stage.props.onResidueHover?.('A:TYR110'));
    expect(rowOf(container, 'A:TYR110').hasAttribute('data-spot')).toBe(true);
    expect(container.querySelector('[data-diagram-residue="A:TYR110"]')?.getAttribute('data-active')).toBe('true');
    act(() => stage.props.onResidueHover?.(null));
    expect(container.querySelector('[data-diagram-residue="A:TYR110"]')?.getAttribute('data-active')).toBe('false');
    await user.hover(container.querySelector('[data-diagram-residue="A:LEU399"]') as Element);
    expect(stage.props.contacts?.spot).toBe('A:LEU399');
  });

  it('is picked in the table: the camera is asked to go to it, and a second pick puts it down', async () => {
    const { container } = await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Contacts' }));
    expect(stage.props.look ?? null).toBeNull();
    await user.click(within(rowOf(container, 'A:TYR110')).getByRole('button', { name: 'A:TYR110' }));
    expect(stage.props.look).toEqual({ residue: 'A:TYR110', nonce: 1 });
    expect(stage.props.contacts?.spot).toBe('A:TYR110');
    // Its table lists every pair of its atoms with the pose's, the nearest first.
    const rows = Array.from(container.querySelectorAll('[data-contact-row]')).map((r) => r.textContent ?? '');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('OH · O3');
    expect(rows[1]).toContain('CE1 · C8');
    const button = within(rowOf(container, 'A:TYR110')).getAllByRole('button', { name: 'A:TYR110' })[0]!;
    expect(button.getAttribute('aria-pressed')).toBe('true');
    await user.click(button);
    // The table lists every residue again, so its rows are new ones.
    expect(within(rowOf(container, 'A:TYR110')).getByRole('button', { name: 'A:TYR110' }).getAttribute('aria-pressed')).toBe('false');
    expect(stage.props.contacts?.spot ?? null).toBeNull();
    expect(Array.from(container.querySelectorAll('[data-contact-row]')).map((r) => r.getAttribute('data-contact-row'))).toEqual(['A:LEU399', 'A:TYR110', 'A:ASP112']);
  });

  it('keeps the focus on the row the person was on when Enter picks it and the table narrows to that residue', async () => {
    const { container } = await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Contacts' }));
    // The third row of the table: the narrowed table has a first row of that residue and no third of its own.
    const button = within(rowOf(container, 'A:ASP112')).getByRole('button', { name: 'A:ASP112' });
    button.focus();
    await user.keyboard('{Enter}');
    expect(stage.props.contacts?.spot).toBe('A:ASP112');
    const focused = document.activeElement as HTMLElement;
    expect(focused.isConnected, 'the button the person is on is still in the page').toBe(true);
    expect(focused.textContent).toBe('A:ASP112');
    expect(focused.getAttribute('aria-pressed')).toBe('true');
  });

  it('lets go of a residue picked among the contacts of a cutoff that no longer has it: nothing is in front that no row says', async () => {
    const { container, qc } = await open();
    qc.setQueryData(poseContactsQuery(RUN, LIGAND, 'lig_a-1', 3.5).queryKey, {
      pose_id: 'lig_a-1',
      cutoff_A: 3.5,
      residues: [{ chain: 'A', resname: 'LEU', resnum: 399, icode: null, min_distance_A: 3.31, atoms_within: 1, ligand_atoms: [1] }],
      pairs: [pair('LEU', 399, 'CD1', 'C2', 'C', 1, 3.31)],
    } as never);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Contacts' }));
    await user.click(within(rowOf(container, 'A:TYR110')).getByRole('button', { name: 'A:TYR110' }));
    expect(stage.props.contacts?.spot).toBe('A:TYR110');
    await user.click(screen.getByRole('button', { name: '3.5 Å' }));
    expect(Array.from(container.querySelectorAll('[data-contact-row]')).map((r) => r.getAttribute('data-contact-row'))).toEqual(['A:LEU399']);
    expect(stage.props.contacts?.spot ?? null, 'the view does not draw a residue thick that the table does not list').toBeNull();
  });

  it('does not carry a pick over to another molecule and back', async () => {
    const { container, router, qc } = await open();
    qc.setQueryData(resultQuery(RUN, 'lig_b').queryKey, { ligand: 'lig_b', status: 'done', smiles: 'CCN', scores: [], engines: {}, contacts: [] } as never);
    qc.setQueryData(posesQuery(RUN, 'lig_b').queryKey, { ligand: 'lig_b', poses: [], engines: {} } as never);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Contacts' }));
    await user.click(within(rowOf(container, 'A:TYR110')).getByRole('button', { name: 'A:TYR110' }));
    expect(stage.props.contacts?.spot).toBe('A:TYR110');
    act(() => {
      void router.navigate({ to: '/screens/$id/results/$ligand', params: { id: RUN, ligand: 'lig_b' } });
    });
    await screen.findByRole('heading', { name: 'lig_b' });
    act(() => {
      void router.navigate({ to: '/screens/$id/results/$ligand', params: { id: RUN, ligand: LIGAND } });
    });
    await screen.findByRole('heading', { name: LIGAND });
    await waitFor(() => expect(stage.props.contacts).toBeTruthy());
    expect(stage.props.contacts?.spot ?? null).toBeNull();
  });

  it('is picked in the view without the camera moving: the person put the camera where it is', async () => {
    const { container } = await open();
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Contacts' }));
    act(() => stage.props.onResidueClick?.('A:LEU399'));
    expect(stage.props.contacts?.spot).toBe('A:LEU399');
    expect(stage.props.look ?? null).toBeNull();
    expect(Array.from(container.querySelectorAll('[data-contact-row]')).map((r) => r.getAttribute('data-contact-row'))).toEqual(['A:LEU399']);
    act(() => stage.props.onResidueClick?.(null));
    expect(container.querySelectorAll('[data-contact-row]')).toHaveLength(3);
  });
});
