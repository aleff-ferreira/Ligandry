import { describe, expect, it } from 'vitest';
import { normalizePresets } from '../../../shared/form';
import { canSelectEngine, planFixtures as f } from '../../../shared/plan';
import { applyCustom, applyPreset, blockedOf, cardText, catalogueKey, editAllEngines, editEngine, effectiveValues, isReady, isUsed, presetState, readDevices, seedOf, shellJoin, sortEngines, readyEnginesChange, recommendedFirst } from './engineModel';

const presets = normalizePresets(f.AD_PRESETS);

describe('the order and the state of the cards (UX_SPEC 4.4)', () => {
  it('puts the engines in the fixed order whatever order they arrive in, and a registered test engine last', () => {
    const shuffled = [f.engineDoc('boltz2'), { ...f.engineDoc('gnina'), id: 'zz-test' }, f.engineDoc('autodock-gpu'), f.engineDoc('dynamicbind'), f.engineDoc('vina-gpu'), f.engineDoc('gnina')];
    expect(sortEngines(shuffled).map((e) => e.id)).toEqual(['autodock-gpu', 'gnina', 'vina-gpu', 'boltz2', 'dynamicbind', 'zz-test']);
  });

  it('reads whether an engine is ready from its state', () => {
    expect(isReady(f.engineDoc('autodock-gpu'))).toBe(true);
    expect(isReady(f.engineDoc('vina-gpu'))).toBe(false);
    expect(isReady(f.engineDoc('autodock-gpu', { state: 'needs_repair', installed: true }))).toBe(false);
  });

  it('reserves non-ready states for explicit choices permitted by the server', () => {
    for (const state of ['check_again', 'update_available'] as const) {
      const engine = f.engineDoc('gnina', { state, usable: true });
      expect(isReady(engine)).toBe(false);
      expect(canSelectEngine(engine)).toBe(true);
      expect(canSelectEngine({ ...engine, installed: false })).toBe(false);
      expect(canSelectEngine({ ...engine, usable: false })).toBe(false);
      expect(canSelectEngine({ ...engine, usable: undefined } as unknown as typeof engine)).toBe(false);
    }
    expect(canSelectEngine(f.engineDoc('gnina', { state: 'needs_repair', usable: true }))).toBe(false);
    expect(isReady(f.engineDoc('gnina', { usable: false }))).toBe(false);
  });

  it('calls an entry of the draft used unless it says use: false', () => {
    expect(isUsed(f.draftEngine('gnina'))).toBe(true);
    expect(isUsed(f.draftEngine('gnina', { use: false }))).toBe(false);
    expect(isUsed({} as never)).toBe(true);
    expect(isUsed(undefined)).toBe(false);
  });

  it('reads a block as { code, reason } and an empty list as no block', () => {
    expect(blockedOf(f.engineDoc('vina-gpu', { blocked: { code: 'VG-NO-OPENCL', reason: 'This computer has no OpenCL driver.' } }))?.code).toBe('VG-NO-OPENCL');
    expect(blockedOf({ ...f.engineDoc('vina-gpu'), blocked: [] as never })).toBeNull();
  });

  it('names the namespace of each engine in the catalogue', () => {
    expect(catalogueKey('autodock-gpu')).toBe('adg');
    expect(catalogueKey('dynamicbind')).toBe('db');
    expect(catalogueKey('cellgemma')).toBe('cg');
    expect(catalogueKey('something-else')).toBe('something-else');
  });

  it('puts an engine with no accent colour, such as cellgemma, after the five and keeps the order the server gave among them', () => {
    const shuffled = [{ ...f.engineDoc('gnina'), id: 'cellgemma' }, f.engineDoc('dynamicbind'), f.engineDoc('autodock-gpu'), { ...f.engineDoc('gnina'), id: 'zz-test' }];
    expect(sortEngines(shuffled).map((e) => e.id)).toEqual(['autodock-gpu', 'dynamicbind', 'cellgemma', 'zz-test']);
  });

  it('reads the final copy of the card from the description, or from the catalogue when only its id was sent', () => {
    expect(cardText(f.engineDoc('autodock-gpu'), 'reads')).toBe('Reads: the prepared PDBQT file');
    const byId = f.engineDoc('autodock-gpu', { card: { what: 'engines.adg.card.what', protein: 'engines.adg.card.protein', molecule: 'engines.adg.card.molecule', score: 'engines.adg.card.score', reads: 'engines.adg.card.reads' } });
    expect(cardText(byId, 'protein')).toBe('The protein is held rigid.');
    expect(cardText(byId, 'score', { per_bond: '0.2983' })).toContain('0.2983');
  });
});

