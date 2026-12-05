// F163: the address of a wizard step names a draft (`?draft=`). A draft that started a screen is kept read-only beside it and is not in the list of unfinished drafts; one
// that was deleted is not anywhere. The step used to open as if the setup had never been made, and the first edit made a different draft while the address still named
// the old one (Back from a screen's page lands here). The store now looks the named draft up by itself, says what it found, and keeps the address in step.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft, Plan } from '../api';
import { planFixtures as f } from './index';
import { WizardStore, type DraftTransport } from './store';

function transportOf(unfinished: Draft[], byId: Record<string, Draft | null | 'error'>) {
  const calls = { listed: 0, named: [] as string[], created: [] as unknown[] };
  const transport: DraftTransport = {
    async listDrafts() {
      calls.listed += 1;
      return unfinished;
    },
    async getDraft(id) {
      calls.named.push(id);
      const found = byId[id];
      if (found === 'error') throw new TypeError('Failed to fetch');
      return found ?? null;
    },
    async createDraft(body) {
      calls.created.push(body);
      return f.draftDoc({ id: 'newdraft00001', etag: '"v1"', draft_hash: 'hash-1' });
    },
    async patchDraft() {
      throw new Error('not used');
    },
    async computePlan(id, hash) {
      return { ...f.planDoc(), draft_id: id, draft_hash: hash } as Plan;
    },
    async getPlan() {
      return f.planDoc();
    },
  };
  return { transport, calls };
}

const at = (search: string) => window.history.replaceState(null, '', `/screens/new/review${search}`);
const started = f.draftDoc({ id: 'started00001', name: 'F8 Lu SAR panel', status: 'started', run_id: 'e52c8e5ebe95' });

describe('WizardStore: the address names a draft that cannot be edited here (F163)', () => {
  let store: WizardStore;
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    store?.reset();
    at('');
  });

  const open = async (transport: DraftTransport) => {
    store = new WizardStore(transport);
    store.bind({ timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await store.resolveActive({ force: true });
  };

  it('says the draft started a screen, with the screen and the draft\'s name, instead of showing an empty setup', async () => {
    at('?draft=started00001');
    const { transport, calls } = transportOf([], { started00001: started });
    await open(transport);
    expect(calls.named).toEqual(['started00001']);
    expect(store.getState()).toMatchObject({ resolved: true, draftId: null, server: null, elsewhere: { id: 'started00001', kind: 'started', runId: 'e52c8e5ebe95', name: 'F8 Lu SAR panel' } });
  });

  it('says the draft is not there when the server has none', async () => {
    at('?draft=gone00000001');
    const { transport } = transportOf([f.draftDoc()], { gone00000001: null });
    await open(transport);
    expect(store.getState()).toMatchObject({ resolved: true, draftId: null, elsewhere: { id: 'gone00000001', kind: 'missing' } });
  });

  it('adopts an unfinished draft the list did not hold (it holds the newest ones only)', async () => {
    const older = f.draftDoc({ id: 'older0000001', name: 'An old idea' });
    at('?draft=older0000001');
    const { transport } = transportOf([f.draftDoc({ id: 'newer0000001' })], { older0000001: older });
    await open(transport);
    expect(store.getState()).toMatchObject({ draftId: 'older0000001', elsewhere: null });
    expect(store.getState().server?.name).toBe('An old idea');
  });

  it('claims nothing when the named draft cannot be asked for (the server is down): the page shows what it has', async () => {
    at('?draft=started00001');
    const { transport } = transportOf([], { started00001: 'error' });
    await open(transport);
    expect(store.getState()).toMatchObject({ resolved: true, draftId: null, elsewhere: null });
  });

  it('asks nothing extra when the address names a draft of the list, or none', async () => {
    const mine = f.draftDoc({ id: 'mine00000001' });
    at('?draft=mine00000001');
    const named = transportOf([mine], {});
    await open(named.transport);
    expect(named.calls.named).toEqual([]);
    expect(store.getState().draftId).toBe('mine00000001');
    at('');
    const none = transportOf([], {});
    await open(none.transport);
    expect(none.calls.named).toEqual([]);
    expect(store.getState()).toMatchObject({ draftId: null, elsewhere: null });
  });

  it('the first edit makes the draft the work goes into, the banner goes, and the address names the new draft, not the old one', async () => {
    at('?draft=started00001');
    const { transport, calls } = transportOf([], { started00001: started });
    await open(transport);
    expect(store.getState().elsewhere?.kind).toBe('started');
    store.patch({ name: 'A new setup' });
    await vi.waitFor(() => expect(store.getState().draftId).toBe('newdraft00001'));
    expect(calls.created).toHaveLength(1);
    expect(store.getState().elsewhere).toBeNull();
    expect(new URLSearchParams(window.location.search).get('draft')).toBe('newdraft00001');
  });

  it('leaves an address without a `draft` as it is when the first edit makes a draft', async () => {
    at('');
    const { transport } = transportOf([], {});
    await open(transport);
    store.patch({ name: 'x' });
    await vi.waitFor(() => expect(store.getState().draftId).toBe('newdraft00001'));
    expect(window.location.search).toBe('');
  });
});
