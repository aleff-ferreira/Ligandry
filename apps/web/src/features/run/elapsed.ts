// How long a screen has worked, for the Elapsed tag of the run page.
//
// The server measures it with a monotonic clock (pauses and the days between two sessions left out) and serves it as
// `elapsed_s` with every snapshot. The page used to subtract the server's `started_at` from the browser's own clock, which
// mixes two clocks (a WSL2 host's steps back by seconds), counted a pause, and froze at the first session's finish time
// after a continue. Now the server's figure is the number; while the screen runs, the page adds the seconds that passed since
// that snapshot arrived, read on the browser's clock only.

export interface ElapsedInput {
  /** `elapsed_s` of the snapshot; null or absent when the server has no figure (a screen that never ran). */
  serverElapsed: number | null | undefined;
  /** The screen is running and not paused: the figure keeps growing between snapshots. */
  live: boolean;
  /** When the snapshot arrived, on the browser's clock (`dataUpdatedAt` of the query), 0 when unknown. */
  snapshotAtMs: number;
  nowMs: number;
}

/** Whole seconds, or null when there is nothing to say (the tag is then not shown). */
export function elapsedSeconds({ serverElapsed, live, snapshotAtMs, nowMs }: ElapsedInput): number | null {
  if (typeof serverElapsed !== 'number' || !Number.isFinite(serverElapsed) || serverElapsed < 0) return null;
  const since = live && snapshotAtMs > 0 ? Math.max(0, (nowMs - snapshotAtMs) / 1000) : 0;
  return Math.round(serverElapsed + since);
}
