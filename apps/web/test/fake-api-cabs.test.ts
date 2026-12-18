// The fake API's CABS-flex and hosted answers are the shapes the real server sends (API_CONTRACT 8.18, 10A and the gateway's own documents), so a page tested against it meets
// the documents it will get: the estimate is the server's own formula, a held request is a 202 with the submission, an operator's request is not held, and a refusal names its field.
import { describe, expect, it } from 'vitest';
// @ts-expect-error the fake API is plain JavaScript with no declarations
import { capabilities, estimateRequest, listStudies, resultOf, studyDoc } from '../fake-api/data/cabs.mjs';
// @ts-expect-error the fake API is plain JavaScript with no declarations
import { hold, priced, screenEstimate } from '../fake-api/data/hosted.mjs';
// @ts-expect-error the fake API is plain JavaScript with no declarations
import { receptorDoc } from '../fake-api/data/screens.mjs';
// @ts-expect-error the fake API is plain JavaScript with no declarations
import { scenario } from '../fake-api/data/scenarios.mjs';

const sc = (state: string) => scenario({ state, host: 'HF02', faults: [] });
const lookup = (id: string) => receptorDoc(null, id);

describe('the CABS-flex capabilities', () => {
  it('say ready, with the three papers to cite, and not ready with an install fix when the component is missing', () => {
    const ready = capabilities(sc('ready'));
    expect(ready).toMatchObject({ installed: true, ready: true, hosted: false, cyclic: false });
    expect(ready.citation.doi).toBe('10.1093/bioinformatics/btag876');
    expect(ready.also_cite.map((c: { doi: string }) => c.doi)).toEqual(['10.1016/j.str.2023.10.013', '10.1021/acs.jpcb.3c06662']);
    const missing = capabilities(sc('cabs_missing'));
    expect(missing).toMatchObject({ installed: false, ready: false, reason: { code: 'E_CABS_TOOL_MISSING' } });
    expect(missing.fixes[0]).toMatchObject({ kind: 'install', component: 'cabs-flex' });
    expect(sc('cabs_missing').features.cabs_flex).toBe(false);
    expect(sc('ready').features.cabs_dock).toBe(true);
  });
});

describe('the estimate', () => {
  it('is the server\'s formula: the stages in order, calibrated, no GPU, no money', () => {
    const out = estimateRequest({ kind: 'flex', target_id: 'tgt-ubq', preset: 'quick' }, sc('ready'), lookup);
    const e = out.estimate;
    expect(e.stages.map((s: { id: string }) => s.id)).toEqual(['setup', 'build', 'sampling', 'cluster', 'reconstruct', 'analyse']);
    expect(e.evidence).toBe('calibrated');
    expect(e.hardware.gpu.needed).toBe(false);
    expect(e.cost.money).toBeNull();
    expect(e.seconds.typical).toBeCloseTo(e.stages.reduce((n: number, s: { seconds: number }) => n + s.seconds, 0), 0);
    expect(e.seconds.low).toBeLessThan(e.seconds.typical);
    expect(e.seconds.high).toBeGreaterThan(e.seconds.typical);
    expect(e.summary).toBe('76 residues, 250 snapshots');
  });

  it('warns when more models are asked for than the simulation keeps, and refuses a peptide with a letter that is not an amino acid, naming the field', () => {
    const many = estimateRequest({ kind: 'flex', target_id: 'tgt-ubq', preset: 'quick', models: 5000 }, sc('ready'), lookup);
    expect(many.estimate.warnings[0]).toMatch(/5,000 models were asked for but the simulation keeps 250 snapshots/);
    const bad = estimateRequest({ kind: 'peptide', peptide: { sequence: 'HKXLV' } }, sc('ready'), lookup);
    expect(bad.error.fields[0].loc).toEqual(['body', 'peptide', 'sequence']);
    const cyclic = estimateRequest({ kind: 'peptide', peptide: { sequence: 'HKLVQ', cyclic: true } }, sc('ready'), lookup);
    expect(cyclic.error.code).toBe('E_CABS_NEEDS_MODELLER');
    expect(estimateRequest({ kind: 'flex' }, sc('ready'), lookup).error.fields[0].loc).toEqual(['body', 'target_id']);
  });
});

describe('the studies', () => {
  it('has a running one, finished ones of the three kinds and a failed one, newest first', () => {
    const { studies, total } = listStudies(new URLSearchParams());
    expect(total).toBe(5);
    expect(studies.map((s: { status: string }) => s.status).sort()).toEqual(['done', 'done', 'done', 'failed', 'running']);
    expect(listStudies(new URLSearchParams('kind=dock')).studies).toHaveLength(1);
    expect(listStudies(new URLSearchParams('target_id=tgt-ubq')).total).toBe(3);
  });

  it('gives a finished flexibility study the worker\'s own result, and a docking study its landscape', () => {
    const flex = resultOf('3f9a1c0d7b42');
    expect(flex.kind).toBe('flex');
    expect(flex.models).toHaveLength(10);
    expect(flex.residues).toHaveLength(76);
    expect(flex.files.map((f: { name: string }) => f.name)).toContain('ensemble.pdb');
    const dock = resultOf('b84e22a9c1d5');
    expect(dock.landscape.snapshots).toBe(2500);
    expect(dock.landscape.unit).toMatch(/not|CABS/);
    expect(dock.landscape.funnel.lowest).toBe(100);
    expect(resultOf('e92a7d4410bc')).toBeNull();
    expect(studyDoc('e92a7d4410bc').status).toBe('running');
  });
});

describe('the hold of the hosted workstation', () => {
  const held = (state: string) => hold(sc(state), { kind: 'screen', title: 'Screen: x', summary: 'x', estimate: screenEstimate({ molecules: 100 }) });

  it('answers a tester\'s request with the submission and an operator\'s with nothing', () => {
    const answer = held('hosted_user');
    expect(answer.code).toBe('AWAITING_APPROVAL');
    expect(answer.submission).toMatchObject({ kind: 'screen', state: 'pending', stopped: false });
    expect(answer.submission.queue.position).toBeGreaterThan(0);
    expect(held('hosted_operator')).toBeNull();
    expect(held('ready')).toBeNull();
  });

  it('prices an estimate at the gateway\'s rates for the operator, with what it was added up from, and leaves the tester\'s without money', () => {
    const base = screenEstimate({ molecules: 12000 });
    expect(base.cost.money).toBeNull();
    const operators = priced(base);
    expect(operators.cost.money.currency).toBe('BRL');
    expect(operators.cost.money.basis).toMatch(/per kWh \+ .* per GPU hour/);
    expect(operators.cost.money.amount).toBeGreaterThan(0);
    expect(base.hardware.gpu).toMatchObject({ needed: true, device: 'NVIDIA GeForce RTX 4090' });
    expect(base.stages.find((s: { resource: string }) => s.resource === 'gpu').vram_mib).toBeGreaterThan(0);
  });
});
