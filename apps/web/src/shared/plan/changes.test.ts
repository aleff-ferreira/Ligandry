import { describe, expect, it } from 'vitest';
import { normalizeSchema } from '../form';
import { normalizeReceptor } from './receptor';
import { applyMergePatch, type Plain } from './patch';
import { changeLabel, collectChanges, composeResets, defaultDecimals, defaultPresetOf, defaultText, flexDefaultOf, flexLabelText, flexValueText, formatSettingValue, isDefaultValue, settingMeta } from './changes';
import { makeDefaults } from './defaults';
import { planFixtures as f } from './index';
import { normalizePresets } from '../form';

// What differs from the recommended defaults (UX_SPEC 4.7), and what resets it.

const ad = f.engineDoc('autodock-gpu');
const gn = f.engineDoc('gnina');
const schemas = { 'autodock-gpu': normalizeSchema(f.engineSchema('autodock-gpu')), gnina: normalizeSchema(f.engineSchema('gnina')) };
const defaults = makeDefaults(f.defaultsDoc(), 'ready');
const sources = (draft: ReturnType<typeof f.draftDoc>, plan = f.planDoc()) => ({ draft, plan, engines: [ad, gn], schemas, defaults });
const byId = (list: ReturnType<typeof collectChanges>, id: string) => list.find((c) => c.id === id);

describe('what differs, engine by engine', () => {
  it('lists nothing for a draft that follows the recommended defaults', () => {
    expect(collectChanges(sources(f.draftDoc()))).toEqual([]);
  });

  it('names a value that differs from its preset, with the label and unit of the schema, and removes it to reset', () => {
    const draft = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { params: { nrun: 80 } }), f.draftEngine('gnina')] });
    const list = collectChanges(sources(draft));
    const nrun = byId(list, 'engines:autodock-gpu:nrun');
    expect(nrun).toMatchObject({ step: 'engines', group: 'AutoDock-GPU', label: 'Search repetitions (runs)' });
    expect(nrun?.from.replace(/\s/g, ' ')).toBe('50 runs');
    expect(nrun?.to.replace(/\s/g, ' ')).toBe('80 runs');
    const reset = composeResets([nrun!], draft) as { engines: { id: string; params: Plain }[] };
    expect(reset.engines.find((e) => e.id === 'autodock-gpu')?.params).toEqual({});
  });

  it('does not list a value the person set that equals what the preset sets', () => {
    const draft = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { params: { nrun: 50 } }), f.draftEngine('gnina')] });
    expect(byId(collectChanges(sources(draft)), 'engines:autodock-gpu:nrun')).toBeUndefined();
  });

  it('falls back to the engine default for a value no preset sets', () => {
    const draft = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { params: { lsmet: 'sd' } }), f.draftEngine('gnina')] });
    const change = byId(collectChanges(sources(draft)), 'engines:autodock-gpu:lsmet');
    // A choice is shown by its label in the catalogue, never by the raw value.
    expect(change?.from).toBe('ADADELTA (gradient, default)');
    expect(change?.to).toBe('Steepest descent (refines only, not a docking search)');
  });

  it('measures a Custom entry against the recommended preset, and lists the effort itself', () => {
    const draft = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { preset: 'custom', params: { nrun: 50 } }), f.draftEngine('gnina')] });
    const list = collectChanges(sources(draft));
    expect(byId(list, 'engines:autodock-gpu:nrun')).toBeUndefined();
    expect(byId(list, 'engines:autodock-gpu:effort')).toMatchObject({ from: 'Balanced', to: 'Custom' });
  });

  it('lists a preset other than the recommended one, and its reset applies the recommended one', () => {
    const draft = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { preset: 'fast_triage', params: { nrun: 12 } }), f.draftEngine('gnina')] });
    const effort = byId(collectChanges(sources(draft)), 'engines:autodock-gpu:effort');
    expect(effort).toMatchObject({ from: 'Balanced', to: 'Fast triage' });
    const reset = composeResets([effort!], draft) as { engines: { id: string; preset: string; params: Plain }[] };
    expect(reset.engines.find((e) => e.id === 'autodock-gpu')).toMatchObject({ preset: 'balanced' });
    expect(reset.engines.find((e) => e.id === 'autodock-gpu')?.params.nrun).toBeUndefined();
  });

  it('lists a typed seed, replicates other than 1 and a chosen device, each with its reset', () => {
    const draft = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { seeds: [123], replicates: 3, device: 'gpu-0' }), f.draftEngine('gnina', { seeds: [123], replicates: 3, device: 'gpu-0' })] });
    const list = collectChanges(sources(draft));
    expect(byId(list, 'engines:seed')).toMatchObject({ label: 'Random seed', to: '123' });
    expect(byId(list, 'engines:replicates')).toMatchObject({ from: '1', to: '3' });
    expect(byId(list, 'engines:device')?.reset).not.toBeNull();
    const all = composeResets(list, draft) as { engines: { seeds: number[]; replicates: number; device: string | null }[] };
    expect(all.engines.map((e) => [e.seeds, e.replicates, e.device])).toEqual([[[], 1, null], [[], 1, null]]);
  });

  it('skips an engine the draft does not use', () => {
    const draft = f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { use: false, params: { nrun: 80 } }), f.draftEngine('gnina')] });
    expect(byId(collectChanges(sources(draft)), 'engines:autodock-gpu:nrun')).toBeUndefined();
  });
});

