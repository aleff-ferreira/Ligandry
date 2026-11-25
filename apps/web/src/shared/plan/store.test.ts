import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, networkError, toAppError, type Draft, type Plan } from '../api';
import { planFixtures as f } from './index';
import type { Plain } from './patch';
import { WizardStore, WIZARD_TIMING, type DraftTransport } from './store';

// The draft autosave and the Plan loop of UX_SPEC 2.8, against a transport the test controls.

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A tiny server: it keeps one draft per id, answers 412 to a stale `If-Match`, and numbers the versions. */
function makeServer(initial: Draft[] = []) {
  const docs = new Map<string, Draft>(initial.map((d) => [d.id, d]));
  const log = { created: [] as Plain[], patched: [] as { id: string; etag: string; body: Plain }[], plans: [] as { id: string; hash: string; signal: AbortSignal }[], listed: 0 };
  let version = 1;
  const hold: { plan: Deferred<Plan> | null; patch: Deferred<void> | null; failNext: unknown } = { plan: null, patch: null, failNext: null };
  const bump = (doc: Draft, body: Plain): Draft => {
    version += 1;
    const next = { ...doc, ...(body as Partial<Draft>), etag: `"v${version}"`, draft_hash: `hash-${version}`, updated_at: `2026-10-13T12:0${Math.min(version, 9)}:00.000Z` };
    docs.set(next.id, next);
    return next;
  };
  const transport: DraftTransport = {
    async listDrafts() {
      log.listed += 1;
      return [...docs.values()];
    },
    async createDraft(body) {
      log.created.push(body);
      const doc = f.draftDoc({ id: `draft${docs.size + 1}`, etag: '"v1"', draft_hash: 'hash-1' });
      docs.set(doc.id, doc);
      return bump(doc, body);
    },
    async patchDraft(id, etag, body) {
      log.patched.push({ id, etag, body });
      if (hold.failNext) {
        const failure = hold.failNext;
        hold.failNext = null;
        throw failure;
      }
      if (hold.patch) await hold.patch.promise;
      const current = docs.get(id);
      if (!current) throw toAppError(404, { code: 'E_NOT_FOUND', title: 'This draft is not here.', fixes: [] });
      if (current.etag !== etag) throw toAppError(412, { code: 'E_ETAG', title: 'This draft changed in another tab.', fixes: [], current });
      return bump(current, body);
    },
    async computePlan(id, hash, signal) {
      log.plans.push({ id, hash, signal });
      if (hold.plan) return hold.plan.promise;
      return f.planDoc({ draft_id: id, draft_hash: hash, plan_id: `plan-${log.plans.length}` });
    },
    async getPlan(planId) {
      return f.planDoc({ plan_id: planId, draft_hash: docs.values().next().value?.draft_hash ?? 'hash-1' });
    },
  };
  return { transport, log, docs, hold, bump };
}

