// What a screen's run document says about whether its numbers are final (F203, F198): the phase, and how far it got.
import { describe, expect, it } from 'vitest';
import { isLivePhase, isPartialPhase, progressText, runPhase, runProgress } from './runState';

describe('runPhase', () => {
  it('reads the run states the server writes', () => {
    expect(runPhase({ status: 'queued' })).toBe('queued');
    expect(runPhase({ status: 'running', paused: false })).toBe('running');
    expect(runPhase({ status: 'running', paused: true })).toBe('paused');
    expect(runPhase({ status: 'done' })).toBe('finished');
    expect(runPhase({ status: 'stopped' })).toBe('stopped');
    expect(runPhase({ status: 'interrupted' })).toBe('interrupted');
    expect(runPhase({ status: 'failed' })).toBe('failed');
  });

  it('knows nothing of a document it has not read, or a state it does not know', () => {
    expect(runPhase(undefined)).toBe('unknown');
    expect(runPhase({})).toBe('unknown');
    expect(runPhase({ status: 'archived' })).toBe('unknown');
  });

  it('calls a screen live while it runs, queued or paused, and partial while it is live or ended before the end', () => {
    expect(['queued', 'running', 'paused'].every((p) => isLivePhase(p as never))).toBe(true);
    expect(['stopped', 'interrupted', 'failed', 'finished', 'unknown'].some((p) => isLivePhase(p as never))).toBe(false);
    expect(['queued', 'running', 'paused', 'stopped', 'interrupted', 'failed'].every((p) => isPartialPhase(p as never))).toBe(true);
    expect(['finished', 'unknown'].some((p) => isPartialPhase(p as never))).toBe(false);
  });
});

describe('runProgress', () => {
  it('counts finished results against the pairs the screen expects', () => {
    const doc = { counts: { done: 3, failed: 1, skipped: 0 }, expected: { ligands: 4, pairs: 8, per_engine: { a: 4, b: 4 } } };
    expect(runProgress(doc)).toEqual({ done: 3, total: 8, engines: 2 });
  });

  it('is molecules for a screen of one engine', () => {
    expect(runProgress({ counts: { done: 0 }, expected: { ligands: 4, pairs: 4, per_engine: { apislow: 4 } } })).toEqual({ done: 0, total: 4, engines: 1 });
  });

  it('reads a run list row, which has the molecule total and the engine ids but no expectation', () => {
    expect(runProgress({ counts: { done: 5 }, total: 10, engines: ['a', 'b'] } as never)).toEqual({ done: 5, total: 20, engines: 2 });
    expect(runProgress({ counts: {}, total: 10 })).toEqual({ done: 0, total: 10, engines: 1 });
  });

  it('has no progress to state when the total is not known', () => {
    expect(runProgress({ counts: { done: 2 } })).toBeNull();
    expect(runProgress(undefined)).toBeNull();
  });
});

describe('progressText', () => {
  it('says molecules for one engine and pairs for several, with grouped numbers', () => {
    expect(progressText({ done: 1234, total: 5000, engines: 1 })).toBe('1,234 of 5,000 molecules docked');
    expect(progressText({ done: 3, total: 8, engines: 2 })).toBe('3 of 8 molecule and engine pairs docked');
    expect(progressText(null)).toBeNull();
  });
});
