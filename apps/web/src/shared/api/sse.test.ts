// F235: openStream's reconnect and visibility handling. An error arms the backoff timer and drops the source; a tab that becomes visible during the
// backoff used to connect at once AND let the timer connect again, leaving one stream nobody could close, still handing events to `onEvents`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStream } from './sse';

class FakeEventSource {
  static all: FakeEventSource[] = [];
  static open = () => FakeEventSource.all.filter((s) => !s.closed);
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string; lastEventId: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener() {
    /* the typed listeners are not needed here: events come through `onmessage` */
  }
  close() {
    this.closed = true;
  }
  emit(seq: number) {
    this.onmessage?.({ data: JSON.stringify({ type: 'install.resumed', seq, install_id: 'i1' }), lastEventId: '' });
  }
}

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('openStream reconnect and visibility (UX_SPEC 10.6)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    FakeEventSource.all = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    setHidden(false);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps one stream when the tab becomes visible while the reconnect backoff is pending, and close() leaves none', () => {
    const handle = openStream({ url: '/api/runs/x/events?v=2', scope: 'f235-visible', onEvents: vi.fn() });
    expect(FakeEventSource.open()).toHaveLength(1);

    FakeEventSource.all[0]!.onerror!(); // the connection drops (sleep and wake): the backoff timer is armed and there is no source
    expect(FakeEventSource.open()).toHaveLength(0);
    setHidden(false); // the tab is visible again: reconnect now
    expect(FakeEventSource.open()).toHaveLength(1);

    vi.advanceTimersByTime(20_000); // the backoff that was pending would have connected a second time
    expect(FakeEventSource.open()).toHaveLength(1);
    expect(FakeEventSource.all).toHaveLength(2);

    handle.close();
    expect(FakeEventSource.open()).toHaveLength(0);
    vi.advanceTimersByTime(60_000);
    expect(FakeEventSource.open()).toHaveLength(0);
  });

  it('still reconnects after the backoff when nothing else asks for it, once per error', () => {
    const handle = openStream({ url: '/api/runs/x/events?v=2', scope: 'f235-backoff', onEvents: vi.fn() });
    FakeEventSource.all[0]!.onerror!();
    expect(FakeEventSource.all).toHaveLength(1);
    vi.advanceTimersByTime(1_000); // the first backoff step (jitter 0.5 gives 0.9 x 1 s)
    expect(FakeEventSource.open()).toHaveLength(1);
    expect(FakeEventSource.all).toHaveLength(2);
    handle.close();
  });

  it('hands no event to onEvents after close(), whichever source delivers it', () => {
    const onEvents = vi.fn();
    const handle = openStream({ url: '/api/runs/x/events?v=2', scope: 'f235-closed', onEvents });
    const source = FakeEventSource.all[0]!;
    source.emit(1);
    vi.advanceTimersByTime(50);
    expect(onEvents).toHaveBeenCalledTimes(1);

    handle.close();
    source.emit(2); // a late event of a stream that was closed
    vi.advanceTimersByTime(50);
    expect(onEvents).toHaveBeenCalledTimes(1);
  });

  // N084: the sentence of the Run page says "Live stream is quiet; refreshing from snapshots" (UX_SPEC 6.1: 30 s of silence, snapshot polling every 5 s).
  // The polling is the stream's own: it asks its owner for a snapshot (`onResync('quiet')`) every 5 s while it is quiet, and stops when an event arrives.
  it('N084: after 30 s of silence it says quiet and asks for a snapshot every 5 s, and an event ends that', () => {
    const states: string[] = [];
    const resyncs: string[] = [];
    const handle = openStream({ url: '/api/runs/x/events?v=2', scope: 'n084-quiet', onEvents: vi.fn(), onState: (s) => states.push(s), onResync: (reason) => resyncs.push(reason) });
    const source = FakeEventSource.all[0]!;
    source.onopen!();
    vi.advanceTimersByTime(29_000);
    expect(states).not.toContain('quiet');
    vi.advanceTimersByTime(1_000);
    expect(states.at(-1)).toBe('quiet');
    expect(resyncs).toEqual([]);
    vi.advanceTimersByTime(15_000);
    expect(resyncs).toEqual(['quiet', 'quiet', 'quiet']);
    source.emit(1);
    expect(states.at(-1)).toBe('live');
    vi.advanceTimersByTime(25_000);
    expect(resyncs).toHaveLength(3);
    handle.close();
  });

  it('an error of a source that was replaced does not close the one that replaced it', () => {
    const handle = openStream({ url: '/api/runs/x/events?v=2', scope: 'f235-stale', onEvents: vi.fn() });
    const first = FakeEventSource.all[0]!;
    first.onerror!();
    setHidden(false);
    const second = FakeEventSource.all[1]!;
    expect(second.closed).toBe(false);
    first.onerror!(); // the old object reports its error late
    expect(second.closed).toBe(false);
    expect(FakeEventSource.open()).toEqual([second]);
    handle.close();
  });
});