const flush = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe('the wizard store: draft autosave and the Plan loop (UX_SPEC 2.8)', () => {
  let store: WizardStore;
  let server: ReturnType<typeof makeServer>;

  const open = async (initial: Draft[] = []) => {
    server = makeServer(initial);
    store = new WizardStore(server.transport);
    await store.resolveActive();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    store?.reset();
    vi.useRealTimers();
  });

  it('leaves nothing behind after a visit that edits nothing', async () => {
    await open();
    await flush(5_000);
    expect(server.log.created).toHaveLength(0);
    expect(server.log.plans).toHaveLength(0);
    expect(store.getState().resolved).toBe(true);
    expect(store.getState().server).toBeNull();
  });

  it('creates the draft with the first edit, as the body of the creating request', async () => {
    await open();
    store.patch({ name: 'My first screen' });
    await flush(0);
    expect(server.log.created).toEqual([{ name: 'My first screen' }]);
    expect(store.getState().server?.name).toBe('My first screen');
    expect(store.getState().sync.phase).toBe('saved');
  });

  it('waits for the draft before applying an edit that needs the server own defaults', async () => {
    await open();
    store.patch((draft) => ({ engines: draft.engines.map((e) => ({ ...e, use: e.id === 'gnina' })) }));
    await flush(0);
    expect(server.log.created).toEqual([{}]);
    await flush(WIZARD_TIMING.saveDebounceMs);
    const body = server.log.patched[0]?.body as { engines: { id: string; use: boolean }[] };
    expect(body.engines.map((e) => [e.id, e.use])).toEqual([['autodock-gpu', false], ['gnina', true]]);
  });

  it('shows an edit at once and saves it 800 ms after the last one, with the draft ETag in If-Match', async () => {
    await open([f.draftDoc({ etag: '"v1"', draft_hash: 'hash-1' })]);
    expect(store.getState().server?.etag).toBe('"v1"');
    store.patch({ name: 'A' });
    expect(store.getState().effective?.name).toBe('A');
    await flush(700);
    store.patch({ name: 'AB' });
    await flush(700);
    expect(server.log.patched).toHaveLength(0);
    await flush(100);
    expect(server.log.patched).toHaveLength(1);
    expect(server.log.patched[0]).toMatchObject({ etag: '"v1"', body: { name: 'AB' } });
    expect(store.getState().sync.phase).toBe('saved');
  });

  it('sends one request at a time and sends what was edited meanwhile with the new ETag', async () => {
    await open([f.draftDoc()]);
    server.hold.patch = deferred<void>();
    store.patch({ name: 'one' });
    await flush(WIZARD_TIMING.saveDebounceMs);
    expect(server.log.patched).toHaveLength(1);
    store.patch({ pocket: { spacing: 0.5 } });
    await flush(WIZARD_TIMING.saveDebounceMs + 100);
    expect(server.log.patched).toHaveLength(1);
    expect(store.getState().effective?.name).toBe('one');
    expect(store.getState().effective?.pocket.spacing).toBe(0.5);
    const release = server.hold.patch;
    server.hold.patch = null;
    release?.resolve();
    await flush(10);
    await flush(WIZARD_TIMING.saveDebounceMs);
    expect(server.log.patched).toHaveLength(2);
    expect(server.log.patched[1]?.etag).toBe('"v2"');
    expect(server.log.patched[1]?.body).toEqual({ pocket: { spacing: 0.5 } });
    expect(server.log.patched[1]?.etag).not.toBe(server.log.patched[0]?.etag);
  });

  it('keeps a change that could not be saved, says so, and sends it again on retry', async () => {
    await open([f.draftDoc()]);
    server.hold.failNext = networkError('http://127.0.0.1');
    store.patch({ name: 'kept' });
    await flush(WIZARD_TIMING.saveDebounceMs);
    const s = store.getState();
    expect(s.sync.phase).toBe('failed');
    expect(s.sync.error?.isNetwork).toBe(true);
    expect(s.effective?.name).toBe('kept');
    await store.retry();
    expect(store.getState().sync.phase).toBe('saved');
    expect(server.log.patched).toHaveLength(2);
    expect(server.log.patched[1]?.body).toEqual({ name: 'kept' });
  });

  it('keeps the unsent change in storage while the save fails, and puts it back when the draft is opened again', async () => {
    await open([f.draftDoc()]);
    server.hold.failNext = networkError('http://127.0.0.1');
    store.patch({ name: 'survives a reload' });
    await flush(WIZARD_TIMING.saveDebounceMs);
    expect(store.getState().sync.phase).toBe('failed');
    store.reset();
    const again = makeServer([f.draftDoc()]);
    store = new WizardStore(again.transport);
    await store.resolveActive();
    expect(store.getState().effective?.name).toBe('survives a reload');
    await flush(10);
    await flush(WIZARD_TIMING.saveDebounceMs);
    expect(again.log.patched[0]?.body).toEqual({ name: 'survives a reload' });
  });

  it('answers a 412 with the other tab document and three ways out: differences, keep mine, take theirs', async () => {
    await open([f.draftDoc({ name: 'before' })]);
    // The other tab saves first.
    server.bump(server.docs.get('a1b2c3d4e5f6') as Draft, { name: 'theirs', pocket: { spacing: 0.6 } });
    store.patch({ name: 'mine' });
    await flush(WIZARD_TIMING.saveDebounceMs);
    const s = store.getState();
    expect(s.sync.phase).toBe('conflict');
    expect(s.sync.conflict?.theirs.name).toBe('theirs');
    expect(store.differences().map((d) => d.path)).toEqual(['name']);
    expect(store.differences()[0]).toMatchObject({ before: 'theirs', after: 'mine' });

    await store.keepMine();
    expect(store.getState().sync.phase).toBe('saved');
    const final = server.docs.get('a1b2c3d4e5f6') as Draft;
    expect(final.name).toBe('mine');
    expect(final.pocket.spacing).toBe(0.6);
  });

  it('drops this tab unsent changes on Take theirs', async () => {
    await open([f.draftDoc({ name: 'before' })]);
    server.bump(server.docs.get('a1b2c3d4e5f6') as Draft, { name: 'theirs' });
    store.patch({ name: 'mine' });
    await flush(WIZARD_TIMING.saveDebounceMs);
    expect(store.getState().sync.phase).toBe('conflict');
    store.takeTheirs();
    expect(store.getState().effective?.name).toBe('theirs');
    expect(store.getState().sync.phase).toBe('saved');
    expect(window.localStorage.getItem('ligandry.wizard.unsent')).toBeNull();
  });

  it('recomputes the Plan 250 ms after the saved draft changes, and only then', async () => {
    await open([f.draftDoc()]);
    await flush(WIZARD_TIMING.planDebounceMs);
    expect(server.log.plans).toHaveLength(1);
    store.patch({ name: 'x' });
    await flush(WIZARD_TIMING.saveDebounceMs);
    expect(server.log.plans).toHaveLength(1);
    await flush(WIZARD_TIMING.planDebounceMs);
    expect(server.log.plans).toHaveLength(2);
    expect(server.log.plans[1]?.hash).toBe(store.getState().server?.draft_hash);
    expect(store.getState().plan?.draft_hash).toBe(store.getState().server?.draft_hash);
  });

  it('aborts the Plan request that is no longer current and drops a response for an older draft hash (HT: stale plan)', async () => {
    await open([f.draftDoc()]);
    server.hold.plan = deferred<Plan>();
    await flush(WIZARD_TIMING.planDebounceMs);
    const first = server.log.plans[0];
    expect(first?.signal.aborted).toBe(false);
    // The draft moves on while the first Plan is still being computed.
    store.patch({ name: 'newer' });
    await flush(WIZARD_TIMING.saveDebounceMs);
    await flush(WIZARD_TIMING.planDebounceMs);
    expect(first?.signal.aborted).toBe(true);
    // The old response arrives late: it is for a hash the draft no longer has.
    server.hold.plan.resolve(f.planDoc({ draft_hash: 'hash-1', plan_id: 'old-plan' }));
    await flush(10);
    expect(store.getState().plan?.plan_id).not.toBe('old-plan');
  });

  it('adopts the newest unfinished draft, and never replaces one with unsent changes', async () => {
    const older = f.draftDoc({ id: 'older0000000', updated_at: '2026-10-13T10:00:00.000Z' });
    const newer = f.draftDoc({ id: 'newer0000000', updated_at: '2026-10-13T11:00:00.000Z' });
    const started = f.draftDoc({ id: 'started00000', status: 'started', updated_at: '2026-10-13T12:00:00.000Z' });
    await open([older, newer, started]);
    expect(store.getState().draftId).toBe('newer0000000');
    store.patch({ name: 'unsent' });
    await store.resolveActive({ force: true });
    expect(store.getState().draftId).toBe('newer0000000');
    expect(store.getState().effective?.name).toBe('unsent');
  });

  it('keeps the draft this tab is on when it moves between steps, even if another draft was saved later elsewhere', async () => {
    const mine = f.draftDoc({ id: 'mine00000000', updated_at: '2026-10-13T10:00:00.000Z' });
    const other = f.draftDoc({ id: 'other0000000', updated_at: '2026-10-13T09:00:00.000Z' });
    await open([mine, other]);
    expect(store.getState().draftId).toBe('mine00000000');
    server.bump(server.docs.get('other0000000') as Draft, { name: 'saved later in another tab' });
    await store.resolveActive({ force: true });
    expect(store.getState().draftId).toBe('mine00000000');
  });

  it('keeps a selected draft when another tab creates one and only switches on an explicit link', async () => {
    await open([f.draftDoc({ id: 'mine00000000', updated_at: '2026-10-13T10:00:00.000Z' })]);
    server.docs.set('example00000', f.draftDoc({ id: 'example00000', is_example: true, updated_at: '2026-10-13T11:00:00.000Z' }));
    await store.resolveActive({ force: true });
    expect(store.getState().draftId).toBe('mine00000000');

    window.history.replaceState(null, '', '/screens/new?draft=example00000');
    try {
      await store.resolveActive({ force: true });
      expect(store.getState().draftId).toBe('example00000');
      expect(store.getState().plan).toBeNull();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('does not substitute another draft for an unavailable draft in an explicit link', async () => {
    window.history.replaceState(null, '', '/screens/new/review?draft=missing00000');
    try {
      await open([f.draftDoc({ id: 'mine00000000' })]);
      expect(store.getState().draftId).toBeNull();
      expect(store.getState().plan).toBeNull();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('opens the draft the address names', async () => {
    window.history.replaceState(null, '', '/screens/new/engines?draft=older0000000');
    try {
      await open([f.draftDoc({ id: 'older0000000', updated_at: '2026-10-13T10:00:00.000Z' }), f.draftDoc({ id: 'newer0000000', updated_at: '2026-10-13T11:00:00.000Z' })]);
      expect(store.getState().draftId).toBe('older0000000');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it.each(['688639574442', '123456789e12'])('retains numeric-looking draft %s on router navigation', async (id) => {
    window.history.replaceState(null, '', '/screens/new/review?draft=' + encodeURIComponent(JSON.stringify(id)));
    try {
      await open([f.draftDoc({ id })]);
      expect(store.getState().draftId).toBe(id);
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('takes the plan an error carried as the plan on screen when it is for this draft', async () => {
    await open([f.draftDoc()]);
    await flush(WIZARD_TIMING.planDebounceMs);
    const fresh = f.planDoc({ plan_id: 'fresh-plan', draft_hash: 'hash-1' });
    store.adoptPlan(fresh);
    expect(store.getState().plan?.plan_id).toBe('fresh-plan');
    store.adoptPlan(f.planDoc({ plan_id: 'other', draft_hash: 'some-other-hash' }));
    expect(store.getState().plan?.plan_id).toBe('fresh-plan');
  });

  it('reports a failed Plan request without losing the draft', async () => {
    await open([f.draftDoc()]);
    server.transport.computePlan = async () => {
      throw new AppError({ code: 'E_VALIDATION', status: 422, title: 'The draft is malformed.' });
    };
    store.refreshPlan();
    await flush(10);
    expect(store.getState().planPhase).toBe('failed');
    expect(store.getState().planError?.code).toBe('E_VALIDATION');
    expect(store.getState().effective?.id).toBe('a1b2c3d4e5f6');
  });

  it('follows the audit of a large set until it finishes, and says how far it got', async () => {
    await open([f.draftDoc()]);
    const running = (done: number, status: 'running' | 'complete'): Plan => {
      const base = f.planDoc({ draft_hash: 'hash-1' });
      return { ...base, flexibility: { ...base.flexibility, audit: { ...base.flexibility.audit, status, audited: done, of: 1204, method: 'full' } } };
    };
    let calls = 0;
    server.transport.computePlan = async () => running(100, 'running');
    server.transport.getPlan = async () => {
      calls += 1;
      return running(calls < 2 ? 412 : 1204, calls < 2 ? 'running' : 'complete');
    };
    store.refreshPlan();
    await flush(10);
    expect(store.getState().audit).toEqual({ done: 100, total: 1204 });
    await flush(WIZARD_TIMING.auditPollMs);
    expect(store.getState().audit).toEqual({ done: 412, total: 1204 });
    await flush(WIZARD_TIMING.auditPollMs);
    expect(store.getState().audit).toBeNull();
    expect(store.getState().plan?.flexibility.audit.status).toBe('complete');
    const seen = calls;
    await flush(WIZARD_TIMING.auditPollMs * 3);
    expect(calls).toBe(seen);
  });
});
