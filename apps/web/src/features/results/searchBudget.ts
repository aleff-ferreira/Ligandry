// Which searches ended at the engine's evaluation limit instead of by its own convergence test, read from the notices the server already
// attaches to every result (`engines.<engine>.notices`, each "CODE:ligand").
//
// In the MMP-1 audit of 25 November 2026 all 96 AutoDock-GPU searches of one receptor carried this notice, so the whole ranking rested on an
// evaluation budget that stopped every run before AutoStop could (a ten times larger budget let all 96 stop by AutoStop, and moved the best
// pose by more than 2 Å in 10 of the 48 hydrated jobs), yet nothing on the results page said so. The notice was only a toast during the live run.
// This file counts; it makes no judgement about the size of the effect, which belongs to the sentence the page prints.

export const NOT_CONVERGED_CODE = 'ADG-NOT-CONVERGED';

/** One engine's search of one molecule: did it finish, and did the evaluation limit end it. */
export interface SearchOutcome {
  engine: string;
  capped: boolean;
}

export interface SearchBudgetSummary {
  engine: string;
  /** Searches that ended at the evaluation limit. */
  capped: number;
  /** Searches that finished, whichever way they ended. */
  total: number;
}

type EngineCell = { status?: string; notices?: unknown } | null | undefined;

/** The finished searches of a row, each marked when the server says the evaluation limit ended it. */
export function searchOutcomesOf(engines: Record<string, EngineCell> | null | undefined): SearchOutcome[] {
  if (!engines) return [];
  return Object.entries(engines).flatMap(([engine, cell]) => {
    if (!cell || (cell.status !== undefined && cell.status !== 'done')) return [];
    const notices = Array.isArray(cell.notices) ? cell.notices : [];
    const capped = notices.some((n) => typeof n === 'string' && (n === NOT_CONVERGED_CODE || n.startsWith(`${NOT_CONVERGED_CODE}:`)));
    return [{ engine, capped }];
  });
}

/** One entry per engine that has at least one capped search, with the count of its finished searches; empty when nothing was capped. */
export function searchBudgetSummary(rows: ReadonlyArray<{ searches: readonly SearchOutcome[] }>): SearchBudgetSummary[] {
  const byEngine = new Map<string, SearchBudgetSummary>();
  for (const row of rows) {
    for (const { engine, capped } of row.searches) {
      const entry = byEngine.get(engine) ?? { engine, capped: 0, total: 0 };
      entry.total += 1;
      entry.capped += capped ? 1 : 0;
      byEngine.set(engine, entry);
    }
  }
  return [...byEngine.values()].filter((entry) => entry.capped > 0);
}
