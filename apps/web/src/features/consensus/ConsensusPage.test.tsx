// Unit tests for CONSENSUS (UX_SPEC 6.6: AC-CONSENSUS-03, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api, consensusPresetsQuery, rankingQuery, runQuery } from '../../shared/api';
import { parseAggregates, resultAggregatesQuery } from '../../shared/charts';
import { copy } from '../../shared/messages';
import { unexplainedDisabledControls } from '../../shared/plan';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ConsensusPage } from './ConsensusPage';

/** What the page last registered for its keyboard shortcut (Ctrl+Enter saves the ranking), null when it registered none. */
const registered = vi.hoisted(() => ({ shortcut: null as { id: string; handler: () => void } | null }));
vi.mock("../../shared/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  usePageShortcut: (shortcut: { id: string; handler: () => void } | null) => {
    registered.shortcut = shortcut;
  },
}));

const RUN_ID = "run-test-consensus";

async function mountConsensus(zeroInitialWeights = false, aggregates?: unknown, ranking: unknown[] = [], runOverride: Record<string, unknown> = {}, rankingDoc?: unknown) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(runQuery(RUN_ID).queryKey, { id: RUN_ID, name: 'Consensus Screen', status: 'finished', ...runOverride } as never);
  qc.setQueryData(rankingQuery(RUN_ID).queryKey, (rankingDoc ?? { method: 'rank', terms: [], ranking }) as never);
  if (aggregates) qc.setQueryData(resultAggregatesQuery(RUN_ID).queryKey, parseAggregates(aggregates));
  qc.setQueryData(consensusPresetsQuery().queryKey, {
    presets: [
      {
        id: "rank-mean",
        title: "Mean rank across engines",
        method: "rank",
        compatibility: false,
        formula:
          "mean(rank_percentile(autodock_dg), rank_percentile(gnina_cnn_affinity))",
        warning: null,
        terms: [
          {
            source: "autodock_dg",
            label: "AutoDock-GPU free energy",
            direction: "lower_better",
            weight: zeroInitialWeights ? -1 : 1,
          },
        ],
      },
      {
        id: "legacy-blend",
        title: "Legacy blended score",
        method: "minmax",
        compatibility: true,
        formula: "0.5 * norm(autodock_dg) + 0.5 * gnina_cnnscore",
        warning: "Mixes pose probability and affinity.",
        terms: [
          {
            source: "autodock_dg",
            label: "AutoDock-GPU free energy",
            direction: "lower_better",
            weight: 1,
          },
        ],
      },
    ],
  } as never);

  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/screens/$id/consensus",
    component: ConsensusPage,
  });
  const stub = createRoute({
    getParentRoute: () => root,
    path: "$",
    component: () => <div>stub</div>,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, stub]),
    history: createMemoryHistory({
      initialEntries: [`/screens/${RUN_ID}/consensus`],
    }),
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
  await screen.findByRole("heading", { name: copy("ui.consensus_page.title") });
  return { ...rendered, router, qc };
}

