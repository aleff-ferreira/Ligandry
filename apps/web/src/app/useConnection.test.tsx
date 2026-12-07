// F227: the server-down banner follows the health query. TanStack Query keeps the data of an earlier answer when a later refetch fails, so a
// hook that reads `data` and `error` as two separate facts flips between `down` and `Reconnected.` for as long as the server stays down.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../shared/api';
import { POLL_MS, RECONNECTED_MS, useConnection } from './useConnection';

const answered = { data: { ok: true, version: '0.3.7' }, error: undefined, response: new Response(null, { status: 200 }) } as never;

function mount(initialDown = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  const seen: Array<{ connected: boolean; reconnected: boolean }> = [];
  const rendered = renderHook(
    () => {
      const state = useConnection(initialDown);
      seen.push(state);
      return state;
    },
    { wrapper },
  );
  return { ...rendered, seen, client };
}

/** How many times `reconnected` became true in the renders so far. */
const announcements = (seen: Array<{ reconnected: boolean }>) => seen.filter((s, i) => s.reconnected && !seen[i - 1]?.reconnected).length;

/** Moves the clock, then lets the notifications that the last timer scheduled (TanStack Query hands its results over with a 0 ms timer) run. */
const advance = async (ms: number) => {
  await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
};

describe('useConnection (UX_SPEC 2.9)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stays down, without re-rendering in a loop, while the server that answered once keeps failing; then announces Reconnected. exactly once and clears it after 4 s', async () => {
    let up = true;
    const get = vi.spyOn(api, 'GET').mockImplementation((async () => {
      if (up) return answered;
      throw new TypeError('Failed to fetch');
    }) as never);
    const { result, seen } = mount(false);
    await advance(0);
    expect(result.current).toEqual({ connected: true, reconnected: false });

    // The server goes away: the next poll fails and the banner says so.
    up = false;
    await advance(POLL_MS.up);
    expect(result.current).toEqual({ connected: false, reconnected: false });

    // It stays that way, polling every 4 s, and the page does not spin: a bounded number of renders per poll, and no `Reconnected.` at all.
    const polls = get.mock.calls.length;
    const rendersBefore = seen.length;
    await advance(40_000);
    const added = get.mock.calls.length - polls;
    expect(added).toBeGreaterThanOrEqual(9);
    expect(added).toBeLessThanOrEqual(10);
    expect(seen.length - rendersBefore).toBeLessThanOrEqual(added * 4);
    expect(result.current).toEqual({ connected: false, reconnected: false });
    expect(announcements(seen)).toBe(0);

    // The server comes back: one announcement, gone after 4 s.
    up = true;
    await advance(POLL_MS.down);
    expect(result.current).toEqual({ connected: true, reconnected: true });
    await advance(RECONNECTED_MS - 500);
    expect(result.current.reconnected).toBe(true);
    await advance(600);
    expect(result.current).toEqual({ connected: true, reconnected: false });
    await advance(60_000);
    expect(announcements(seen)).toBe(1);
  });

  it('starts down when the bootstrap found the server down, polls every 4 s, and announces Reconnected. when the first answer comes', async () => {
    let up = false;
    const get = vi.spyOn(api, 'GET').mockImplementation((async () => {
      if (up) return answered;
      throw new TypeError('Failed to fetch');
    }) as never);
    const { result, seen } = mount(true);
    await advance(0);
    expect(result.current).toEqual({ connected: false, reconnected: false });
    await advance(POLL_MS.down * 3);
    expect(get.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(result.current).toEqual({ connected: false, reconnected: false });
    up = true;
    await advance(POLL_MS.down);
    expect(result.current).toEqual({ connected: true, reconnected: true });
    await advance(RECONNECTED_MS + 100);
    expect(result.current).toEqual({ connected: true, reconnected: false });
    expect(announcements(seen)).toBe(1);
  });

  it('is never down for a server that keeps answering, and says nothing', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue(answered);
    const { result, seen } = mount(false);
    await advance(60_000);
    expect(result.current).toEqual({ connected: true, reconnected: false });
    expect(seen.every((s) => s.connected && !s.reconnected)).toBe(true);
  });

  it('a server that was down at the first request and never answered is not announced as reconnected between its failed polls', async () => {
    vi.spyOn(api, 'GET').mockRejectedValue(new TypeError('Failed to fetch'));
    const { result, seen } = mount(false);
    await advance(0);
    expect(result.current.connected).toBe(false);
    await advance(30_000);
    expect(result.current).toEqual({ connected: false, reconnected: false });
    expect(announcements(seen)).toBe(0);
  });
});