describe('presets and the Custom diff (UX_SPEC 4.4, 10.7)', () => {
  it('names the preset while the values still equal it', () => {
    const entry = f.draftEngine('autodock-gpu', { preset: 'balanced', params: { nrun: 50 } });
    expect(presetState(entry, presets, undefined, false)).toEqual({ chip: 'balanced', base: 'balanced', diff: [] });
  });

  it('turns to Custom as soon as one value stops equalling it, with the diff against the preset', () => {
    const entry = f.draftEngine('autodock-gpu', { preset: 'balanced', params: { nrun: 80, lsit: 100 } });
    const state = presetState(entry, presets, undefined, false);
    expect(state.chip).toBe('custom');
    expect(state.base).toBe('balanced');
    expect(state.diff).toEqual([
      { key: 'nrun', preset: 50, value: 80 },
      { key: 'lsit', preset: undefined, value: 100 },
    ]);
  });

  it('believes the Plan when it is current', () => {
    const entry = f.draftEngine('autodock-gpu', { preset: 'balanced', params: { nrun: 80 } });
    const plan = f.planEngine('autodock-gpu', { preset: { id: 'custom', diff: [{ key: 'nrun', preset: 50, value: 80 }] } });
    expect(presetState(entry, presets, plan, true)).toEqual({ chip: 'custom', base: 'balanced', diff: [{ key: 'nrun', preset: 50, value: 80 }] });
  });

  it('applies a preset by replacing the values it sets and keeping the person other settings', () => {
    const entry = f.draftEngine('autodock-gpu', { preset: 'balanced', params: { nrun: 80, lsmet: 'sw' } });
    const next = applyPreset(entry, presets.find((p) => p.id === 'max_accuracy') ?? null, 'max_accuracy');
    expect(next.preset).toBe('max_accuracy');
    expect(next.params).toEqual({ lsmet: 'sw' });
  });

  it('keeps every value as it is when Custom is chosen, so that only the label changes', () => {
    const entry = f.draftEngine('autodock-gpu', { preset: 'balanced', params: {} });
    expect(applyCustom(entry, { nrun: 50, heuristics: true })).toMatchObject({ preset: 'custom', params: { nrun: 50, heuristics: true } });
  });
});

describe('the values on screen', () => {
  it('layers the defaults, the preset, what the Plan reports and then what the person set', () => {
    const plan = f.planEngine('autodock-gpu');
    const v = effectiveValues({ nrun: 20, lsmet: 'ad', heuristics: true }, presets[1] ?? null, plan, true, { lsmet: 'sd' });
    expect(v).toMatchObject({ nrun: 50, lsmet: 'sd', heuristics: true, seed: 8415 });
    const stale = effectiveValues({ nrun: 20 }, presets[1] ?? null, plan, false, {});
    expect(stale.nrun).toBe(50);
    expect(stale.seed).toBeUndefined();
  });

  it('takes the seed the person set, else the one the Plan drew', () => {
    const planEngines = [f.planEngine('autodock-gpu'), f.planEngine('gnina')];
    expect(seedOf([f.draftEngine('autodock-gpu')], planEngines)).toEqual({ value: 8415, given: false });
    expect(seedOf([f.draftEngine('autodock-gpu', { seeds: [7] })], planEngines)).toEqual({ value: 7, given: true });
    expect(seedOf([f.draftEngine('autodock-gpu', { use: false, seeds: [7] })], [])).toEqual({ value: null, given: false });
  });
});

