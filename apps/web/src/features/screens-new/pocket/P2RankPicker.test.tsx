import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../../shared/ui";
import { P2RankPicker } from "./P2RankPicker";

afterEach(() => vi.unstubAllGlobals());

it("runs the optional predictor and fits the chosen ranked pocket", async () => {
  const data = { available: true, scanned: false, pockets: [] };
  const predicted = { available: true, scanned: true, pockets: [
    { id: "p2rank-model-1", rank: 1, probability: 0.483, residues: ["A:180", "A:181"] },
  ] };
  const transport = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(data)))
    .mockResolvedValueOnce(new Response(JSON.stringify(predicted)));
  vi.stubGlobal("fetch", transport);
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
  expect(transport.mock.calls[1]?.[1]?.method).toBe("POST");
  expect(fit).toHaveBeenCalledWith("p2rank-model-1");
});
