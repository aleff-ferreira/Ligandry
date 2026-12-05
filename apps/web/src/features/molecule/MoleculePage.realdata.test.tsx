// The molecule page on the documents the real server sent (fixtures/real: AutoDock-GPU on a zinc protein, GNINA, Boltz-2), not on a shape the page
// was written against. F168 to F174, F176 and F216 were all one defect: the page read fields the server never sends. A state the real runs did not
// reach (a score declared not valid, a top pose held by a TZ pseudo-atom) changes one field of the real document and nothing else.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { posesQuery, resultQuery, resultsQuery, runQuery } from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import type * as ViewerModule from '../../shared/viewer';
import adgExplain from './fixtures/real/adg.explain.score.json';
import adgMolecule from './fixtures/real/adg.molecule.json';
import adgPoses from './fixtures/real/adg.poses.json';
import adgRun from './fixtures/real/adg.run.json';
import boltzComplex from './fixtures/real/boltz2.complex.pdb?raw';
import boltzMolecule from './fixtures/real/boltz2.molecule.json';
import boltzPoseSdf from './fixtures/real/boltz2.pose.sdf?raw';
import boltzPoses from './fixtures/real/boltz2.poses.json';
import boltzRun from './fixtures/real/boltz2.run.json';
import gninaMolecule from './fixtures/real/gnina.molecule.json';
import gninaPoses from './fixtures/real/gnina.poses.json';
import gninaRun from './fixtures/real/gnina.run.json';
import { MoleculePage } from './MoleculePage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  usePageShortcut: () => undefined,
}));

// WebGL is not there in jsdom: the viewer is a stand-in that keeps what the page handed it.
type ViewerCall = { structureText: string | null; poses?: Array<{ id: string; structureText: string; roles?: unknown }> };
const viewer = vi.hoisted(() => ({ calls: [] as ViewerCall[] }));
vi.mock('../../shared/viewer', async (importOriginal) => ({
  ...(await importOriginal<typeof ViewerModule>()),
  ViewerShell: (props: ViewerCall) => {
    viewer.calls.push(props);
    return <div data-viewer-stub="" />;
  },
}));

const clone = <T,>(doc: T): T => JSON.parse(JSON.stringify(doc)) as T;
const LIGAND = adgMolecule.ligand;
const ADG_RUN = 'c3c288c2716f';
const GNINA_RUN = '5092393fba69';
const BOLTZ_RUN = '78242e512564';

type Route = [RegExp, string | ((url: string) => string)];

/** The server, as far as the page asks it for anything: the receptor, a pose as SDF, the explain route; anything else is a 404. */
function stubFetch(routes: Route[] = []): string[] {
  const calls: string[] = [];
  const all: Route[] = [
    ...routes,
    [/\?meta=1/, () => { throw new Error('no meta'); }],
    [/\/receptor/, boltzComplex],
    [/\/poses\//, boltzPoseSdf],
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      const hit = all.find(([pattern]) => pattern.test(url));
      try {
        if (!hit) throw new Error('not in the stub');
        const body = typeof hit[1] === 'function' ? hit[1](url) : hit[1];
        return { ok: true, status: 200, text: async () => body } as Response;
      } catch {
        return { ok: false, status: 404, text: async () => JSON.stringify({ error: { code: 'E_NOT_FOUND', title: 'not found' } }) } as Response;
      }
    }),
  );
  return calls;
}

function mount(opts: { id: string; run: unknown; molecule: unknown; poses: unknown; routes?: Route[] }) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const ligand = (opts.molecule as { ligand: string }).ligand;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(runQuery(opts.id).queryKey, opts.run as never);
  qc.setQueryData(resultsQuery(opts.id, {}).queryKey, { columns: [], rows: [{ ligand, rank: 1, status: 'done' }], total: 1 } as never);
  qc.setQueryData(resultQuery(opts.id, ligand).queryKey, opts.molecule as never);
  qc.setQueryData(posesQuery(opts.id, ligand).queryKey, opts.poses as never);
  const calls = stubFetch(opts.routes);
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/results/$ligand', component: MoleculePage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({
    routeTree: root.addChildren([page, stub]),
    history: createMemoryHistory({ initialEntries: [`/screens/${opts.id}/results/${ligand}`] }),
  });
  const view = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { ...view, router, calls, ligand };
}

const card = (container: HTMLElement, id: string) => container.querySelector(`[data-score-card="${id}"]`) as HTMLElement;
const lastOverlay = () => viewer.calls.at(-1)?.poses?.[0];

afterEach(() => {
  vi.unstubAllGlobals();
  viewer.calls.length = 0;
  window.history.replaceState(null, '', '/');
});

