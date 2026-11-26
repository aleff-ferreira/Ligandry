// Searches that ended at the evaluation limit (see searchBudget.ts).
import { describe, expect, it } from 'vitest';
import { NOT_CONVERGED_CODE, searchBudgetSummary, searchOutcomesOf } from './searchBudget';

// The cell the real server wrote for a finished AutoDock-GPU search of one protomer (Ligandry 0.3.4, MMP-1 audit of 25 November 2026).
const REAL_CELL = { status: 'done', notices: ['ADG-NOT-CONVERGED:Quercetin_MMP_assay_pH_7_50_structure_editor_4primeO'], seeds: [173] };

describe('searchOutcomesOf', () => {
  it('marks a finished search whose notice says the evaluation limit ended it', () => {
    expect(searchOutcomesOf({ 'autodock-gpu': REAL_CELL })).toEqual([{ engine: 'autodock-gpu', capped: true }]);
    expect(searchOutcomesOf({ 'autodock-gpu': { status: 'done', notices: [NOT_CONVERGED_CODE] } })[0]!.capped).toBe(true);
  });

  it('leaves a search with other notices, or none, unmarked, and ignores a search that did not finish', () => {
    expect(searchOutcomesOf({ 'autodock-gpu': { status: 'done', notices: ['X-LIG-RIGID:lig'] }, gnina: { status: 'done' } })).toEqual([
      { engine: 'autodock-gpu', capped: false },
      { engine: 'gnina', capped: false },
    ]);
    expect(searchOutcomesOf({ 'autodock-gpu': { status: 'failed', notices: ['ADG-NOT-CONVERGED:lig'] }, gnina: { status: 'skipped' } })).toEqual([]);
    expect(searchOutcomesOf({ 'autodock-gpu': { notices: 'not a list' } })).toEqual([{ engine: 'autodock-gpu', capped: false }]);
    expect(searchOutcomesOf(undefined)).toEqual([]);
  });
});

describe('searchBudgetSummary', () => {
  const row = (capped: boolean) => ({ searches: [{ engine: 'autodock-gpu', capped }] });

  it('counts the capped searches against the finished ones, per engine', () => {
    expect(searchBudgetSummary([row(true), row(true), row(false)])).toEqual([{ engine: 'autodock-gpu', capped: 2, total: 3 }]);
    expect(searchBudgetSummary([{ searches: [{ engine: 'autodock-gpu', capped: true }, { engine: 'gnina', capped: false }] }])).toEqual([
      { engine: 'autodock-gpu', capped: 1, total: 1 },
    ]);
  });

  it('says nothing when no search was capped', () => {
    expect(searchBudgetSummary([row(false), row(false)])).toEqual([]);
    expect(searchBudgetSummary([])).toEqual([]);
  });
});