describe('what differs on the screen, and resetting several at once', () => {
  it("lists the padding, the spacing, the starting shape and the trust checks that differ from the server's defaults", () => {
    const draft = f.draftDoc({
      pocket: { ...f.draftDoc().pocket, padding: 12, spacing: 0.5 },
      molecules: { ...f.draftDoc().molecules, shape: 'rebuild_all' },
      trust_checks: { redock: true, controls_first: false, pilot: { n: 50, seed: 7 } },
    });
    const list = collectChanges(sources(draft));
    // The pilot has no default in the server's list, so it is not compared and not reset from the tray (it keeps its checkbox and its Undo).
    expect(list.map((c) => c.id)).toEqual(['pocket:padding', 'pocket:spacing', 'molecules:shape', 'review:redock']);
    expect(byId(list, 'pocket:padding')?.from.replace(/\s/g, ' ')).toBe('4.0 Å');
    expect(byId(list, 'pocket:padding')?.to.replace(/\s/g, ' ')).toBe('12.0 Å');
  });

  it('names each Flexibility option the Plan says differs, with its default and what it is, and resets it by removing it', () => {
    const base = f.planDoc().flexibility;
    const plan = f.planDoc({ flexibility: { ...base, options: { ...base.options, amides: 'flexible', esters: 'frozen' }, changed_from_defaults: ['amides', 'esters'] } });
    const list = collectChanges(sources(f.draftDoc(), plan));
    const amides = byId(list, 'flexibility:amides');
    expect(amides).toMatchObject({ step: 'flexibility', label: 'Amide bonds', from: 'Frozen', to: 'Rotate', field: 'rules' });
    expect(amides?.reset).toEqual({ flexibility: { amides: null } });
    expect(byId(list, 'flexibility:esters')).toMatchObject({ from: 'Free', to: 'Frozen' });
    // Reset all of them is one merge patch, and it removes both keys.
    expect(composeResets([amides!, byId(list, 'flexibility:esters')!], f.draftDoc())).toEqual({ flexibility: { amides: null, esters: null } });
  });

  it('lists the mode but never resets it from here: the rigid choice belongs to its acknowledgement and to the card of the step', () => {
    const base = f.planDoc().flexibility;
    const plan = f.planDoc({ flexibility: { ...base, options: { ...base.options, mode: 'custom' }, changed_from_defaults: ['mode'] } });
    const mode = byId(collectChanges(sources(f.draftDoc(), plan)), 'flexibility:mode');
    expect(mode).toMatchObject({ label: 'Mode', to: 'Keep some bonds fixed', from: '' });
    expect(mode?.reset).toBeNull();
    // With the server's own defaults (a Plan of the same draft with nothing changed) the entry says what it was.
    const named = byId(collectChanges({ ...sources(f.draftDoc(), plan), flexDefaults: { mode: 'flexible' } }), 'flexibility:mode');
    expect(named).toMatchObject({ from: 'Let every free bond move', to: 'Keep some bonds fixed' });
    expect(named?.reset).toBeNull();
  });

  it('names a default the Plan cannot tell only when the server has told it: the ring opening and the patterns', () => {
    const base = f.planDoc().flexibility;
    const rule = { kind: 'smarts' as const, smarts: '[O]-[H]', indices: [0, 1], scope: 'set' as const, ligand: null, label: null };
    const plan = f.planDoc({ flexibility: { ...base, options: { ...base.options, ring_opening: { min_ring_size: 6 }, freeze: [rule, rule] }, changed_from_defaults: ['freeze', 'ring_opening'] } });
    const bare = collectChanges(sources(f.draftDoc(), plan));
    expect(byId(bare, 'flexibility:ring_opening')).toMatchObject({ label: 'Open ordinary rings (Expert)', from: '', to: 'From 6 atoms' });
    expect(byId(bare, 'flexibility:freeze')).toMatchObject({ label: 'Freeze a pattern (Expert)', from: '', to: '2 patterns' });
    const told = collectChanges({ ...sources(f.draftDoc(), plan), flexDefaults: { ring_opening: null, freeze: [] } });
    expect(byId(told, 'flexibility:ring_opening')).toMatchObject({ from: 'Off', to: 'From 6 atoms' });
    expect(byId(told, 'flexibility:freeze')).toMatchObject({ from: '0 patterns', to: '2 patterns' });
    expect(byId(told, 'flexibility:freeze')?.reset).toEqual({ flexibility: { freeze: null } });
  });

  it('resets many settings as one merge patch, each seeing what the ones before it changed', () => {
    const draft = f.draftDoc({
      engines: [f.draftEngine('autodock-gpu', { params: { nrun: 80, lsmet: 'sd' } }), f.draftEngine('gnina', { params: { exhaustiveness: 16 } })],
      pocket: { ...f.draftDoc().pocket, padding: 12 },
    });
    const list = collectChanges(sources(draft));
    expect(list.filter((c) => c.reset)).toHaveLength(4);
    const delta = composeResets(list, draft) as Plain;
    const after = applyMergePatch(draft, delta);
    expect(collectChanges(sources(after as typeof draft))).toEqual([]);
    expect((after as typeof draft).pocket.padding).toBe(defaults.draft('pocket.padding')?.value);
  });

  it('gives nothing to reset when nothing in the list can be reset', () => {
    expect(composeResets([], f.draftDoc())).toBeNull();
  });

  it('compares nothing it has no default for: without the server\'s defaults the Draft\'s own settings are not listed, and none is guessed', () => {
    const draft = f.draftDoc({ pocket: { ...f.draftDoc().pocket, padding: 12, spacing: 0.5 }, molecules: { ...f.draftDoc().molecules, shape: 'rebuild_all' } });
    expect(collectChanges({ draft, plan: f.planDoc(), engines: [ad, gn], schemas })).toEqual([]);
    expect(collectChanges({ draft, plan: f.planDoc(), engines: [ad, gn], schemas, defaults: makeDefaults(null, 'loading') })).toEqual([]);
    expect(collectChanges({ draft, plan: f.planDoc(), engines: [ad, gn], schemas, defaults: makeDefaults(null, 'failed') })).toEqual([]);
  });

  it('lists the receptor\'s choices that differ from the defaults, each with the request that puts the default back', () => {
    const calls: unknown[] = [];
    const receptor = normalizeReceptor({ id: 'r1', name: 'tr.pdb', filename: 'tr.pdb', ph: 8, waters: { count: 3, choice: 'keep' }, hydrogens_state: 'absent', hetero: [{ key: 'GOL', resname: 'GOL', category: 'additive', count: 2, default: 'remove', choice: 'keep' }] } as never);
    const list = collectChanges({ draft: f.draftDoc(), plan: f.planDoc(), engines: [ad, gn], schemas, defaults, receptor, applyChoices: (c) => calls.push(c) });
    expect(list.map((c) => c.id)).toEqual(['target:ph', 'target:waters', 'target:additive:GOL']);
    expect(list.find((c) => c.id === 'target:ph')?.from).toBe('7.4');
    expect(list.find((c) => c.id === 'target:ph')?.to).toBe('8.0');
    for (const c of list) c.action?.();
    expect(calls).toEqual([{ ph: 7.4 }, { waters: 'remove' }, { hetero: { GOL: 'remove' } }]);
  });
});

