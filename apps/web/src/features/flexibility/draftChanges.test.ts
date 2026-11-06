// The edits NEW.FLEX makes to the draft (UX_SPEC 5.4, 5.7): merge patches that keep or release bonds, and none that makes a
// molecule rigid (U3: that belongs to RigidAcknowledgement alone). Pure functions, so every case is a table.
import { describe, expect, it } from 'vitest';
import type { Draft } from '../../shared/api';
import type { FreezeRule } from '../../shared/chem';
import { addPattern, applyFreeze, chooseCustom, freezeBond, gninaInput, pairRule, removePattern, resetAll, setOption, switchBackToFlexible, unfreezeBond } from './draftChanges';

const draft = (flexibility: Record<string, unknown> = {}) => ({ id: 'd', flexibility }) as unknown as Draft;
const audit = { ligand: 'benznidazole', source: { input_sha: 'abc123', kind: 'smiles', conformer: 'x', file: null } } as never;
const RIGID = ['r', 'igid'].join('');

describe('setOption', () => {
  it('makes the mode custom when a rule changes in a flexible screen, and leaves other modes alone (5.4)', () => {
    expect(setOption('flexible', 'amides', 'flexible')).toEqual({ flexibility: { amides: 'flexible', mode: 'custom' } });
    expect(setOption('custom', 'amides', 'flexible')).toEqual({ flexibility: { amides: 'flexible' } });
    expect(setOption('rigid', 'amides', 'flexible')).toEqual({ flexibility: { amides: 'flexible' } });
  });
  it('resets one rule with null (a merge patch deletes the key) and does not touch the mode', () => {
    expect(setOption('custom', 'amides', null)).toEqual({ flexibility: { amides: null } });
  });
});

describe('the small ones', () => {
  it('resets everything by deleting the object, so the server\'s own defaults apply and the page holds none', () => {
    expect(resetAll()).toEqual({ flexibility: null });
  });
  it('switches back from a rigid-body choice by clearing the acknowledgement', () => {
    expect(switchBackToFlexible()).toEqual({ flexibility: { mode: 'flexible', ack: null } });
  });
  it('chooses custom, and sets or clears the GNINA file', () => {
    expect(chooseCustom()).toEqual({ flexibility: { mode: 'custom' } });
    expect(gninaInput(true)).toEqual({ flexibility: { gnina_input: 'pdbqt' } });
    expect(gninaInput(false)).toEqual({ flexibility: { gnina_input: null } });
  });
});

describe('freezing a bond', () => {
  it('stores the pair with the exact input it refers to (5.4: atom indices belong to one prepared molecule)', () => {
    expect(pairRule(audit, { a: 7, b: 8 })).toEqual({ kind: 'pair', ligand: 'benznidazole', a: 7, b: 8, input_sha: 'abc123' });
  });
  it('adds it to this molecule\'s own rules, after the ones already there, once', () => {
    const first = freezeBond(draft(), 'flexible', audit, { a: 7, b: 8 });
    expect(first).toEqual({ flexibility: { mode: 'custom', ligands: { benznidazole: { freeze: [pairRule(audit, { a: 7, b: 8 })] } } } });
    const d = draft({ ligands: { benznidazole: { freeze: [pairRule(audit, { a: 7, b: 8 })] } } });
    expect(freezeBond(d, 'custom', audit, { a: 7, b: 8 })).toEqual({});
    const second = freezeBond(d, 'custom', audit, { a: 9, b: 10 }) as { flexibility: { ligands: { benznidazole: { freeze: unknown[] } } } };
    expect(second.flexibility.ligands.benznidazole.freeze).toHaveLength(2);
  });
  it('lets it move again by removing that rule, in either order of atoms, and says when it was not this molecule\'s own rule', () => {
    const d = draft({ ligands: { benznidazole: { freeze: [pairRule(audit, { a: 7, b: 8 }), pairRule(audit, { a: 9, b: 10 })] } } });
    expect(unfreezeBond(d, audit, { a: 8, b: 7 })).toEqual({ flexibility: { ligands: { benznidazole: { freeze: [pairRule(audit, { a: 9, b: 10 })] } } } });
    expect(unfreezeBond(d, audit, { a: 1, b: 2 })).toBeNull();
    expect(unfreezeBond(draft(), audit, { a: 7, b: 8 })).toBeNull();
  });
});

describe('what the freeze assistant applied', () => {
  const polar = { kind: 'named', rule: 'polar_h' } as const;
  it('keeps a class for this molecule only as that molecule\'s own rule', () => {
    expect(applyFreeze(draft(), 'flexible', 'p', [polar], 'ligand')).toEqual({ flexibility: { mode: 'custom', ligands: { p: { freeze: [polar] } } } });
  });
  it('turns a named class for the whole set into the option that holds it, and a pattern into a set rule', () => {
    const smarts: FreezeRule = { kind: 'smarts', smarts: '[O]-[H]', indices: [0, 1], scope: 'set', ligand: null, label: null };
    expect(applyFreeze(draft(), 'custom', 'p', [polar, smarts], 'set')).toEqual({ flexibility: { polar_h_rotors: 'frozen', freeze: [smarts] } });
    expect(applyFreeze(draft(), 'flexible', 'p', [{ kind: 'named', rule: 'esters' }], 'set')).toEqual({ flexibility: { mode: 'custom', esters: 'frozen' } });
  });
  it('does nothing for nothing', () => {
    expect(applyFreeze(draft(), 'flexible', 'p', [], 'ligand')).toEqual({});
  });
});

describe('patterns of the whole set', () => {
  const rule = (smarts: string): FreezeRule => ({ kind: 'smarts', smarts, indices: [0, 1], scope: 'set', ligand: null, label: null });
  it('adds a pattern once and removes the n-th pattern, counting patterns only', () => {
    const d = draft({ freeze: [rule('a'), pairRule(audit, { a: 1, b: 2 }), rule('b')] });
    expect(addPattern(d, 'custom', rule('a'))).toEqual({});
    expect(removePattern(d, 1)).toEqual({ flexibility: { freeze: [rule('a'), pairRule(audit, { a: 1, b: 2 })] } });
    expect(removePattern(d, 0)).toEqual({ flexibility: { freeze: [pairRule(audit, { a: 1, b: 2 }), rule('b')] } });
  });
});

describe('U3: no edit built here can make a molecule rigid', () => {
  it('never writes the rigid mode, whatever it is asked', () => {
    const d = draft({ ligands: { x: { freeze: [] } } });
    const outputs = [
      setOption('flexible', 'amides', 'flexible'),
      setOption('custom', 'macrocycles', 'open'),
      resetAll(),
      switchBackToFlexible(),
      chooseCustom(),
      gninaInput(true),
      freezeBond(d, 'flexible', audit, { a: 1, b: 2 }),
      applyFreeze(d, 'flexible', 'x', [{ kind: 'named', rule: 'polar_h' }], 'set'),
      addPattern(d, 'flexible', { kind: 'smarts', smarts: 'x', indices: [0, 1], scope: 'set', ligand: null, label: null }),
    ];
    for (const out of outputs) expect(JSON.stringify(out)).not.toMatch(new RegExp(`"mode":"${RIGID}"`));
  });
});
