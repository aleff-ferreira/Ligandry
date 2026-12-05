import { describe, expect, it } from 'vitest';
import { elapsedSeconds } from './elapsed';

describe('elapsedSeconds (F005, F209)', () => {
  it('is the server figure for a screen that is not running, whatever the browser clock says', () => {
    expect(elapsedSeconds({ serverElapsed: 125.4, live: false, snapshotAtMs: 1_000, nowMs: 9_999_999 })).toBe(125);
  });

  it('adds the seconds since the snapshot arrived while the screen runs, read on the browser clock only', () => {
    expect(elapsedSeconds({ serverElapsed: 60, live: true, snapshotAtMs: 10_000, nowMs: 17_400 })).toBe(67);
  });

  it('does not run backwards when the browser clock steps back, and does not grow while paused', () => {
    expect(elapsedSeconds({ serverElapsed: 60, live: true, snapshotAtMs: 10_000, nowMs: 4_000 })).toBe(60);
    expect(elapsedSeconds({ serverElapsed: 60, live: false, snapshotAtMs: 10_000, nowMs: 90_000 })).toBe(60);
  });

  it('says nothing when the server has no figure', () => {
    for (const missing of [null, undefined, Number.NaN, -3]) {
      expect(elapsedSeconds({ serverElapsed: missing, live: true, snapshotAtMs: 1, nowMs: 2 })).toBeNull();
    }
  });
});