describe("ConsensusPage", () => {
  it("AC-CONSENSUS-03 & AC-NEW-04: separates standard recipes from Compatibility disclosure, submits POST /api/runs/{id}/ranking, and leaves zero unexplained disabled controls", async () => {
    const postSpy = vi.spyOn(api, "POST").mockResolvedValue({
      data: {
        method: "rank",
        terms: [],
        ranking: [{ rank: 1, ligand: "lig-1", score: 0.92 }],
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { container } = await mountConsensus();

    // Standard preset is outside <details>; compatibility preset is inside <details>.
    const details = container.querySelector("details");
    expect(details).toBeTruthy();
    expect(details?.querySelector('[data-preset="legacy-blend"]')).toBeTruthy();
    expect(details?.querySelector('[data-preset="rank-mean"]')).toBeNull();

    // Selecting compatibility preset surfaces its warning banner.
    fireEvent.click(container.querySelector('[data-preset="legacy-blend"]')!);
    expect(
      screen.getByText("Mixes pose probability and affinity."),
    ).toBeTruthy();

    // Applying ranking sends POST /api/runs/{id}/ranking.
    fireEvent.click(
      screen.getByRole("button", { name: copy("results.consensus.save") }),
    );
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0]?.[0]).toBe("/api/runs/{id}/ranking");

    expect(unexplainedDisabledControls(container)).toEqual([]);
    postSpy.mockRestore();
  });

  it('shows whether the engines agree, and a dot picked in the scatter marks its row in the ranking', async () => {
    const aggregates = {
      engines: ['autodock-gpu', 'gnina'],
      matrix: { engines: ['autodock-gpu', 'gnina'], spearman: [[1, 0.9], [0.9, 1]], n: [[3, 3], [3, 3]] },
      agreement: [{ x: 'autodock-gpu', y: 'gnina', n: 3, spearman: 0.9, rank_points: [[1, 1], [2, 3], [3, 2]], names: ['lig-1', 'lig-2', 'lig-3'], bins2d: null }],
      overlap: { n: 20, sets: { 'autodock-gpu&gnina': 3 }, members: { 'autodock-gpu&gnina': ['lig-1', 'lig-2', 'lig-3'] } },
    };
    const ranking = [{ rank: 1, ligand: 'lig-1', combined: 0.1 }, { rank: 2, ligand: 'lig-3', combined: 0.4 }, { rank: 3, ligand: 'lig-2', combined: 0.7 }];
    const { container } = await mountConsensus(false, aggregates, ranking);
    expect(screen.getByRole('heading', { name: 'Do the engines agree?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'AutoDock-GPU against GNINA: Spearman 0.90 over 3 molecules' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Which molecules do the engines both like?' })).toBeTruthy();

    // Pick lig-3 with the keyboard: Home, ArrowRight, Enter walks to the second dot by x and picks it.
    const listbox = screen.getByRole('listbox');
    fireEvent.focus(listbox);
    fireEvent.keyDown(listbox, { key: 'ArrowRight' });
    fireEvent.keyDown(listbox, { key: 'ArrowRight' });
    fireEvent.keyDown(listbox, { key: 'Enter' });
    const marked = container.querySelector('[data-ranking-row][data-selected="true"]');
    expect(marked?.getAttribute('data-ranking-row')).toBe('lig-3');
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('says so when the server sent no names, and a dot picks no ranking row', async () => {
    const aggregates = {
      engines: ['autodock-gpu', 'gnina'],
      matrix: { engines: ['autodock-gpu', 'gnina'], spearman: [[1, 0.9], [0.9, 1]], n: [[3, 3], [3, 3]] },
      agreement: [{ x: 'autodock-gpu', y: 'gnina', n: 3, spearman: 0.9, rank_points: [[1, 1], [2, 3], [3, 2]], names: null, bins2d: null }],
    };
    const { container } = await mountConsensus(false, aggregates, [{ rank: 1, ligand: 'lig-1', combined: 0.1 }]);
    expect(container.querySelector('[data-no-names]')!.textContent).toMatch(/sent no molecule names with the dots/);
    const listbox = screen.getByRole('listbox');
    fireEvent.focus(listbox);
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(container.querySelector('[data-ranking-row][data-selected="true"]')).toBeNull();
  });

  it('F203: says a screen that was interrupted holds only the molecules that were docked, and a finished screen says nothing', async () => {
    const counts = { counts: { done: 3 }, expected: { ligands: 10, pairs: 10, per_engine: { gnina: 10 } } };
    const interrupted = await mountConsensus(false, undefined, [], { status: 'interrupted', ...counts });
    const notice = interrupted.container.querySelector('[data-run-state="interrupted"]')!;
    expect(notice.textContent).toContain('This screen stopped when Ligandry stopped: 3 of 10 molecules docked.');
    expect(notice.textContent).toContain('not the whole set');
    cleanup();
    const finished = await mountConsensus(false, undefined, [], { status: 'done', ...counts });
    expect(finished.container.querySelector('[data-run-state]')).toBeNull();
  });

  it('F205: the recipe tried on one screen is not carried to the next', async () => {
    const { container, router, qc } = await mountConsensus();
    fireEvent.click(container.querySelector('[data-preset="legacy-blend"]')!);
    expect(container.querySelector('[data-preset="legacy-blend"]')!.getAttribute('aria-pressed')).toBe('true');

    // "Find screen" in the command palette: the same page component, another screen.
    qc.setQueryData(runQuery('other-screen').queryKey, { id: 'other-screen', name: 'Other Screen', status: 'done' } as never);
    qc.setQueryData(rankingQuery('other-screen').queryKey, { method: 'rank', terms: [], ranking: [] } as never);
    void router.navigate({ to: '/screens/$id/consensus', params: { id: 'other-screen' } });
    await waitFor(() => expect(container.querySelector('[data-consensus-page="other-screen"]')).toBeTruthy());
    expect(container.querySelector('[data-preset="rank-mean"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-preset="legacy-blend"]')!.getAttribute('aria-pressed')).toBe('false');
  });

  // ---- N030: one engine only (UX_SPEC 6.6) --------------------------------------------------------------------------------------
  const ONE_ENGINE = { engines: [{ id: 'autodock-gpu', status: 'done', done: 3, total: 3 }] };
  const TWO_ENGINES = { engines: [{ id: 'autodock-gpu', status: 'done', done: 3, total: 3 }, { id: 'gnina', status: 'done', done: 3, total: 3 }] };

  it('N030: a screen docked with one engine says Consensus needs two or more engines, with no recipe, no weights, no Apply and no Ctrl+Enter', async () => {
    const { container } = await mountConsensus(false, undefined, [], ONE_ENGINE);
    const state = container.querySelector('[data-consensus-one-engine]')!;
    expect(state.textContent).toContain('Consensus needs two or more engines');
    expect(state.textContent).toContain('one engine (AutoDock-GPU)');
    expect(screen.getByRole('link', { name: 'Open the Record' }).getAttribute('href')).toBe(`/screens/${RUN_ID}/record`);
    expect(screen.queryByRole('button', { name: copy('results.consensus.save') })).toBeNull();
    expect(container.querySelector('[data-preset]')).toBeNull();
    expect(container.querySelector('[role="slider"], input[type="range"]')).toBeNull();
    expect(registered.shortcut).toBeNull();
  });

  it('N030: a screen docked with two engines keeps the recipes and Apply, and says nothing about one engine', async () => {
    const { container } = await mountConsensus(false, undefined, [], TWO_ENGINES);
    expect(container.querySelector('[data-consensus-one-engine]')).toBeNull();
    expect(screen.getByRole('button', { name: copy('results.consensus.save') })).toBeTruthy();
    expect(registered.shortcut?.id).toBe('consensus.save');
  });

  it('N030: a ranking saved earlier on a one-engine screen is said to still order the results table (there is no way to take it back here)', async () => {
    const saved = { saved: { method: 'rank', terms: [{ source: 'autodock_dg', direction: 'lower_better', weight: 1 }], saved_at: '2026-12-01T10:00:00Z' }, terms_available: [], normalised: { ligands: [], columns: {} }, ranking: [], fingerprints: { groups: 1, text: null } };
    const { container } = await mountConsensus(false, undefined, [], ONE_ENGINE, saved);
    expect(container.querySelector('[data-consensus-one-engine-saved]')!.textContent).toContain('A ranking saved earlier still orders the results table of this screen');
    cleanup();
    const none = await mountConsensus(false, undefined, [], ONE_ENGINE, { ...saved, saved: null });
    expect(none.container.querySelector('[data-consensus-one-engine-saved]')).toBeNull();
  });

  // ---- F211: what the preview is ------------------------------------------------------------------------------------------------
  /** `GET /api/runs/{id}/ranking` of a ranking saved with the rank-mean preset's terms (autodock_dg only in the test's presets). */
  const savedDoc = (over: Record<string, unknown> = {}) => ({
    saved: { method: 'rank', terms: [{ source: 'autodock_dg', direction: 'lower_better', weight: 1 }], saved_at: '2026-12-01T10:00:00Z' },
    terms_available: [],
    normalised: { ligands: ['lig-a', 'lig-b'], columns: { autodock_dg: [1.0, 0.2] }, pareto: [], method: 'rank', incomplete: [] },
    ranking: [
      { rank: 1, ligand: 'lig-a', combined: 1.0, complete: true, pareto: false },
      { rank: 2, ligand: 'lig-b', combined: 0.2, complete: true, pareto: false },
    ],
    fingerprints: { groups: 1, text: null },
    ...over,
  });
  const previewOf = (container: HTMLElement) => container.querySelector('[data-consensus-preview]');

  it('F211: re-weights the saved normalised columns live when the method and the terms are the saved ones', async () => {
    const { container } = await mountConsensus(false, undefined, [], {}, savedDoc());
    const preview = previewOf(container)!;
    expect(preview.getAttribute('data-consensus-preview')).toBe('live');
    expect(preview.textContent).toContain('Live consensus preview');
  });

  it('F211: when the method is changed the preview is the saved ranking, and says so, instead of a preview that did not change', async () => {
    const { container } = await mountConsensus(false, undefined, [], {}, savedDoc());
    fireEvent.click(screen.getByRole('radio', { name: copy('results.consensus.method_minmax') }));
    const preview = previewOf(container)!;
    expect(preview.getAttribute('data-consensus-preview')).toBe('saved');
    expect(preview.textContent).toContain('Saved ranking');
    expect(preview.textContent).not.toContain('Live consensus preview');
    expect(preview.textContent).toContain('Apply ranking');
  });

  it('F211: a recipe whose terms are not the saved ones is not previewed under its own heading with the saved ranking', async () => {
    const { container } = await mountConsensus(false, undefined, [], {}, savedDoc({ normalised: { ligands: ['lig-a', 'lig-b'], columns: { other_term: [1.0, 0.2] }, pareto: [], method: 'rank' } }));
    expect(previewOf(container)!.getAttribute('data-consensus-preview')).toBe('saved');
  });

  it('F211: says no ranking is saved yet instead of leaving the preview out without a word', async () => {
    const { container } = await mountConsensus(false, undefined, [], {}, savedDoc({ saved: null, normalised: { ligands: [], columns: {}, pareto: [] }, ranking: [] }));
    expect(previewOf(container)).toBeNull();
    expect(container.querySelector('[data-consensus-not-saved]')!.textContent).toContain('No ranking is saved for this screen yet');
  });

  it('F211: orders two molecules with the same combined score the way the server does, by name in code-point order', async () => {
    const doc = savedDoc({
      normalised: { ligands: ['a-lig', 'B-lig'], columns: { autodock_dg: [0.5, 0.5] }, pareto: [], method: 'rank' },
      ranking: [],
    });
    const { container } = await mountConsensus(false, undefined, [], {}, doc);
    const names = Array.from(container.querySelectorAll('[data-ranking-row]')).map((li) => li.getAttribute('data-ranking-row'));
    expect(names).toEqual(['B-lig', 'a-lig']);
  });

  it('draws no agreement charts when the server sent none', async () => {
    await mountConsensus();
    expect(screen.queryByRole('heading', { name: 'Do the engines agree?' })).toBeNull();
  });

  it("re-weights normalised columns live and renders Pareto front and rank delta badges as sliders move", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    qc.setQueryData(runQuery(RUN_ID).queryKey, {
      id: RUN_ID,
      name: "Consensus Screen",
      status: "finished",
    } as never);
    qc.setQueryData(rankingQuery(RUN_ID).queryKey, {
      saved: { method: "rrf", terms: [], saved_at: "2026-01-01T00:00:00Z" },
      terms_available: [],
      normalised: {
        ligands: ["benznidazole", "nifurtimox"],
        columns: {
          "autodock-gpu.score": [1.0, 0.2],
          "gnina.cnn_affinity": [0.3, 1.0],
        },
        pareto: ["benznidazole", "nifurtimox"],
      },
      ranking: [
        {
          rank: 1,
          ligand: "benznidazole",
          combined: 0.65,
          complete: true,
          pareto: true,
        },
        {
          rank: 2,
          ligand: "nifurtimox",
          combined: 0.6,
          complete: true,
          pareto: true,
        },
      ],
      fingerprints: { groups: 1, text: null },
    } as never);
    qc.setQueryData(consensusPresetsQuery().queryKey, {
      presets: [
        {
          id: "adg_gnina",
          title: "AutoDock-GPU + GNINA",
          method: "rrf",
          compatibility: false,
          formula: "0.5 * adg + 0.5 * gnina",
          warning: null,
          terms: [
            {
              source: "autodock-gpu.score",
              label: "AutoDock-GPU free energy",
              direction: "lower_better",
              weight: 1,
            },
            {
              source: "gnina.cnn_affinity",
              label: "GNINA CNNaffinity",
              direction: "higher_better",
              weight: 1,
            },
          ],
        },
      ],
    } as never);

    const root = createRootRoute({ component: () => <Outlet /> });
    const page = createRoute({
      getParentRoute: () => root,
      path: "/screens/$id/consensus",
      component: ConsensusPage,
    });
    const router = createRouter({
      routeTree: root.addChildren([page]),
      history: createMemoryHistory({
        initialEntries: [`/screens/${RUN_ID}/consensus`],
      }),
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
    await screen.findByRole("heading", {
      name: copy("ui.consensus_page.title"),
    });

    const preview = container.querySelector("[data-consensus-preview]");
    expect(preview).toBeTruthy();
    expect(preview?.textContent).toContain("Pareto front");
    expect(preview?.textContent).toContain("benznidazole");
  });
});