describe('values as text, and the history labels', () => {
  const nrun = schemas['autodock-gpu'].fields.find((x) => x.key === 'nrun');

  it('writes a number with the decimals its bounds carry and its unit, a switch in words, a choice by its label', () => {
    expect(formatSettingValue(80, { field: nrun, unit: 'runs' }).replace(/\s/g, ' ')).toBe('80 runs');
    expect(formatSettingValue(0.375, { unit: 'Å' }).replace(/\s/g, ' ')).toBe('0.38 Å');
    expect(formatSettingValue(true)).toBe('on');
    expect(formatSettingValue(false)).toBe('off');
    expect(formatSettingValue('sd', { optionLabel: () => 'Solis-Wets' })).toBe('Solis-Wets');
  });

  it('labels an edit for Undo and keeps a Reset out of the edit before it', () => {
    expect(changeLabel('Padding', '4.0 Å', '12.0 Å')).toBe('Padding: 4.0 Å to 12.0 Å');
    const edit = settingMeta({ step: 'pocket', id: 'pocket:padding', label: 'Padding', from: '4', to: '12' });
    const reset = settingMeta({ step: 'pocket', id: 'pocket:padding', label: 'Padding', from: '12', to: '4', reset: true });
    expect(edit.setting).toBe('pocket:padding');
    expect(reset.setting).toBe('pocket:padding#reset');
  });

  it('recommends the preset an engine marks, else Balanced, else none', () => {
    expect(defaultPresetOf(normalizePresets(f.AD_PRESETS))?.id).toBe('balanced');
    expect(defaultPresetOf(normalizePresets([{ id: 'fast_triage', title: 'Fast', values: {}, default: true }, { id: 'balanced', title: 'B', values: {} }]))?.id).toBe('fast_triage');
    expect(defaultPresetOf([])).toBeNull();
  });
});

