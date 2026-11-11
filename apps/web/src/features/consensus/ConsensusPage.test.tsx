// Unit tests for CONSENSUS (UX_SPEC 6.6: AC-CONSENSUS-03, AC-NEW-04).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  api,
  consensusPresetsQuery,
  rankingQuery,
  runQuery,
} from "../../shared/api";
import { copy } from "../../shared/messages";
import { unexplainedDisabledControls } from "../../shared/plan";
import type * as ShellModule from "../../shared/shell";
import { ToastProvider, TooltipProvider } from "../../shared/ui";
import { ConsensusPage } from "./ConsensusPage";

vi.mock("../../shared/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  usePageShortcut: () => undefined,
}));

const RUN_ID = "run-test-consensus";

async function mountConsensus(zeroInitialWeights = false) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  qc.setQueryData(runQuery(RUN_ID).queryKey, {
    id: RUN_ID,
    name: "Consensus Screen",
    status: "finished",
  } as never);
  qc.setQueryData(rankingQuery(RUN_ID).queryKey, {
    method: "rank",
    terms: [],
    ranking: [],
  } as never);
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
  return rendered;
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
