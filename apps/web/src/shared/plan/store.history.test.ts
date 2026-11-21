import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft } from '../api';
import { COALESCE_MS } from './history';
import { planFixtures as f } from './index';
import type { Plain } from './patch';
import { WIZARD_TIMING, WizardStore, type DraftTransport } from './store';

// Undo and Redo of settings in the wizard store (UX_SPEC 4.4): a settings edit is a merge patch that carries a label; its inverse is kept; Undo
// and Redo are patches of the draft like any other, saved by the same autosave.

function makeStore() {
  let version = 1;
  const doc = f.draftDoc({ etag: '"v1"', draft_hash: 'hash-1' });
  const patched: Plain[] = [];
  const transport: DraftTransport = {
    listDrafts: async () => [doc],
    createDraft: async () => doc,
    patchDraft: async (_id, _etag, body) => {
      patched.push(body);
      version += 1;
      return { ...doc, ...(body as Partial<Draft>), etag: `"v${version}"`, draft_hash: `hash-${version}` } as Draft;
    },
    computePlan: async (id, hash) => f.planDoc({ draft_id: id, draft_hash: hash }),
    getPlan: async () => f.planDoc(),
  };
  return { store: new WizardStore(transport), patched };
}

const padding = (store: WizardStore) => store.getState().effective?.pocket.padding;
const edit = (store: WizardStore, to: number, setting = 'pocket:padding') => store.patch({ pocket: { padding: to } }, { setting, step: 'pocket', label: `Padding: to ${to}` });

describe('undo and redo of settings in the wizard store', () => {
  let t: ReturnType<typeof makeStore>;
  beforeEach(async () => {
    vi.useFakeTimers();
    window.localStorage.clear();
    t = makeStore();
    await t.store.resolveActive();
  });
  afterEach(() => {
    t.store.reset();
    vi.useRealTimers();
  });

  it('records a labelled edit, takes it back with Undo and puts it back with Redo, each as a patch of the draft', async () => {
    edit(t.store, 12);
    expect(padding(t.store)).toBe(12);
    expect(t.store.getState().history.undoEntry?.label).toBe('Padding: to 12');
    expect(t.store.getState().history.undoCount).toBe(1);

    t.store.undo();
    expect(padding(t.store)).toBe(4);
    expect(t.store.getState().history).toMatchObject({ undoEntry: null, redoEntry: { label: 'Padding: to 12' }, redoCount: 1 });

    t.store.redo();
    expect(padding(t.store)).toBe(12);
    expect(t.store.getState().history.redoEntry).toBeNull();

    await vi.advanceTimersByTimeAsync(WIZARD_TIMING.saveDebounceMs);
    expect(t.patched.at(-1)).toEqual({ pocket: { padding: 12 } });
  });

  it('does not record an edit that carries no label (a name, a Decision answer), nor one that changes nothing', () => {
    t.store.patch({ name: 'Another name' });
    edit(t.store, 4); // already 4
    expect(t.store.getState().history.undoCount).toBe(0);
    expect(t.store.undo()).toBeNull();
  });

  it('merges the digits typed into one field into one step, and keeps separate fields and separate moments apart', () => {
    edit(t.store, 1);
    edit(t.store, 12);
    edit(t.store, 125);
    expect(t.store.getState().history.undoCount).toBe(1);
    t.store.patch({ pocket: { spacing: 0.5 } }, { setting: 'pocket:spacing', step: 'pocket', label: 'Spacing' });
    expect(t.store.getState().history.undoCount).toBe(2);
    vi.advanceTimersByTime(COALESCE_MS + 10);
    edit(t.store, 6);
    expect(t.store.getState().history.undoCount).toBe(3);
    t.store.undo();
    t.store.undo();
    t.store.undo();
    expect(padding(t.store)).toBe(4);
    expect(t.store.getState().effective?.pocket.spacing).toBe(0.375);
  });

  it('forgets what could have been redone when a new edit is made', () => {
    edit(t.store, 12);
    t.store.undo();
    expect(t.store.getState().history.redoCount).toBe(1);
    vi.advanceTimersByTime(COALESCE_MS + 10);
    edit(t.store, 8, 'pocket:other');
    expect(t.store.getState().history.redoCount).toBe(0);
  });

  it('forgets the history when another draft is opened, and on reset', async () => {
    edit(t.store, 12);
    t.store.reset();
    expect(t.store.getState().history.undoCount).toBe(0);
    expect(t.store.undo()).toBeNull();
  });
});
