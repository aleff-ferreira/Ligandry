// The ONLY place that constructs EventSource (UX_SPEC 10.6, lint no-direct-eventsource).
// One stream per page scope; snapshot is truth, events are hints. Protocol: Last-Event-ID on reconnect (via `?after=`),
// a changed epoch restarts numbering (refetch the snapshot), `reset` means the position was evicted (refetch), `end`
// means nothing is left to replay. Keepalive every 15 s; 30 s of silence switches to snapshot polling every 5 s and
// shows "stream quiet". Terminal events close the stream for good. Events apply once per animation frame; progress is
// coalesced to 4 Hz; log lines go to a 5,000-line ring; a hidden tab closes the stream after 30 s and resyncs on return.
// @copy-domains: none   (strings such as 'install.started' and 'plan.audit.ligand' here are event type names, not catalogue ids)
import { LOG_EVENTS, PROGRESS_EVENTS, TERMINAL_EVENTS, parseEvent, parseEventId, type StreamEvent } from './events';

export type StreamState = 'connecting' | 'live' | 'quiet' | 'reconnecting' | 'closed' | 'ended';

export interface StreamOptions {
  url: string;
  /** The page scope (run, install, doctor, plan audit); one stream per scope per page. */
  scope: string;
  /** The snapshot's last_event_seq; the stream opens after it. */
  after?: number;
  epoch?: number;
  onEvents: (events: StreamEvent[]) => void;
  onState?: (state: StreamState, detail?: { retryInMs?: number; attempt?: number }) => void;
  /** Called when the client must refetch the snapshot (epoch change, reset, resync after hidden). */
  onResync?: (reason: 'epoch' | 'reset' | 'hidden' | 'quiet') => void;
  /** Hooks for tests; defaults are the spec's. */
  timing?: Partial<typeof DEFAULT_TIMING>;
}

export const DEFAULT_TIMING = {
  quietMs: 30_000,
  pollMs: 5_000,
  backoffMs: [1_000, 2_000, 4_000, 8_000, 15_000],
  progressHz: 4,
  hiddenCloseMs: 30_000,
  logRing: 5_000,
};

export class LogRing {
  private lines: string[] = [];
  private dropped = 0;
  constructor(private readonly capacity: number) {}
  push(lines: string[]): void {
    this.lines.push(...lines);
    if (this.lines.length > this.capacity) {
      this.dropped += this.lines.length - this.capacity;
      this.lines = this.lines.slice(this.lines.length - this.capacity);
    }
  }
  get size(): number {
    return this.lines.length;
  }
  get droppedCount(): number {
    return this.dropped;
  }
  snapshot(): string[] {
    return this.lines.slice();
  }
  clear(): void {
    this.lines = [];
    this.dropped = 0;
  }
}

export interface StreamHandle {
  close: () => void;
  readonly state: StreamState;
  readonly lastSeq: number;
  readonly log: LogRing;
}

const openScopes = new Map<string, () => void>();

/** Every typed event name of contract 11 except the two control events, which carry an empty body and get their own listener. */
const NAMED_EVENTS = [
  'install.plan', 'install.started', 'component.started', 'step.started', 'step.skipped', 'step.progress', 'step.log', 'step.retrying', 'step.stalled', 'step.finished',
  'component.verifying', 'component.finished', 'rollback.started', 'rollback.finished', 'needs_input', 'install.paused', 'install.resumed', 'install.progress', 'error', 'install.finished',
  'run.started', 'run.stage', 'prep.started', 'prep.ligand', 'prep.receptor', 'prep.maps', 'prep.finished', 'engine.started', 'engine.progress', 'result', 'notice', 'log.batch',
  'decision.opened', 'decision.answered', 'run.pausing', 'run.paused', 'run.resumed', 'run.stopping', 'engine.finished', 'run.finished',
  'job.started', 'job.progress', 'job.log', 'job.finished', 'plan.audit.started', 'plan.audit.ligand', 'plan.audit.finished', 'library.ingest.progress', 'doctor.step', 'export.file', 'selftest.result',
] as const;

