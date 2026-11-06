// What NEW.FLEX reads from a Plan (UX_SPEC 5.5): the Decisions that belong to the step, the selected engines with the limits the
// plan carries, the caution band, the histogram of the contract, and nothing computed by the page (U1).
import { describe, expect, it } from 'vitest';
import type { EngineDoc, Plan } from '../../shared/api';
import { auditFailed, auditRunning, auditSampled, bandsOf, flexDecisions, histogramOf, ligandParam, openFlexDecisions, optionsOf, perBondOf, readOnlyOf, selectedEngines } from './model';

const limits = (max: number | null, source: 'probe' | 'unknown' = 'probe') => ({ max_torsions: max, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source, engine_version: '1', checked_at: '2026-01-01T00:00:00.000Z', evidence: 'measured_here' as const });
const decision = (id: string, kind: string, step: string, answered = false) => ({ id, kind, step, question: id, required: true, options: [], affects: { engines: [], ligands: 1, ligand_names: null }, answered_by: answered ? { at: 'x', option: 'o', policy: null, reason: null } : null });
const plan = (over: Record<string, unknown> = {}): Plan => ({ engines: [], decisions: [], flexibility: {}, ...over }) as unknown as Plan;

describe('the Decisions of this step', () => {
  it('takes the server\'s own step, and a flexibility kind wherever the server filed it', () => {
    const p = plan({ decisions: [decision('a', 'over_limit', 'flexibility'), decision('b', 'supplied_pdbqt', 'molecules'), decision('c', 'hetero_group', 'target'), decision('d', 'msa_server', 'flexibility')] });
    expect(flexDecisions(p).map((d) => d.id)).toEqual(['a', 'b', 'd']);
  });
  it('counts only the open ones for the Continue button', () => {
    const p = plan({ decisions: [decision('a', 'over_limit', 'flexibility'), decision('b', 'prep_failed', 'flexibility', true)] });
    expect(openFlexDecisions(p).map((d) => d.id)).toEqual(['a']);
  });
});

describe('selectedEngines', () => {
  const docs = [{ id: 'autodock-gpu', name: 'AutoDock-GPU from the description', limits: limits(11), reads_file: 'pdbqt' }] as unknown as EngineDoc[];
  it('prefers the limits of the plan\'s flexibility block, then the plan\'s engine, then the description', () => {
    const base = { id: 'autodock-gpu', use: true, name: '' };
    expect(selectedEngines(plan({ engines: [{ ...base, limits: limits(22) }], flexibility: { limits: { 'autodock-gpu': limits(33) } } }), docs)[0]?.limits?.max_torsions).toBe(33);
    expect(selectedEngines(plan({ engines: [{ ...base, limits: limits(22) }] }), docs)[0]?.limits?.max_torsions).toBe(22);
    expect(selectedEngines(plan({ engines: [{ ...base }] }), docs)[0]?.limits?.max_torsions).toBe(11);
    expect(selectedEngines(plan({ engines: [{ ...base }] }), [])[0]?.limits).toBeNull();
  });
  it('leaves out an engine that is not used and names the others', () => {
    const out = selectedEngines(plan({ engines: [{ id: 'autodock-gpu', use: true }, { id: 'gnina', use: false }, { id: 'boltz2', use: true, name: 'Boltz-2' }] }));
    expect(out.map((e) => [e.id, e.name])).toEqual([['autodock-gpu', 'AutoDock-GPU'], ['boltz2', 'Boltz-2']]);
  });
});

describe('bandsOf and perBondOf', () => {
  it('reads the caution band from the plan, else from a selected engine\'s description', () => {
    const band = { caution_torsions: 3, unreliable_torsions: 9, source: 's', evidence: 'engine_docs' as const };
    expect(bandsOf(plan({ flexibility: { quality_bands: band } }))).toBe(band);
    const docs = [{ id: 'autodock-gpu', quality_bands: band }] as unknown as EngineDoc[];
    expect(bandsOf(plan({ engines: [{ id: 'autodock-gpu' }] }), docs)).toBe(band);
    expect(bandsOf(plan({ engines: [{ id: 'gnina' }] }), docs)).toBeNull();
  });
  it('takes the coefficient from the description and never types it', () => {
    expect(perBondOf(plan({ engines: [{ id: 'a' }] }), [{ id: 'a', torsional_term_kcal_per_bond: 0.5 }] as unknown as EngineDoc[])).toBe(0.5);
    expect(perBondOf(plan({ engines: [{ id: 'a' }] }), [])).toBeNull();
  });
});

describe('histogramOf', () => {
  it('reads the contract shape: one more edge than counts', () => {
    expect(histogramOf(plan({ flexibility: { histogram: { counts: [1, 2], edges: [0, 5, 10] } } }))).toEqual({ counts: [1, 2], edges: [0, 5, 10] });
  });
  it('draws nothing from a shape it does not know, instead of inventing edges', () => {
    expect(histogramOf(plan({ flexibility: { histogram: [0, 1, 2] } }))).toBeNull();
    expect(histogramOf(plan({ flexibility: { histogram: { counts: [1, 2], edges: [0, 5] } } }))).toBeNull();
    expect(histogramOf(plan({ flexibility: { histogram: { counts: [1, Number.NaN], edges: [0, 5, 10] } } }))).toBeNull();
    expect(histogramOf(plan({ flexibility: {} }))).toBeNull();
  });
});

describe('the audit state and the small readers', () => {
  it('names the three states of the audit', () => {
    const a = (status: string, method = 'full') => plan({ flexibility: { audit: { status, method } } });
    expect(auditRunning(a('running'))).toBe(true);
    expect(auditRunning(a('complete'))).toBe(false);
    expect(auditFailed(a('failed'))).toBe(true);
    expect(auditSampled(a('sampled', 'stratified_sample'))).toBe(true);
    expect(auditSampled(a('complete'))).toBe(false);
  });
  it('reads the draft\'s options as the partial object it is', () => {
    expect(optionsOf(null)).toEqual({});
    expect(optionsOf({ flexibility: { amides: 'flexible' } } as never)).toEqual({ amides: 'flexible' });
  });
  it('reads `?ligand=` as text, even when the router parsed a name as a number', () => {
    expect(ligandParam({ ligand: 123 })).toBe('123');
    expect(ligandParam({ ligand: 'benznidazole' })).toBe('benznidazole');
    expect(ligandParam({})).toBeNull();
    expect(ligandParam({ ligand: '' })).toBeNull();
    expect(ligandParam(undefined)).toBeNull();
  });
});

describe('U13: read-only once the screen exists', () => {
  it('holds the settings of a draft that was started, and says which screen it became', () => {
    expect(readOnlyOf({ status: 'started', run_id: 'a1b2c3d4e5f6' })).toEqual({ locked: true, screenId: 'a1b2c3d4e5f6' });
    expect(readOnlyOf({ status: 'started', run_id: null })).toEqual({ locked: true, screenId: null });
  });
  it('leaves a draft editable, and a missing draft too', () => {
    expect(readOnlyOf({ status: 'draft', run_id: null })).toEqual({ locked: false, screenId: null });
    expect(readOnlyOf(null)).toEqual({ locked: false, screenId: null });
    expect(readOnlyOf(undefined)).toEqual({ locked: false, screenId: null });
  });
});
