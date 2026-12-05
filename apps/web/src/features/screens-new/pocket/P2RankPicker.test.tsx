import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../../../shared/api";
import { TooltipProvider } from "../../../shared/ui";
import { P2RankPicker } from "./P2RankPicker";

afterEach(() => vi.restoreAllMocks());

const answer = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

it("runs the optional predictor and fits the chosen ranked pocket", async () => {
  const data = { available: true, scanned: false, method: "P2Rank 2.5.1", pockets: [] };
  const predicted = { available: true, scanned: true, method: "P2Rank 2.5.1", pockets: [
    { id: "p2rank-model-1", rank: 1, center: [1, 2, 3], probability: 0.483, residues: ["A:180", "A:181"], surface_atoms: 12, method: "P2Rank 2.5.1" },
  ] };
  const get = vi.spyOn(api, "GET").mockResolvedValue(answer(data));
  const post = vi.spyOn(api, "POST").mockResolvedValue(answer(predicted));
  const fit = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TooltipProvider>
    <P2RankPicker receptorId="target" revision={1} fitting={false} onFit={fit} />
  </TooltipProvider></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /predict pockets with p2rank/i }));
  expect(await screen.findByText(/48% site probability/i)).toBeTruthy();
  expect(screen.getByText("A:180, A:181")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /fit/i }));
  expect(get).toHaveBeenCalledWith("/api/receptors/{id}/pockets/p2rank", { params: { path: { id: "target" } } });     // the typed operation, with the target's id
  expect(post).toHaveBeenCalledWith("/api/receptors/{id}/pockets/p2rank", { params: { path: { id: "target" } } });    // and the prediction is a POST of it
  expect(fit).toHaveBeenCalledWith("p2rank-model-1");
});