describe('AutoDock-GPU result (F171, F172, F173, F170)', () => {
  async function open() {
    const m = mount({ id: ADG_RUN, run: adgRun, molecule: adgMolecule, poses: adgPoses, routes: [[/\/explain\?field=autodock-gpu\.score/, JSON.stringify(adgExplain)]] });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    return m;
  }

  it('F171 shows the Ki and the free energy as cards, from the engine cell, each with its unit', async () => {
    const { container } = await open();
    expect(card(container, 'autodock-gpu:score').textContent).toContain('Estimated free energy of binding');
    expect(card(container, 'autodock-gpu:score').textContent).toContain('−6.43');
    expect(card(container, 'autodock-gpu:score').textContent).toContain('kcal/mol');
    const ki = card(container, 'autodock-gpu:ki_uM');
    expect(ki.textContent).toContain('Derived inhibition constant (Ki)');
    expect(ki.textContent).toContain('19');
    expect(ki.textContent).toContain('µM');
    expect(container.querySelector('dl > div[data-score-card="autodock-gpu:ki_uM"]')).toBeTruthy();   // a card of the grid, not a loose figure
  });

  // N052: the real document's Ki carries no range (the popover's words do), so the card shows none; a document that carries one (`uncertainty`, in the Ki's unit) gets it.
  it('N052 shows the range of the Ki when the document carries one, and leaves it out when it does not', async () => {
    const without = await open();
    expect(card(without.container, 'autodock-gpu:ki_uM').querySelector('[data-ki-range]')).toBeNull();
    cleanup();
    const doc = clone(adgMolecule) as unknown as { engines: Record<string, { extras: Record<string, Record<string, unknown>> }> };
    doc.engines['autodock-gpu']!.extras.ki_uM!.uncertainty = { low: 0.21, high: 180, kind: 'usual docking error' };
    const m = mount({ id: ADG_RUN, run: adgRun, molecule: doc, poses: adgPoses });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    const range = card(m.container, 'autodock-gpu:ki_uM').querySelector('[data-ki-range]');
    expect(range?.textContent?.replace(/\s/g, ' ')).toBe('Range for the usual docking error: 210 nM to 180 µM');      // the units are set apart by a no-break space
  });

  it('F171 says how the search ended in the engine\'s own words, with the numbers the DLG gave', async () => {
    const { container } = await open();
    const search = container.querySelector('[data-search-facts="autodock-gpu"]') as HTMLElement;
    expect(search.querySelector('[data-stop-reason]')?.textContent).toContain('evaluation limit reached, not converged');
    expect(search.querySelector('[data-stop-reason="not_converged"]')?.textContent).toContain('Not converged');
    expect(search.textContent).toContain('75 of 100 runs agree on the best pose');
    expect(search.textContent).toContain('4 clusters of poses');
    expect(search.textContent).toContain('Run energies from −6.43 to −5.56 kcal/mol');
    expect(search.textContent).toContain('261,051 evaluations, limit 244,898');
  });

  it('F172 shows the notice the run raised for this molecule and engine', async () => {
    const { container } = await open();
    const notice = container.querySelector('[data-engine-notices="autodock-gpu"] [data-notice="ADG-NOT-CONVERGED"]') as HTMLElement;
    expect(notice.textContent).toContain('the evaluation limit was reached before the search converged');
    expect(notice.textContent).toContain('evaluation limit reached, not converged');
  });

  it('F172 gives the NA-TZ reading of the top pose when the run was measured, and no flag when nothing is held', async () => {
    const { container } = await open();
    expect(container.querySelector('[data-na-tz="none"]')?.textContent).toContain('No atom of the top pose is typed NA.');
    expect(container.querySelector('[data-molecule-flag]')).toBeNull();
    expect(container.querySelector('[data-pose-na-tz]')).toBeNull();                       // no pose has an NA atom: no column
  });

  it('F173 loads the five parts of a figure\'s popover from the explain route, with the same-engine comparison guard', async () => {
    const { calls, container } = await open();
    const user = userEvent.setup();
    await user.hover(card(container, 'autodock-gpu:score').querySelector('button') as HTMLElement);
    expect(await screen.findByText(/Only autodock-gpu scores from this screen/)).toBeTruthy();
    expect(screen.getByText(/about ±2 kcal\/mol for this kind of score/)).toBeTruthy();
    expect(calls.some((u) => u.endsWith(`/api/runs/${ADG_RUN}/results/${LIGAND}/explain?field=autodock-gpu.score`))).toBe(true);
  });

  it('F170 sends the engine\'s run number to the rescoring, not the position in the table', async () => {
    const { container } = await open();
    const link = () => container.querySelector('a[href*="/rescore"]') as HTMLAnchorElement;
    const param = (name: string) => new URL(link().href, 'http://localhost').searchParams.get(name);
    // the page opens on the best pose, which is run 92 and rank 1
    expect(param('pose')).toBe('92');
    expect(param('engine')).toContain('autodock-gpu');
    // rank 2 is run 4
    const rows = [...container.querySelectorAll<HTMLElement>('tr[data-pose]')];
    const second = rows[1] as HTMLElement;
    expect(within(second).getByRole('rowheader').textContent).toContain('2');
    expect(second.querySelector('[data-pose-number="4"]')?.textContent).toBe('pose 4');
    const user = userEvent.setup();
    await user.click(within(second).getByRole('button', { name: 'Show pose in 3D' }));
    await waitFor(() => expect(param('pose')).toBe('4'));
  });
});