export function openStream(options: StreamOptions): StreamHandle {
  const timing = { ...DEFAULT_TIMING, ...options.timing };
  const log = new LogRing(timing.logRing);
  let source: EventSource | null = null;
  let state: StreamState = 'connecting';
  let lastSeq = options.after ?? -1;
  let epoch = options.epoch;
  let attempt = 0;
  let closed = false;
  let queue: StreamEvent[] = [];
  let frame: number | null = null;
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  const lastProgressAt = new Map<string, number>();
  const minProgressGap = 1000 / timing.progressHz;

  // One stream per scope: opening a second one for the same scope closes the first.
  openScopes.get(options.scope)?.();
  openScopes.set(options.scope, () => close());

  const setState = (next: StreamState, detail?: { retryInMs?: number; attempt?: number }) => {
    if (state === next && !detail) return;
    state = next;
    options.onState?.(next, detail);
  };

  const flush = () => {
    frame = null;
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    options.onEvents(batch);
  };
  const schedule = () => {
    if (frame !== null) return;
    frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(flush) : (setTimeout(flush, 16) as unknown as number);
  };

  const stopPolling = () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };
  const armQuiet = () => {
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (closed) return;
      setState('quiet');
      stopPolling();
      pollTimer = setInterval(() => options.onResync?.('quiet'), timing.pollMs);
    }, timing.quietMs);
  };
  const alive = () => {
    if (state === 'quiet' || state === 'reconnecting' || state === 'connecting') {
      stopPolling();
      setState('live');
    }
    attempt = 0;
    armQuiet();
  };

  const handle = (raw: string, idField: string | null) => {
    // A stream that was closed hands nothing on, whatever object delivers a late event.
    if (closed) return;
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    const event = parseEvent(data);
    if (!event) return;
    alive();
    if (event.epoch !== undefined && epoch !== undefined && event.epoch !== epoch) {
      epoch = event.epoch;
      lastSeq = event.seq;
      queue = [];
      options.onResync?.('epoch');
      return;
    }
    if (event.epoch !== undefined && epoch === undefined) epoch = event.epoch;
    if (event.type === 'reset') {
      options.onResync?.('reset');
      lastSeq = event.seq;
      return;
    }
    const id = parseEventId(idField);
    if (id) {
      lastSeq = id.seq;
      if (id.epoch !== null) epoch = id.epoch;
    } else if (typeof event.seq === 'number') lastSeq = Math.max(lastSeq, event.seq);
    if (PROGRESS_EVENTS.has(event.type)) {
      const key = `${event.type}:${(event as { engine?: string; component?: string }).engine ?? (event as { component?: string }).component ?? ''}`;
      const now = Date.now();
      const last = lastProgressAt.get(key) ?? 0;
      if (now - last < minProgressGap) {
        // Keep only the latest progress for this key within the frame window.
        queue = queue.filter((e) => e.type !== event.type || `${e.type}:${(e as { engine?: string; component?: string }).engine ?? (e as { component?: string }).component ?? ''}` !== key);
      }
      lastProgressAt.set(key, now);
    }
    if (LOG_EVENTS.has(event.type) && 'lines' in event && Array.isArray(event.lines)) log.push(event.lines);
    queue.push(event);
    schedule();
    if (TERMINAL_EVENTS.has(event.type)) {
      flush();
      end();
    }
  };

  const connect = () => {
    if (closed) return;
    // One source at a time. A backoff that is still pending (an error, then the tab becoming visible) and a source that is still open are
    // replaced by this one, never added to: the one that was lost would stay open, unreachable from `close()`.
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    source?.close();
    source = null;
    const url = new URL(options.url, typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1');
    if (lastSeq >= 0) url.searchParams.set('after', String(lastSeq));
    if (epoch !== undefined) url.searchParams.set('epoch', String(epoch));
    const es = new EventSource(url.toString(), { withCredentials: true });
    source = es;
    // Only the source this stream holds right now speaks for it: a replaced one reports nothing, and cannot close its replacement.
    const current = () => source === es;
    es.onopen = () => {
      if (current()) armQuiet();
    };
    es.onmessage = (e: MessageEvent<string>) => {
      if (current()) handle(e.data, e.lastEventId || null);
    };
    // v2 frames name their type in `event:` (contract 1.6), so every known type needs a listener; `onmessage` keeps v1.
    for (const named of NAMED_EVENTS) {
      es.addEventListener(named, (e) => {
        if (current()) handle((e as MessageEvent<string>).data, (e as MessageEvent<string>).lastEventId || null);
      });
    }
    for (const named of ['reset', 'end']) {
      es.addEventListener(named, (e) => {
        if (!current()) return;
        const me = e as MessageEvent<string>;
        const data = me.data && me.data !== '{}' ? me.data : JSON.stringify({ type: named, seq: lastSeq, as_of: lastSeq });
        try {
          const obj = JSON.parse(data);
          handle(JSON.stringify({ type: named, seq: lastSeq, as_of: lastSeq, ...obj }), me.lastEventId || null);
        } catch {
          handle(JSON.stringify({ type: named, seq: lastSeq, as_of: lastSeq }), null);
        }
      });
    }
    es.onerror = () => {
      if (closed || !current()) return;
      es.close();
      source = null;
      const delay = timing.backoffMs[Math.min(attempt, timing.backoffMs.length - 1)] ?? 15_000;
      const jitter = Math.round(delay * (0.8 + Math.random() * 0.4));
      attempt += 1;
      setState('reconnecting', { retryInMs: jitter, attempt });
      reconnectTimer = setTimeout(connect, jitter);
    };
  };

  const end = () => {
    if (closed) return;
    closed = true;
    source?.close();
    source = null;
    if (quietTimer) clearTimeout(quietTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (hiddenTimer) clearTimeout(hiddenTimer);
    stopPolling();
    document.removeEventListener('visibilitychange', onVisibility);
    if (openScopes.get(options.scope) === close) openScopes.delete(options.scope);
    setState('ended');
  };
  const close = () => {
    if (closed) return;
    end();
    setState('closed');
  };

  const onVisibility = () => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      hiddenTimer = setTimeout(() => {
        if (closed) return;
        source?.close();
        source = null;
        if (quietTimer) clearTimeout(quietTimer);
      }, timing.hiddenCloseMs);
    } else {
      if (hiddenTimer) clearTimeout(hiddenTimer);
      hiddenTimer = null;
      if (!source && !closed) {
        options.onResync?.('hidden');
        setState('connecting');
        connect();
      }
    }
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);

  setState('connecting');
  connect();

  return {
    close,
    get state() {
      return state;
    },
    get lastSeq() {
      return lastSeq;
    },
    log,
  };
}
