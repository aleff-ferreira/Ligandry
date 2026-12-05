// The wizard's one draft and its one Plan loop (UX_SPEC 2.8 "Draft autosave" and "Plan loop", 4.0).
//
// Every step of the journey edits the same draft and reads the same Plan, so both live in one store that the hooks
// (`useDraft`, `usePlan`) subscribe to; a route change never loses an edit or starts a second request for the same thing.
//
//  - The draft is created lazily by the first edit (an untouched visit leaves nothing behind). Later edits are JSON merge
//    patches sent with `If-Match`, debounced 800 ms and serialised, so at most one request per draft is in flight.
//    What is not yet acknowledged is laid over the server document for display (controls never wait for the network).
//  - A failed save keeps the change in memory (and in storage, in a try/catch) and offers a retry; a 412 is a conflict
//    with the other tab's document and three ways out. Nothing here ever drops a change silently.
//  - The Plan is recomputed 250 ms after the saved draft's hash changes, the request that is no longer current is
//    aborted, and a response whose `draft_hash` is not the draft's latest is dropped (L11: the server is the authority).
import { z } from 'zod';
import { api, asAppError, openStream, unwrap, type AppError, type Draft, type Plan, type StreamHandle } from '../api';
import { announce, formatClock, storageGet, storageRemove, storageSet } from '../lib';
import { copy } from '../messages';
import { EMPTY_HISTORY, inversePatch, isNoop, record, takeRedo, takeUndo, type HistoryEntry, type HistoryState, type PatchMeta } from './history';
import { applyMergePatch, composePatches, diffLeaves, isEmptyPatch, type LeafChange, type Plain } from './patch';

/** An edit: a merge patch of the Draft, or a function of the draft that returns one (for edits that need the server's own defaults). */
export type DraftChange = Plain | ((draft: Draft) => Plain);

export type SavePhase = 'idle' | 'saving' | 'saved' | 'failed' | 'conflict';
export type PlanPhase = 'idle' | 'computing' | 'ready' | 'failed';

export interface DraftSync {
  phase: SavePhase;
  /** The server's own `updated_at` of the last save: the `12:04` of `Draft saved 12:04`. */
  savedAt: string | null;
  error: AppError | null;
  /** The other tab's document when the server answered 412. */
  conflict: { theirs: Draft } | null;
}

/** What the interface needs to know of the undo stacks: whether there is something to undo or redo, and what it would be. */
export interface HistorySummary {
  undoEntry: { label: string; step: string | null } | null;
  redoEntry: { label: string; step: string | null } | null;
  undoCount: number;
  redoCount: number;
}

const summarize = (h: HistoryState): HistorySummary => {
  const last = h.past[h.past.length - 1];
  const next = h.future[0];
  return {
    undoEntry: last ? { label: last.label, step: last.step } : null,
    redoEntry: next ? { label: next.label, step: next.step } : null,
    undoCount: h.past.length,
    redoCount: h.future.length,
  };
};

export interface WizardState {
  /** False until the active draft has been looked up; true when it was found or when there is none. */
  resolved: boolean;
  draftId: string | null;
  server: Draft | null;
  /** The draft as the person sees it: the server document with the changes still in flight or not yet sent laid over it. */
  effective: Draft | null;
  pending: Plain;
  inflight: Plain;
  sync: DraftSync;
  plan: Plan | null;
  planPhase: PlanPhase;
  planError: AppError | null;
  /** Progress of the per-molecule audit while it runs, for `Auditing molecule 412 of 1,204`. */
  audit: { done: number; total: number } | null;
  /** Undo and redo of settings edits (4.4); the stacks themselves stay in the store. */
  history: HistorySummary;
  /** Why there is no draft when the address names one that cannot be edited here; null otherwise. */
  elsewhere: DraftElsewhere | null;
}

/**
 * The draft the address names (`?draft=`) is not one this tab can edit: it started a screen (it is kept read-only beside the screen) or it is not there (deleted,
 * or the link is not right). The wizard then has no draft, and says why instead of showing an empty setup as if it were new (F163).
 */
export type DraftElsewhere = { id: string; kind: 'started'; runId: string | null; name: string } | { id: string; kind: 'missing' };