describe('edits of the draft', () => {
  const draft = f.draftDoc();

  it('edits one engine and sends the whole list, because a merge patch cannot address one element', () => {
    const change = editEngine(draft, 'gnina', (e) => ({ ...e, use: false }));
    expect((change.engines as { id: string; use: boolean }[]).map((e) => [e.id, e.use])).toEqual([['autodock-gpu', true], ['gnina', false]]);
  });

  it('adds an engine the draft does not list, with the preset the other engines use when this engine has it', () => {
    const only = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { preset: 'balanced' })] });
    const change = editEngine(only, 'gnina', (e) => e, normalizePresets(f.GN_PRESETS));
    const list = change.engines as { id: string; preset: string; use: boolean }[];
    expect(list.map((e) => e.id)).toEqual(['autodock-gpu', 'gnina']);
    expect(list[1]).toMatchObject({ preset: 'balanced', use: true });
  });

  it('F161: Use this puts the draft on the ready engines even when it lists none yet, by adding an entry for each', () => {
    const blank = f.draftDoc({ engines: [] });
    const change = readyEnginesChange(blank, ['autodock-gpu', 'gnina'], (id) => normalizePresets(id === 'gnina' ? f.GN_PRESETS : f.AD_PRESETS));
    const list = change.engines as { id: string; use: boolean; preset: string }[];
    expect(list.map((e) => [e.id, e.use])).toEqual([['autodock-gpu', true], ['gnina', true]]);
    // A new entry starts with the preset the engine recommends (Balanced), not with the first of its list (Fast triage).
    expect(list.map((e) => e.preset)).toEqual(['balanced', 'balanced']);
  });

  it('puts the preset an engine recommends first: the one its description marks, else Balanced, else the list as it is', () => {
    const presets = normalizePresets(f.AD_PRESETS);
    expect(recommendedFirst(presets).map((p) => p.id)).toEqual(['balanced', 'fast_triage', 'max_accuracy']);
    const marked = presets.map((p) => (p.id === 'max_accuracy' ? { ...p, isDefault: true } : p));
    expect(recommendedFirst(marked).map((p) => p.id)).toEqual(['max_accuracy', 'fast_triage', 'balanced']);
    const none = presets.filter((p) => p.id !== 'balanced');
    expect(recommendedFirst(none).map((p) => p.id)).toEqual(['fast_triage', 'max_accuracy']);
  });

  it('F161: Use this switches the entries the draft has, turns off the engines that are not ready, and adds only the ready ones it lacks', () => {
    const draft = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { use: false, preset: 'balanced' }), f.draftEngine('boltz2', { use: true })] });
    const change = readyEnginesChange(draft, ['autodock-gpu', 'gnina'], (id) => normalizePresets(id === 'gnina' ? f.GN_PRESETS : f.AD_PRESETS));
    const list = change.engines as { id: string; use: boolean; preset: string }[];
    expect(list.map((e) => [e.id, e.use])).toEqual([['autodock-gpu', true], ['boltz2', false], ['gnina', true]]);
    expect(list[0]?.preset).toBe('balanced');
    expect(list[2]?.preset).toBe('balanced');
  });

  it('writes one thing to every engine entry that qualifies', () => {
    const change = editAllEngines(draft, (e) => ({ ...e, seeds: [42] }), (e) => e.id === 'gnina');
    expect((change.engines as { id: string; seeds: number[] }[]).map((e) => [e.id, e.seeds])).toEqual([['autodock-gpu', []], ['gnina', [42]]]);
  });
});

describe('hardware and commands', () => {
  it('reads the devices of the contract and of the fixtures of the fake API', () => {
    const contract = readDevices({ devices: [{ id: 'gpu-0', name: 'RTX 5070 Laptop', memory_mb: 8192, memory_free_mb: 7000, allowed: true }] });
    expect(contract).toEqual([{ id: 'gpu-0', name: 'RTX 5070 Laptop', freeMb: 7000, totalMb: 8192, allowed: true }]);
    const older = readDevices({ gpus: [{ id: 'gpu-0-ab', name: 'RTX 4070', memory_mb: 12288, memory_free_mb: 11264 }] });
    expect(older[0]).toMatchObject({ id: 'gpu-0-ab', totalMb: 12288, allowed: true });
    expect(readDevices(null)).toEqual([]);
  });

  it('prints a command line a person can copy, quoting what needs quotes', () => {
    expect(shellJoin(['autodock_gpu_128wi', '--ffile', 'maps/tr.maps.fld', '--note', "it's here"])).toBe("autodock_gpu_128wi --ffile maps/tr.maps.fld --note 'it'\\''s here'");
  });
});
