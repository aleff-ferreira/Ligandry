// The readers and rules of NEW.MOLECULES (UX_SPEC 4.3): who owns the selection (F158), when a filter can be judged (F155), the salt choice (F043).
import { describe, expect, it } from 'vitest';
import type { LigandRow } from '../../../shared/api';
import {
  descriptorsPending,
  filterBlock,
  normalizeLibrarySummary,
  randomSelection,
  readSelection,
  rolePatch,
  saltOf,
  selectedOf,
  selectionTheSetMustHold,
  setHolds,
  setSelectionRequest,
} from './model';

const summaryOf = (overrides: Record<string, unknown> = {}) =>
  normalizeLibrarySummary({
    id: 'a1b2c3d4e5f6',
    name: 'set',
    total: 8,
    funnel: { read: 8, valid: 8, unique: 8, selected: 8, problems: 0, duplicates: 0, salts: 0 },
    descriptors_ready: true,
    validator: 'rdkit',
    selection: { kind: 'all', count: 8, total: 8, names: null, filter: null, q: null, n: null, seed: null, recorded: true },
    ...overrides,
  })!;

describe('what a selection says', () => {
  it('reads a SelectionDoc, and the shapes a follow-up draft writes without a kind', () => {
    expect(readSelection(null)).toBeNull();
    expect(readSelection({ kind: 'random', n: 3, seed: 5, count: 3, total: 8 })).toMatchObject({ kind: 'random', n: 3, seed: 5, count: 3, total: 8 });
    expect(readSelection({ names: ['a', 'b'] })?.kind).toBe('names');
    expect(readSelection({ filter: 'mw<=500' })).toMatchObject({ kind: 'query', filter: 'mw<=500' });
    expect(readSelection({})?.kind).toBe('all');
  });

  it('asks the set to hold everything for a draft that uses all of it or a sample of it, and a filter only for a draft with a filter (the Plan cannot evaluate one)', () => {
    expect(selectionTheSetMustHold(null)).toEqual({ kind: 'all' });
    expect(selectionTheSetMustHold(readSelection({ kind: 'random', n: 3, seed: 5 }))).toEqual({ kind: 'all' });
    expect(selectionTheSetMustHold(readSelection({ kind: 'names', names: ['a'] }))).toEqual({ kind: 'all' });
    expect(selectionTheSetMustHold(readSelection({ kind: 'query', filter: 'mw<=500' }))).toEqual({ kind: 'query', filter: 'mw<=500', q: null });
  });

  it('compares what the set holds with what the draft needs', () => {
    const held = (doc: Record<string, unknown>) => readSelection(doc);
    expect(setHolds(held({ kind: 'all' }), { kind: 'all' })).toBe(true);
    expect(setHolds(held({ kind: 'random', n: 3, seed: 1 }), { kind: 'all' })).toBe(false);
    expect(setHolds(held({ kind: 'query', filter: 'mw<=100' }), { kind: 'all' })).toBe(false);
    expect(setHolds(held({ kind: 'query', filter: 'mw<=100' }), { kind: 'query', filter: 'mw<=100', q: null })).toBe(true);
    expect(setHolds(held({ kind: 'query', filter: 'mw<=100' }), { kind: 'query', filter: 'mw<=500', q: null })).toBe(false);
    expect(setHolds(held({ kind: 'all' }), { kind: 'query', filter: 'mw<=100', q: null })).toBe(false);
    expect(setHolds(null, { kind: 'query', filter: 'mw<=100', q: null })).toBe(true);
  });

  it('writes the request that makes the set hold what is needed', () => {
    expect(setSelectionRequest({ kind: 'all' })).toEqual({ kind: 'all' });
    expect(setSelectionRequest({ kind: 'query', filter: 'mw<=500', q: null })).toEqual({ kind: 'query', filter: 'mw<=500' });
    expect(setSelectionRequest({ kind: 'query', filter: 'mw<=500', q: 'aspirin' })).toEqual({ kind: 'query', filter: 'mw<=500', q: 'aspirin' });
  });

  it('records a random sample with its size and seed, never more molecules than the set offers', () => {
    expect(randomSelection(3, 5, { count: 8, total: 8 })).toEqual({ kind: 'random', count: 3, total: 8, names: null, filter: null, q: null, n: 3, seed: 5, recorded: true });
    expect(randomSelection(50, 5, { count: 8, total: 8 }).count).toBe(8);
  });

  it('counts what the draft leaves of what the set offers now: a sample is at most its size, a list at most its length, all and a filter what the set holds', () => {
    expect(selectedOf(null, 8)).toBe(8);
    expect(selectedOf(readSelection({ kind: 'random', n: 3, seed: 1 }), 8)).toBe(3);
    expect(selectedOf(readSelection({ kind: 'random', n: 50, seed: 1 }), 8)).toBe(8);
    expect(selectedOf(readSelection({ names: ['a', 'b'] }), 8)).toBe(2);
    expect(selectedOf(readSelection({ kind: 'query', filter: 'mw<=500', count: 99 }), 5)).toBe(5);
  });
});