export interface DraftTransport {
  listDrafts(): Promise<Draft[]>;
  /** One draft by id, or null when the server has none (404). Optional: a transport without it cannot tell a started draft from a deleted one. */
  getDraft?(id: string): Promise<Draft | null>;
  createDraft(body: Plain): Promise<Draft>;
  patchDraft(id: string, etag: string, body: Plain): Promise<Draft>;
  computePlan(draftId: string, draftHash: string, signal: AbortSignal): Promise<Plan>;
  getPlan(planId: string): Promise<Plan>;
}

/** The merge patches the page sends are partial all the way down, which the generated `DraftPatch` type cannot say. */
const asBody = (body: Plain) => body as never;

export const apiTransport: DraftTransport = {
  async listDrafts() {
    return unwrap(await api.GET('/api/drafts', { params: { query: { status: 'draft' } } })).rows;
  },
  async getDraft(id) {
    try {
      return unwrap(await api.GET('/api/drafts/{id}', { params: { path: { id } } }));
    } catch (error) {
      if (asAppError(error).status === 404) return null;
      throw error;
    }
  },
  async createDraft(body) {
    return unwrap(await api.POST('/api/drafts', { body: asBody(body) }));
  },
  async patchDraft(id, etag, body) {
    return unwrap(await api.PATCH('/api/drafts/{id}', { params: { path: { id }, header: { 'If-Match': etag } }, body: asBody(body) }));
  },
  async computePlan(draftId, draftHash, signal) {
    return unwrap(await api.POST('/api/plan', { body: { draft_id: draftId, draft_hash: draftHash }, signal }));
  },
  async getPlan(planId) {
    return unwrap(await api.GET('/api/plan/{id}', { params: { path: { id: planId } } }));
  },
};

export const WIZARD_TIMING = {
  /** UX_SPEC 2.8: autosave is debounced 800 ms. */
  saveDebounceMs: 800,
  /** UX_SPEC 2.8: the plan loop debounces 250 ms. */
  planDebounceMs: 250,
  auditPollMs: 2_000,
  /** The reconnect backoff of 2.9, reused for a failed save. */
  backoffMs: [1_000, 2_000, 4_000, 8_000, 15_000],
};

const UNSENT_KEY = 'ligandry.wizard.unsent';
const unsentSchema = z.object({ draft_id: z.string(), patch: z.record(z.string(), z.unknown()) });

const byUpdatedDesc = (a: Draft, b: Draft) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0);

function urlDraftId(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('draft');
    // TanStack quotes identifiers that look like JSON numbers to preserve their string type.
    return raw?.match(/^"([0-9a-f]{12})"$/)?.[1] ?? raw;
  } catch {
    return null;
  }
}

const emptySync = (): DraftSync => ({ phase: 'idle', savedAt: null, error: null, conflict: null });

const initial = (): WizardState => ({
  resolved: false,
  draftId: null,
  server: null,
  effective: null,
  pending: {},
  inflight: {},
  sync: emptySync(),
  plan: null,
  planPhase: 'idle',
  planError: null,
  audit: null,
  history: summarize(EMPTY_HISTORY),
  elsewhere: null,
});

type Listener = () => void;

export class WizardStore {
  private state: WizardState = initial();
  private listeners = new Set<Listener>();
  private timing = WIZARD_TIMING;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private planTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private auditTimer: ReturnType<typeof setInterval> | null = null;
  private auditStream: StreamHandle | null = null;
  private planController: AbortController | null = null;
  private saving = false;
  private creating = false;
  private queuedFirstEdits: DraftChange[] = [];
  private attempt = 0;
  private resolving: Promise<void> | null = null;
  /** The drafts this tab has seen in a list: one that is not here yet was made elsewhere (the Examples, another tab). */
  private streamingAudit = false;
  private history: HistoryState = EMPTY_HISTORY;
  private historyId = 0;
  private onDraft: ((draft: Draft) => void) | null = null;
  private onPlan: ((plan: Plan) => void) | null = null;

  constructor(private transport: DraftTransport = apiTransport) {}