describe('the defaults of the Flexibility options', () => {
  it('an option the Plan does not list is at its default, whatever its value', () => {
    expect(flexDefaultOf('amides', 'frozen', [])).toBe('frozen');
    expect(flexDefaultOf('ring_opening', null, ['amides'])).toBeNull();
    expect(flexDefaultOf('freeze', [], [])).toEqual([]);
  });

  it('a two-valued option the Plan lists has the other value as its default', () => {
    expect(flexDefaultOf('amides', 'flexible', ['amides'])).toBe('frozen');
    expect(flexDefaultOf('macrocycles', 'rigid', ['macrocycles'])).toBe('open');
    expect(flexDefaultOf('esters', 'frozen', ['esters'])).toBe('flexible');
    expect(flexDefaultOf('macrocycle_allow_aromatic_cut', true, ['macrocycle_allow_aromatic_cut'])).toBe(false);
  });

  it('never guesses: a listed option with more than two values, or with no value yet, has no default until the server says', () => {
    expect(flexDefaultOf('ring_opening', { min_ring_size: 6 }, ['ring_opening'])).toBeUndefined();
    expect(flexDefaultOf('mode', 'custom', ['mode'])).toBeUndefined();
    expect(flexDefaultOf('amides', undefined, ['amides'])).toBeUndefined();
    expect(flexDefaultOf('ring_opening', { min_ring_size: 6 }, ['ring_opening'], { ring_opening: null })).toBeNull();
  });

  it('the server\'s own answer wins over the Plan\'s inference', () => {
    expect(flexDefaultOf('amides', 'flexible', ['amides'], { amides: 'frozen' })).toBe('frozen');
  });

  it('prints every value in the words of the catalogue, never the raw one', () => {
    expect(flexValueText('amides', 'frozen')).toBe('Frozen');
    expect(flexValueText('amides', 'flexible')).toBe('Rotate');
    expect(flexValueText('macrocycles', 'rigid')).toBe('Keep fixed');
    expect(flexValueText('macrocycle_allow_aromatic_cut', false)).toBe('Off');
    expect(flexValueText('macrocycle_allow_aromatic_cut', true)).toBe('On');
    expect(flexValueText('ring_opening', null)).toBe('Off');
    expect(flexValueText('ring_opening', { min_ring_size: 5 })).toBe('From 5 atoms');
    expect(flexValueText('ring_opening', { min_ring_size: 6 })).toBe('From 6 atoms');
    expect(flexValueText('freeze', [1])).toBe('1 pattern');
    expect(flexValueText('freeze', [])).toBe('0 patterns');
    expect(flexValueText('mode', 'rigid')).toBe('Rigid body (your choice)');
    expect(flexValueText('amides', null)).toBe('');
  });

  it('names every option by its title', () => {
    expect(flexLabelText('amides')).toBe('Amide bonds');
    expect(flexLabelText('mode')).toBe('Mode');
    expect(flexLabelText('freeze')).toBe('Freeze a pattern (Expert)');
    expect(flexLabelText('something_new')).toBe('something_new');
  });
});

