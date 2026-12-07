// The run document of a page that shows what a screen found (Results, Consensus, Export): read while the screen runs, so the
// page follows it, and read once more when its results stop moving, so the last numbers on the page are the final ones (F203).
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { keys, runQuery } from '../api';
import { isLivePhase, runPhase, type RunPhase, type RunStateDoc } from './runState';

/** How often a page re-reads a screen that is running (UX_SPEC 6.1: snapshot polling every 5 s). */
export const RUN_POLL_MS = 5_000;

/** The refetchInterval for a query of a screen's results: 5 s while it runs, never while it is paused or over. */
export function resultsPollInterval(phase: RunPhase): number | false {
  return phase === 'queued' || phase === 'running' ? RUN_POLL_MS : false;
}

/**
 * When `moving` turns false, invalidates `queryKeys` once: what the page holds was read while things changed, up to one
 * polling interval ago, and the last numbers must be the final ones.
 */
export function useReadAgainWhenSettled(moving: boolean, queryKeys: ReadonlyArray<QueryKey>): void {
  const queryClient = useQueryClient();
  const was = useRef(moving);
  const keysRef = useRef(queryKeys);
  keysRef.current = queryKeys;
  useEffect(() => {
    if (was.current && !moving) {
      for (const queryKey of keysRef.current) void queryClient.invalidateQueries({ queryKey });
    }
    was.current = moving;
  }, [moving, queryClient]);
}

export function useWatchedRun(id: string) {
  const run = useQuery({
    ...runQuery(id),
    // A paused screen is read too (it can be resumed from another tab), but only its run document: nothing in its results moves.
    refetchInterval: (query) => (isLivePhase(runPhase(query.state.data as RunStateDoc | undefined)) ? RUN_POLL_MS : false),
  });
  const phase = runPhase(run.data as RunStateDoc | undefined);
  const pollMs = resultsPollInterval(phase);
  useReadAgainWhenSettled(pollMs !== false, [[...keys.run(id), 'results'], keys.ranking(id)]);
  return { run, phase, live: isLivePhase(phase), pollMs };
}