describe('GNINA result (F168, F174)', () => {
  async function open() {
    const m = mount({ id: GNINA_RUN, run: gninaRun, molecule: gninaMolecule, poses: gninaPoses });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    return m;
  }

  it('F168 words the headline as the Vina-style affinity in kcal/mol, lower is stronger, and never as the neural affinity', async () => {
    const { container } = await open();
    const headline = card(container, 'gnina:score');
    expect(headline.textContent).toContain('Vina-style affinity (minimizedAffinity)');
    expect(headline.textContent).toContain('−10.62');
    expect(headline.textContent).toContain('kcal/mol');
    expect(headline.textContent).toContain('lower is better');
    expect(headline.textContent).not.toContain('Neural affinity');
    expect(headline.textContent).not.toContain('higher is stronger');
  });

  it('F168 shows CNNaffinity and CNNscore as cards of their own, with their own units', async () => {
    const { container } = await open();
    const affinity = card(container, 'gnina:cnn_affinity');
    expect(affinity.textContent).toContain('Neural affinity (CNNaffinity)');
    expect(affinity.textContent).toContain('5.67');
    expect(affinity.textContent).toContain('pK');
    expect(affinity.textContent).not.toContain('kcal/mol');
    expect(card(container, 'gnina:cnn_score').textContent).toContain('0.82');
    expect(card(container, 'gnina:cnn_vs').textContent).toContain('Screening score (CNN_VS)');
  });

  it('F174 says which pose the page opened on and which one GNINA favours, and tags the rows', async () => {
    const { container } = await open();
    expect(container.querySelector('[data-pose-choice="gnina"]')?.textContent).toBe(
      "These numbers are for pose 1 of 9, the pose with the best Vina score. GNINA's own favourite is pose 1.",
    );
    const first = container.querySelector('tr[data-pose]') as HTMLElement;
    expect(first.querySelector('[data-pose-tag="best"]')?.textContent).toBe('Best Vina score');
    expect(first.querySelector('[data-pose-tag="engine_top"]')?.textContent).toBe("GNINA's favourite");
  });

  it('F174 tells apart the pose it opened on from GNINA\'s favourite when they differ', async () => {
    const doc = clone(gninaPoses);
    const group = doc.engines.gnina as unknown as { best_pose_id: string; poses: Array<{ pose_id: string; is_best: boolean }> };
    const other = group.poses[3] as (typeof group.poses)[number];
    group.poses.forEach((p) => { p.is_best = false; });
    other.is_best = true;
    group.best_pose_id = other.pose_id;
    const m = mount({ id: GNINA_RUN, run: gninaRun, molecule: gninaMolecule, poses: doc });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    const rows = [...m.container.querySelectorAll<HTMLElement>('tr[data-pose]')];
    expect(rows[0]?.querySelector('[data-pose-tag="engine_top"]')).toBeTruthy();
    expect(rows[0]?.querySelector('[data-pose-tag="best"]')).toBeNull();
    expect(rows[3]?.querySelector('[data-pose-tag="best"]')?.textContent).toBe('Best Vina score');
    // and the pose on show is the best Vina one
    expect(m.container.querySelector('a[href*="/rescore"]')?.getAttribute('href')).toContain('pose=4');
  });
});