  // ---- wiring --------------------------------------------------------------------------------------------------------------------

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): WizardState => this.state;

  /** Lets the app keep the Query cache in step with the store (`keys.draft`, `keys.plan`) without the store knowing the client. */
  bind(hooks: { onDraft?: (draft: Draft) => void; onPlan?: (plan: Plan) => void; streamingAudit?: boolean; timing?: Partial<typeof WIZARD_TIMING>; transport?: DraftTransport }): void {
    this.onDraft = hooks.onDraft ?? this.onDraft;
    this.onPlan = hooks.onPlan ?? this.onPlan;
    if (hooks.streamingAudit !== undefined) this.streamingAudit = hooks.streamingAudit;
    if (hooks.timing) this.timing = { ...WIZARD_TIMING, ...hooks.timing };
    if (hooks.transport) this.transport = hooks.transport;
  }

  private set(patch: Partial<WizardState>): void {
    const next = { ...this.state, ...patch };
    if ('server' in patch || 'pending' in patch || 'inflight' in patch) {
      next.effective = next.server ? applyMergePatch(applyMergePatch(next.server, next.inflight), next.pending) : null;
    }
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private setSync(patch: Partial<DraftSync>): void {
    this.set({ sync: { ...this.state.sync, ...patch } });
  }

  /** Forgets everything: sign-out, and tests. */
  reset(): void {
    this.clearTimers();
    this.planController?.abort();
    this.saving = false;
    this.creating = false;
    this.queuedFirstEdits = [];
    this.attempt = 0;
    this.resolving = null;
    this.history = EMPTY_HISTORY;
    this.state = initial();
    for (const listener of this.listeners) listener();
  }

  private clearTimers(): void {
    for (const timer of [this.saveTimer, this.planTimer, this.retryTimer]) if (timer) clearTimeout(timer);
    this.saveTimer = this.planTimer = this.retryTimer = null;
    this.stopAudit();
  }

  hasUnsaved(): boolean {
    return !isEmptyPatch(this.state.pending) || !isEmptyPatch(this.state.inflight) || this.saving || this.creating;
  }

  // ---- which draft is active -----------------------------------------------------------------------------------------------------

  /**
   * Opens the draft named in the URL or keeps the active draft. The latest unfinished draft is the initial default. A
   * draft with unsent changes in this tab is never replaced. Called when a step page mounts.
   */
  resolveActive(options: { force?: boolean } = {}): Promise<void> {
    if (this.resolving) return this.resolving;
    if (this.state.resolved && !options.force) return Promise.resolve();
    if (this.hasUnsaved()) {
      if (!this.state.resolved) this.set({ resolved: true });
      return Promise.resolve();
    }
    this.resolving = (async () => {
      try {
        const rows = (await this.transport.listDrafts()).filter((d) => d.status === 'draft').sort(byUpdatedDesc);
        const wanted = urlDraftId();
        // An explicitly named draft is the only valid selection for that link. During a visit, new drafts in
        // other tabs must never replace the draft being edited or reviewed here.
        let pick = wanted
          ? rows.find((draft) => draft.id === wanted)
          : rows.find((draft) => draft.id === this.state.draftId) ?? rows[0];
        let elsewhere: DraftElsewhere | null = null;
        if (!pick && wanted) {
          // The list holds the newest unfinished drafts only. A named draft that is not in it is looked up by itself: an unfinished one is the draft (an older one),
          // a started one is read-only beside its screen, and one the server does not have is gone: the page says which, instead of an empty setup that looks new (F163).
          const named = await this.readNamed(wanted);
          if (named === null) elsewhere = { id: wanted, kind: 'missing' };
          else if (named?.status === 'started') elsewhere = { id: wanted, kind: 'started', runId: named.run_id ?? null, name: named.name };
          else if (named) pick = named;
        }
        if (!pick) {
          this.set({ resolved: true, draftId: null, server: null, plan: null, planPhase: 'idle', sync: emptySync(), elsewhere });
          return;
        }
        this.adopt(pick);
        this.restoreUnsent(pick.id);
        this.set({ resolved: true });
      } catch {
        // The list could not be read (the server is down): the page shows what it has and the first edit will say so.
        this.set({ resolved: true });
      } finally {
        this.resolving = null;
      }
    })();
    return this.resolving;
  }

  /** The draft the address names, read by itself: the document, null when the server has none, undefined when it could not be asked (nothing is claimed then). */
  private async readNamed(id: string): Promise<Draft | null | undefined> {
    if (!this.transport.getDraft) return undefined;
    try {
      return await this.transport.getDraft(id);
    } catch {
      return undefined;
    }
  }

  /** Makes the address name the draft this tab edits, when it names another (a started or a deleted one): a reload or a copied link then opens what is on screen. */
  private pointUrlAt(id: string): void {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('draft') || urlDraftId() === id) return;
      // TanStack quotes an identifier that looks like a number, to keep it a string.
      url.searchParams.set('draft', /^\d+$/.test(id) ? JSON.stringify(id) : id);
      window.history.replaceState(window.history.state, '', url);
    } catch {
      /* no address to keep in step */
    }
  }

  private adopt(doc: Draft): void {
    const changedDraft = this.state.draftId !== doc.id;
    if (changedDraft) this.history = EMPTY_HISTORY;
    this.set({
      elsewhere: null,
      draftId: doc.id,
      server: doc,
      ...(changedDraft ? { plan: null, planPhase: 'idle' as PlanPhase, audit: null, pending: {}, inflight: {}, history: summarize(EMPTY_HISTORY) } : {}),
      sync: { ...this.state.sync, savedAt: doc.updated_at, conflict: null },
    });
    this.onDraft?.(doc);
    // A Plan is wanted whenever there is none for this document of the draft.
    if (!this.state.plan || this.state.plan.draft_hash !== doc.draft_hash) this.schedulePlan(0);
  }

  private restoreUnsent(draftId: string): void {
    const unsent = storageGet(UNSENT_KEY, unsentSchema);
    if (!unsent || unsent.draft_id !== draftId) return;
    storageRemove(UNSENT_KEY);
    this.set({ pending: composePatches(this.state.pending, unsent.patch) });
    this.setSync({ phase: 'saving' });
    this.scheduleSave(0);
  }

  // ---- editing -------------------------------------------------------------------------------------------------------------------

  /**
   * An edit. The first one creates the draft; later ones are merge patches saved 800 ms after the last. An edit that comes with a
   * `label` is a settings edit: it is recorded, so Undo and Redo can take it back (4.4).
   */
  patch(change: DraftChange, meta?: PatchMeta): void {
    const { server } = this.state;
    if (!server) {
      this.queuedFirstEdits.push(change);
      void this.createDraft();
      return;
    }
    const base = this.state.effective ?? server;
    const delta = typeof change === 'function' ? change(base) : change;
    if (isEmptyPatch(delta)) return;
    if (meta?.label && !isNoop(base, delta)) {
      this.history = record(this.history, { label: meta.label, setting: meta.setting ?? null, step: meta.step ?? null, forward: delta, inverse: inversePatch(base, delta), at: Date.now() }, ++this.historyId);
      this.set({ history: summarize(this.history) });
    }
    this.enqueue(delta);
  }

  private enqueue(delta: Plain): void {
    this.set({ pending: composePatches(this.state.pending, delta) });
    this.setSync({ phase: this.state.sync.phase === 'conflict' ? 'conflict' : 'saving', error: this.state.sync.phase === 'conflict' ? this.state.sync.error : null });
    this.scheduleSave();
  }

  /** Takes the last recorded settings edit back. Returns what it was, or null when there is nothing to undo. */
  undo(): HistoryEntry | null {
    const taken = takeUndo(this.history);
    if (!taken || !this.state.server) return null;
    this.history = taken.next;
    this.set({ history: summarize(this.history) });
    this.enqueue(taken.entry.inverse);
    announce(copy('plan.settings.undone', { what: taken.entry.label }), { politeness: 'polite' });
    return taken.entry;
  }

  /** Puts back what Undo took back. */
  redo(): HistoryEntry | null {
    const taken = takeRedo(this.history);
    if (!taken || !this.state.server) return null;
    this.history = taken.next;
    this.set({ history: summarize(this.history) });
    this.enqueue(taken.entry.forward);
    announce(copy('plan.settings.redone', { what: taken.entry.label }), { politeness: 'polite' });
    return taken.entry;
  }

  private async createDraft(): Promise<void> {
    if (this.creating) return;
    this.creating = true;
    this.setSync({ phase: 'saving', error: null });
    try {
      // A plain edit travels in the body of the creating request, as the specification has it; an edit that needs the
      // server's own defaults waits for the document and is applied to it.
      const queued = this.queuedFirstEdits;
      const firstPlain = queued.find((c): c is Plain => typeof c !== 'function');
      const doc = await this.transport.createDraft(firstPlain ?? {});
      this.queuedFirstEdits = [];
      this.creating = false;
      this.adopt(doc);
      this.pointUrlAt(doc.id);
      this.setSync({ phase: 'saved', savedAt: doc.updated_at });
      for (const change of queued) if (change !== firstPlain) this.patch(change);
    } catch (error) {
      this.creating = false;
      this.fail(asAppError(error));
    }
  }

  private scheduleSave(delay = this.timing.saveDebounceMs): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, delay);
  }

  /** Saves now (Ctrl+S, `Save draft`). Resolves when nothing is left to send or the attempt failed. */
  async saveNow(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.queuedFirstEdits.length > 0 && !this.state.server) await this.createDraft();
    await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.saving) return;
    const { server, pending } = this.state;
    if (!server || isEmptyPatch(pending) || this.state.sync.phase === 'conflict') return;
    this.saving = true;
    const sending = pending;
    this.set({ inflight: sending, pending: {} });
    this.setSync({ phase: 'saving', error: null });
    try {
      const doc = await this.transport.patchDraft(server.id, server.etag, sending);
      this.saving = false;
      this.attempt = 0;
      const more = !isEmptyPatch(this.state.pending);
      const hashChanged = doc.draft_hash !== server.draft_hash;
      this.set({ server: doc, inflight: {} });
      this.onDraft?.(doc);
      this.setSync({ phase: more ? 'saving' : 'saved', savedAt: doc.updated_at, error: null, conflict: null });
      if (!more) {
        storageRemove(UNSENT_KEY);
        announce(copy('plan.draft.saved', { time: formatClock(doc.updated_at) }), { politeness: 'polite', throttleKey: 'draft-saved', throttleMs: 60_000 });
      } else this.scheduleSave(0);
      if (hashChanged) this.schedulePlan();
    } catch (error) {
      this.saving = false;
      // Whatever was in flight is still unsaved: it goes back under the newer edits, in order.
      this.set({ pending: composePatches(sending, this.state.pending), inflight: {} });
      const failure = asAppError(error);
      if (failure.status === 412 && failure.current && typeof failure.current === 'object') {
        this.setSync({ phase: 'conflict', error: failure, conflict: { theirs: failure.current as Draft } });
        return;
      }
      this.fail(failure);
    }
  }

  private fail(error: AppError): void {
    this.setSync({ phase: 'failed', error });
    if (!isEmptyPatch(this.state.pending) && this.state.draftId) storageSet(UNSENT_KEY, { draft_id: this.state.draftId, patch: this.state.pending });
    if (error.isNetwork) {
      const delay = this.timing.backoffMs[Math.min(this.attempt, this.timing.backoffMs.length - 1)] ?? 15_000;
      this.attempt += 1;
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        void this.retry();
      }, delay);
    }
  }

  /** The visible retry of `Not saved`. */
  async retry(): Promise<void> {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (!this.state.server && this.queuedFirstEdits.length > 0) return this.createDraft();
    this.setSync({ phase: isEmptyPatch(this.state.pending) ? 'idle' : 'saving', error: null });
    return this.flush();
  }

  // ---- the conflict of 2.8: This draft changed in another tab ------------------------------------------------------------------------

  /** What would change in the other tab's draft if this tab's unsent changes were kept, by dotted path, for `See differences`. */
  differences(): LeafChange[] {
    const { sync, pending } = this.state;
    const conflict = sync.conflict;
    if (!conflict) return [];
    return diffLeaves(conflict.theirs, applyMergePatch(conflict.theirs, pending)).filter((c) => !['etag', 'draft_hash', 'updated_at', 'plan'].some((meta) => c.path === meta || c.path.startsWith(`${meta}.`)));
  }

  /** `Keep mine`: take the other tab's version number and send this tab's own changes over its document. */
  keepMine(): Promise<void> {
    const theirs = this.state.sync.conflict?.theirs;
    if (!theirs) return Promise.resolve();
    this.history = EMPTY_HISTORY;
    this.set({ server: theirs, inflight: {}, history: summarize(this.history) });
    this.onDraft?.(theirs);
    this.setSync({ phase: 'saving', error: null, conflict: null });
    return this.saveNow();
  }

  /** `Take theirs`: drop this tab's unsent changes and show the other tab's document. */
  takeTheirs(): void {
    const theirs = this.state.sync.conflict?.theirs;
    if (!theirs) return;
    storageRemove(UNSENT_KEY);
    this.history = EMPTY_HISTORY;
    this.set({ server: theirs, pending: {}, inflight: {}, history: summarize(this.history) });
    this.onDraft?.(theirs);
    this.setSync({ phase: 'saved', savedAt: theirs.updated_at, error: null, conflict: null });
    this.schedulePlan(0);
  }

  // ---- the Plan loop --------------------------------------------------------------------------------------------------------------

  /** Recomputes the Plan for the saved draft, 250 ms after the last request for it. */
  schedulePlan(delay = this.timing.planDebounceMs): void {
    if (this.planTimer) clearTimeout(this.planTimer);
    this.planTimer = setTimeout(() => {
      this.planTimer = null;
      void this.runPlan();
    }, delay);
  }

  refreshPlan(): void {
    this.schedulePlan(0);
  }

  /** Takes a Plan the server just sent in an error (`PLAN_STALE` carries the fresh one) as the Plan on screen, if it is for this draft. */
  adoptPlan(plan: Plan): void {
    if (!this.state.server || plan.draft_hash !== this.state.server.draft_hash) {
      this.schedulePlan(0);
      return;
    }
    this.set({ plan, planPhase: 'ready', planError: null });
    this.onPlan?.(plan);
    this.watchAudit(plan);
  }

  private async runPlan(): Promise<void> {
    const server = this.state.server;
    if (!server) return;
    this.planController?.abort();
    const controller = new AbortController();
    this.planController = controller;
    this.set({ planPhase: 'computing', planError: null });
    try {
      const plan = await this.transport.computePlan(server.id, server.draft_hash, controller.signal);
      // A response for a draft that has moved on is dropped: the next request is already on its way (2.8).
      if (controller.signal.aborted || plan.draft_hash !== this.state.server?.draft_hash) return;
      this.set({ plan, planPhase: 'ready', planError: null });
      this.onPlan?.(plan);
      this.watchAudit(plan);
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
      this.set({ planPhase: 'failed', planError: asAppError(error) });
    }
  }

  // ---- the audit of a large set ---------------------------------------------------------------------------------------------------

  private stopAudit(): void {
    if (this.auditTimer) clearInterval(this.auditTimer);
    this.auditTimer = null;
    this.auditStream?.close();
    this.auditStream = null;
  }

  private watchAudit(plan: Plan): void {
    this.stopAudit();
    const audit = plan.flexibility?.audit;
    if (!audit || (audit.status !== 'pending' && audit.status !== 'running')) {
      if (this.state.audit) this.set({ audit: null });
      return;
    }
    this.set({ audit: { done: audit.audited, total: audit.of } });
    const reread = () => void this.rereadPlan(plan.plan_id);
    this.auditTimer = setInterval(reread, this.timing.auditPollMs);
    if (this.streamingAudit) {
      this.auditStream = openStream({
        url: `/api/plan/${plan.plan_id}/events`,
        scope: 'plan-audit',
        onEvents: (events) => {
          for (const event of events) {
            if (event.type === 'plan.audit.started') this.set({ audit: { done: 0, total: event.of } });
            else if (event.type === 'plan.audit.ligand') {
              const current = this.state.audit;
              if (current) this.set({ audit: { done: Math.min(current.total, current.done + 1), total: current.total } });
            } else if (event.type === 'plan.audit.finished') reread();
          }
        },
        onResync: reread,
      });
    }
  }

  private async rereadPlan(planId: string): Promise<void> {
    try {
      const plan = await this.transport.getPlan(planId);
      if (plan.draft_hash !== this.state.server?.draft_hash) return;
      this.set({ plan });
      this.onPlan?.(plan);
      this.watchAudit(plan);
    } catch {
      /* the next poll tries again; the Plan on screen stays */
    }
  }
}

/** The store every wizard page shares. */
export const wizard = new WizardStore();