describe('when a filter can be judged (F155)', () => {
  it('waits for the properties: every molecule fails a filter on a weight that is not calculated', () => {
    expect(filterBlock(summaryOf({ descriptors_ready: false, validator: 'pending' }), null, true)).toBe('pending');
    expect(filterBlock(summaryOf({ descriptors_ready: false, validator: 'rdkit' }), null, true)).toBe('pending');
    expect(filterBlock(summaryOf({ descriptors_ready: false, validator: 'syntax' }), null, true)).toBe('unavailable');
  });

  it('counts a summary that does not say as ready, and a set that disagrees with the draft or already holds a filter as not ready for another', () => {
    const bare = normalizeLibrarySummary({ id: 'a1b2c3d4e5f6', total: 8 })!;
    expect(bare.descriptorsReady).toBe(true);
    expect(filterBlock(bare, null, true)).toBeNull();
    expect(filterBlock(summaryOf(), null, false)).toBe('syncing');
    expect(filterBlock(summaryOf(), readSelection({ kind: 'query', filter: 'mw<=500' }), true)).toBe('on');
    expect(filterBlock(summaryOf(), readSelection({ kind: 'random', n: 3, seed: 1 }), true)).toBeNull();
  });

  it('asks again only while the properties are on their way', () => {
    expect(descriptorsPending(summaryOf({ descriptors_ready: false, validator: 'pending' }))).toBe(true);
    expect(descriptorsPending(summaryOf({ descriptors_ready: false, validator: 'syntax' }))).toBe(false);
    expect(descriptorsPending(summaryOf())).toBe(false);
  });

  it('reads what the set holds from the summary', () => {
    expect(summaryOf().selection).toMatchObject({ kind: 'all', count: 8, total: 8 });
    expect(summaryOf({ selection: undefined }).selection).toBeNull();
  });
});

describe('the rows of the table', () => {
  const row = (extra: Record<string, unknown>) => ({ name: 'x', prechecks: [], ...extra }) as unknown as LigandRow;

  it('asks for a choice of a row that has the SALT pre-check and reads the choice made', () => {
    const salt = { code: 'SALT', engine: null, text: 'pieces', values: { fragments: 2 } };
    expect(saltOf(row({}))).toBeNull();
    expect(saltOf(row({ prechecks: [{ code: 'ELEMENT', engine: null, text: 'Na', values: {} }] }))).toBeNull();
    expect(saltOf(row({ prechecks: [salt] }))).toEqual({ choice: null });
    expect(saltOf(row({ prechecks: [salt], salt_choice: 'largest' }))).toEqual({ choice: 'largest' });
    expect(saltOf(row({ prechecks: [salt], salt_choice: 'reject' }))).toEqual({ choice: 'reject' });
  });

  it('takes a control mark off with clear_role, because the server reads role: null as "not given"', () => {
    expect(rolePatch(null)).toEqual({ clear_role: true });
    expect(rolePatch('control_binder')).toEqual({ role: 'control_binder' });
  });
});