describe('F169: a score declared not valid is not shown as a normal result', () => {
  it('strikes the score and the Ki through and says Not valid, as the Results list does', async () => {
    const doc = clone(adgMolecule) as unknown as Record<string, unknown> & { engines: Record<string, Record<string, unknown>> };
    const cell = doc.engines['autodock-gpu'] as Record<string, unknown> & { score: Record<string, unknown>; flex: Record<string, unknown> };
    cell.score = { ...cell.score, invalid: true, reason: 'ENGINE_DISAGREES: the engine used a different number of free bonds than Ligandry wrote' };
    cell.flex = { ...cell.flex, valid: false };
    cell.notices = [];
    doc.flags = ['ENGINE_DISAGREES'];
    const m = mount({ id: ADG_RUN, run: adgRun, molecule: doc, poses: adgPoses });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    for (const id of ['autodock-gpu:score', 'autodock-gpu:ki_uM']) {
      const figure = card(m.container, id).querySelector('[data-figure-state]') as HTMLElement;
      expect(figure.getAttribute('data-invalid'), id).toBe('ENGINE_DISAGREES');
      expect(figure.textContent, id).toContain('Not valid');
    }
    // the efficiencies derive from that score
    for (const metric of ['ligand_efficiency', 'lle']) {
      expect(m.container.querySelector(`[data-metric="${metric}"] [data-invalid="ENGINE_DISAGREES"]`), metric).toBeTruthy();
    }
    // drug-likeness is a property of the structure, not of the docking: it stands
    expect(m.container.querySelector('[data-metric="qed_estimate"] [data-invalid]')).toBeNull();
    expect(m.container.querySelector('[data-molecule-flag="ENGINE_DISAGREES"]')?.textContent).toBe('Score not valid');
  });

  it('leaves a valid score alone', async () => {
    const m = mount({ id: ADG_RUN, run: adgRun, molecule: adgMolecule, poses: adgPoses });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    expect(m.container.querySelector('[data-invalid]')).toBeNull();
  });
});

