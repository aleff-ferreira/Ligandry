import { describe, expect, it } from 'vitest';
import { COALESCE_MS, EMPTY_HISTORY, HISTORY_LIMIT, inversePatch, isNoop, record, takeRedo, takeUndo, type HistoryEntry, type HistoryState } from './history';
import { applyMergePatch, type Plain } from './patch';

// Undo and Redo of settings (UX_SPEC 4.4): the inverse of a merge patch is a merge patch, and what the person does in a second or so to one
// setting is one step.

const entry = (over: Partial<Omit<HistoryEntry, 'id'>> = {}): Omit<HistoryEntry, 'id'> => ({ label: 'x', setting: null, step: 'engines', forward: {}, inverse: {}, at: 1000, ...over });

describe('inversePatch', () => {
  const doc = { name: 'A', pocket: { padding: 4, spacing: 0.375, box: { size: [30, 26, 26] } }, engines: [{ id: 'a', params: { nrun: 50 } }] };

  it('puts a replaced scalar back', () => {
    expect(inversePatch(doc, { name: 'B' })).toEqual({ name: 'A' });
  });

  it('deletes a key that did not exist, with null (a merge patch deletes on null)', () => {
    expect(inversePatch(doc, { note: 'hello' })).toEqual({ note: null });
  });

  it('recurses into objects and keeps only what the change touched', () => {
    expect(inversePatch(doc, { pocket: { padding: 12 } })).toEqual({ pocket: { padding: 4 } });
  });

  it('puts an array that was replaced back whole (a merge patch cannot address one element)', () => {
    expect(inversePatch(doc, { engines: [{ id: 'a', params: { nrun: 80 } }] })).toEqual({ engines: [{ id: 'a', params: { nrun: 50 } }] });
  });

  it('restores a key the change deleted', () => {
    expect(inversePatch(doc, { name: null })).toEqual({ name: 'A' });
  });

  it('is exact: applying the change and then its inverse returns the document', () => {
    for (const delta of [{ name: 'B' }, { note: 'n' }, { pocket: { padding: 12, spacing: 0.5 } }, { engines: [] }, { name: null }, { pocket: { box: { size: [1, 1, 1] } } }] as Plain[]) {
      const inverse = inversePatch(doc, delta);
      expect(applyMergePatch(applyMergePatch(doc, delta), inverse)).toEqual(doc);
    }
  });

  it('says a change is a no-op when it would change nothing', () => {
    expect(isNoop(doc, { name: 'A' })).toBe(true);
    expect(isNoop(doc, { pocket: { padding: 4 } })).toBe(true);
    expect(isNoop(doc, { name: 'B' })).toBe(false);
  });
});

describe('the stacks', () => {
  it('records an edit and clears what could have been redone', () => {
    let h: HistoryState = record(EMPTY_HISTORY, entry({ label: 'one', setting: 'a' }), 1);
    h = takeUndo(h)?.next ?? h;
    expect(h.future).toHaveLength(1);
    h = record(h, entry({ label: 'two', setting: 'b', at: 9_000 }), 2);
    expect(h.past.map((e) => e.label)).toEqual(['two']);
    expect(h.future).toEqual([]);
  });

  it('merges edits to the same setting within the window into one step: the earliest inverse, the latest forward', () => {
    let h = record(EMPTY_HISTORY, entry({ setting: 'engines:ad:nrun', forward: { engines: ['v80'] }, inverse: { engines: ['v50'] }, at: 1000, label: '50 to 80' }), 1);
    h = record(h, entry({ setting: 'engines:ad:nrun', forward: { engines: ['v90'] }, inverse: { engines: ['v80'] }, at: 1000 + COALESCE_MS - 1, label: '80 to 90' }), 2);
    expect(h.past).toHaveLength(1);
    expect(h.past[0]).toMatchObject({ forward: { engines: ['v90'] }, inverse: { engines: ['v50'] }, label: '80 to 90' });
  });

  it('keeps the keys only the later edit touched, with its inverse', () => {
    let h = record(EMPTY_HISTORY, entry({ setting: 's', forward: { a: 2 }, inverse: { a: 1 }, at: 0 }), 1);
    h = record(h, entry({ setting: 's', forward: { b: 2 }, inverse: { b: 1 }, at: 100 }), 2);
    expect(h.past[0]?.inverse).toEqual({ a: 1, b: 1 });
    expect(h.past[0]?.forward).toEqual({ a: 2, b: 2 });
  });

  it('does not merge after the window, for another setting, or for a Reset of the same one', () => {
    let h = record(EMPTY_HISTORY, entry({ setting: 's', at: 0 }), 1);
    h = record(h, entry({ setting: 's', at: COALESCE_MS + 1 }), 2);
    h = record(h, entry({ setting: 'other', at: COALESCE_MS + 2 }), 3);
    h = record(h, entry({ setting: 's#reset', at: COALESCE_MS + 3 }), 4);
    expect(h.past).toHaveLength(4);
  });

  it('never merges an edit that names no setting', () => {
    let h = record(EMPTY_HISTORY, entry({ setting: null, at: 0 }), 1);
    h = record(h, entry({ setting: null, at: 10 }), 2);
    expect(h.past).toHaveLength(2);
  });

  it('moves a step between the stacks, one at a time, and says when there is nothing to move', () => {
    let h = record(EMPTY_HISTORY, entry({ label: 'one', at: 0 }), 1);
    h = record(h, entry({ label: 'two', at: 5000 }), 2);
    const undo = takeUndo(h);
    expect(undo?.entry.label).toBe('two');
    const redo = takeRedo(undo?.next ?? h);
    expect(redo?.entry.label).toBe('two');
    expect(redo?.next.past.map((e) => e.label)).toEqual(['one', 'two']);
    expect(takeUndo(EMPTY_HISTORY)).toBeNull();
    expect(takeRedo(EMPTY_HISTORY)).toBeNull();
  });

  it(`forgets the oldest steps beyond ${HISTORY_LIMIT}`, () => {
    let h: HistoryState = EMPTY_HISTORY;
    for (let i = 0; i < HISTORY_LIMIT + 5; i += 1) h = record(h, entry({ label: String(i), at: i * 10_000 }), i + 1);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]?.label).toBe('5');
  });
});