describe('a default as a person reads it', () => {
  const sd = (value: unknown, over: Record<string, unknown> = {}) => ({ id: 'x', value, unit: null, minimum: null, exclusive_minimum: false, maximum: null, step: null, recommended: null, options: null, reason: null, basis: null, ...over }) as never;
  const text = (s: string) => s.replace(/\s/g, ' ');

  it('prints a number with its unit and the decimals its own bounds carry', () => {
    expect(text(defaultText(sd(0.375, { unit: 'Å', minimum: 0.05, maximum: 2, step: 0.025 })))).toBe('0.375 Å');
    expect(text(defaultText(sd(4, { unit: 'Å', minimum: 0, maximum: 20, step: 0.5 })))).toBe('4.0 Å');
    expect(text(defaultText(sd(23, { unit: 'threads', minimum: 1, step: 1 })))).toBe('23 threads');
    expect(text(defaultText(sd(7.4, { minimum: 0, maximum: 14, step: 0.1 })))).toBe('7.4');
  });

  it('prints a switch in words, a choice by its label, and no value as none set', () => {
    expect(defaultText(sd(true))).toBe('on');
    expect(defaultText(sd(false))).toBe('off');
    expect(defaultText(sd('keep_file_3d'), (v) => (v === 'keep_file_3d' ? 'Keep' : v))).toBe('Keep');
    expect(defaultText(sd('remove'))).toBe('remove');
    expect(defaultText(sd(null))).toBe('none set');
    expect(defaultText(sd(''))).toBe('none set');
    expect(defaultText(sd([]))).toBe('none set');
    expect(defaultText(sd(['a', 'b']))).toBe('a, b');
  });

  it('keeps a whole number whole, and takes the decimals of the step or the band for the rest', () => {
    expect(defaultDecimals({ value: 8000, minimum: 1024, maximum: 65535, step: 1, recommended: null })).toBe(0);
    expect(defaultDecimals({ value: 0.375, minimum: 0.05, maximum: 2, step: 0.025, recommended: { min: 0.25, max: 0.5 } })).toBe(3);
    expect(defaultDecimals({ value: 7.4, minimum: 0, maximum: 14, step: 0.1, recommended: null })).toBe(1);
  });
});

describe('whether a value is the default', () => {
  it('treats an unset value, an empty text and an empty list as the same thing: the default applies', () => {
    expect(isDefaultValue(null, null)).toBe(true);
    expect(isDefaultValue(undefined, null)).toBe(true);
    expect(isDefaultValue('', null)).toBe(true);
    expect(isDefaultValue([], null)).toBe(true);
    expect(isDefaultValue(null, [])).toBe(true);
    expect(isDefaultValue('', [])).toBe(true);
  });

  it('is not the default when one side is set and the other is not', () => {
    expect(isDefaultValue('http://proxy', null)).toBe(false);
    expect(isDefaultValue(null, 'x')).toBe(false);
    expect(isDefaultValue(['gpu0'], [])).toBe(false);
  });

  it('compares set values exactly, whatever their type', () => {
    expect(isDefaultValue(8000, 8000)).toBe(true);
    expect(isDefaultValue(8001, 8000)).toBe(false);
    expect(isDefaultValue(false, false)).toBe(true);
    expect(isDefaultValue(true, false)).toBe(false);
    expect(isDefaultValue('info', 'info')).toBe(true);
    expect(isDefaultValue(['a', 'b'], ['a', 'b'])).toBe(true);
  });
});