describe('F172: a top pose held by a TZ pseudo-atom is visible where the pose is judged', () => {
  async function openHeld() {
    const doc = clone(adgMolecule) as unknown as Record<string, unknown> & { engines: Record<string, Record<string, unknown>> };
    const cell = doc.engines['autodock-gpu'] as Record<string, unknown> & { na_tz: Record<string, unknown> };
    cell.na_tz = { ...cell.na_tz, na_atoms: 3, pool_near: 14, pool_captured: 6, top: { min_distance_A: 0.62, atom: 7, n_na: 3, captured: true, near: true } };
    doc.flags = ['ADG-NA-TZ-CAPTURE'];
    const poses = clone(adgPoses);
    const list = poses.engines['autodock-gpu'].poses as unknown as Array<Record<string, unknown>>;
    list.find((p) => p.is_best)!.na_tz = { min_distance_A: 0.62, atom: 7, n_na: 3, captured: true, near: true };
    list[0]!.na_tz = { min_distance_A: 2.1, atom: 7, n_na: 3, captured: false, near: true };
    list[1]!.na_tz = { min_distance_A: 5.4, atom: 7, n_na: 3, captured: false, near: false };
    list[2]!.in_box = false;
    const m = mount({ id: ADG_RUN, run: adgRun, molecule: doc, poses });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    return m;
  }

  it('shows the flag among the badges of the molecule, in the words the Results table uses (N031)', async () => {
    const { container } = await openHeld();
    expect(container.querySelector('[data-molecule-flag="ADG-NA-TZ-CAPTURE"]')?.textContent).toBe('NA-TZ capture');
  });

  it('N031: explains the flag in a popover, with the numbers of this molecule, as the Results table does', async () => {
    const { container } = await openHeld();
    const trigger = container.querySelector('[data-molecule-flag="ADG-NA-TZ-CAPTURE"] button') as HTMLElement;
    expect(trigger.getAttribute('aria-label')).toBe(`NA-TZ capture of ${LIGAND}: what it means`);
    const user = userEvent.setup();
    await user.click(trigger);
    const notice = await waitFor(() => {
      const found = document.querySelector('[data-na-tz-notice]');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(notice.textContent).toContain('0.62 Å');
    expect(notice.textContent).toContain('atom 7');
    expect(notice.textContent).toContain('ADG-NA-TZ-CAPTURE');
  });

  it('shows the reading, and the notice that says what to make of it, with the numbers of this molecule', async () => {
    const { container } = await openHeld();
    const reading = container.querySelector('[data-na-tz="captured"]') as HTMLElement;
    expect(reading.textContent).toContain('atom 7');
    expect(reading.textContent).toContain('0.62 Å');
    expect(reading.textContent).toContain('inside the 1.0 Å limit');
    expect(reading.textContent).toContain('14 of the 100 poses of this search');
    const notice = container.querySelector('[data-notice="ADG-NA-TZ-CAPTURE"]') as HTMLElement;
    expect(notice.textContent).toContain('The top pose holds a nitrogen typed NA 0.62 Å from a TZ pseudo-atom (atom 7).');
    expect(notice.textContent).toContain('possible artefact of the grid');
  });

  it('marks the pose in the table: captured, near, far, and the one outside the box', async () => {
    const { container } = await openHeld();
    expect(screen.getByRole('columnheader', { name: 'NA–TZ' })).toBeTruthy();
    const marks = [...container.querySelectorAll<HTMLElement>('[data-pose-na-tz]')].map((cell) => [cell.getAttribute('data-pose-na-tz'), cell.textContent]);
    expect(marks).toContainEqual(['captured', 'captured, 0.62 Å']);
    expect(marks).toContainEqual(['near', 'near, 2.10 Å']);
    expect(marks).toContainEqual(['far', '5.40 Å']);
    expect(container.querySelectorAll('[data-pose-tag="outside_box"]')).toHaveLength(1);
  });
});

describe('N031: the flags of a molecule say what they mean, in the words of the Results table', () => {
  it('words a flag it has words for, keeps its code as the tooltip, and shows a code it has none for as the code', async () => {
    const doc = clone(adgMolecule) as unknown as Record<string, unknown>;
    doc.flags = ['OVER_LIMIT', 'PREP_FAILED', 'RIGID_BODY', 'A_CODE_NOBODY_WORDED'];
    const m = mount({ id: ADG_RUN, run: adgRun, molecule: doc, poses: adgPoses });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    const flag = (code: string) => m.container.querySelector(`[data-molecule-flag="${code}"]`) as HTMLElement;
    expect(flag('OVER_LIMIT').textContent).toBe('More free bonds than the engine accepts');
    expect(flag('OVER_LIMIT').querySelector('[title="OVER_LIMIT"]')).toBeTruthy();
    expect(flag('PREP_FAILED').textContent).toBe('Not prepared');
    expect(flag('RIGID_BODY').textContent).toBe('Docked as one rigid piece');
    expect(flag('A_CODE_NOBODY_WORDED').textContent).toBe('A_CODE_NOBODY_WORDED');
    expect(flag('A_CODE_NOBODY_WORDED').querySelector('.mono')).toBeTruthy();
  });
});

describe('F216: an induced-fit pose is drawn with its ligand', () => {
  const BOLTZ_ROUTES: Route[] = [
    [/part=complex/, boltzComplex],
    [/part=protein/, 'ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n'],
  ];

  async function open() {
    const m = mount({ id: BOLTZ_RUN, run: boltzRun, molecule: boltzMolecule, poses: boltzPoses, routes: BOLTZ_ROUTES });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    return m;
  }

  it('hands the viewer ONE document: the complex, with the ligand as HETATM, never a protein and an SDF in one text', async () => {
    const { calls } = await open();
    await waitFor(() => expect(lastOverlay()?.structureText).toContain('HETATM'));
    const text = lastOverlay()?.structureText ?? '';
    expect(text).toMatch(/^HETATM.*LIG|\nHETATM.*LIG/);
    expect(text).not.toContain('V2000');
    expect(text.split('\n').filter((l) => l.startsWith('HETATM'))).toHaveLength(22);          // the 22 atoms of the ligand
    expect(calls.some((u) => /\/poses\/[^?]+\?format=pdb&part=complex$/.test(u))).toBe(true);
    expect(calls.some((u) => u.includes('part=protein'))).toBe(false);
    // the bond roles of the pose count the atoms of its SDF, so none is drawn on the complex
    expect(lastOverlay()?.roles ?? null).toBeNull();
  });

  it('draws the pose alone, as SDF with its bond orders, when the predicted protein is switched off', async () => {
    const { calls } = await open();
    await waitFor(() => expect(lastOverlay()?.structureText).toContain('HETATM'));
    const complexCalls = calls.filter((u) => u.includes('part=complex')).length;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show predicted protein trace' }));
    await waitFor(() => expect(lastOverlay()?.structureText).toContain('V2000'));
    expect(lastOverlay()?.structureText).not.toContain('ATOM  ');
    expect(calls.filter((u) => u.includes('part=complex'))).toHaveLength(complexCalls);
  });

  it('still shows the ligand when the complex cannot be read', async () => {
    const m = mount({ id: BOLTZ_RUN, run: boltzRun, molecule: boltzMolecule, poses: boltzPoses, routes: [[/part=complex/, () => { throw new Error('gone'); }]] });
    await m.router.load();
    await screen.findByRole('heading', { name: LIGAND });
    await waitFor(() => expect(lastOverlay()?.structureText).toContain('V2000'));
  });
});
