import { describe, expect, it } from 'vitest';
import { parseEvent } from './events';

describe('parseEvent', () => {
  it('preserves run.stage controls_first running, done, and failed events without stripping fields', () => {
    const runningRaw = {
      seq: 4,
      epoch: 1,
      ts: '2026-11-26T12:00:00Z',
      scope: 'run',
      v: 2,
      run_id: 'run-cf-1',
      type: 'run.stage',
      stage: 'controls_first',
      state: 'running',
      engine: 'autodock-gpu',
      counts: { done: 0, total: 3 },
    };
    const running = parseEvent(runningRaw);
    expect(running).toEqual(runningRaw);

    const failedRaw = {
      seq: 8,
      epoch: 1,
      ts: '2026-11-26T12:01:00Z',
      scope: 'run',
      v: 2,
      run_id: 'run-cf-1',
      type: 'run.stage',
      stage: 'controls_first',
      state: 'failed',
      engine: 'autodock-gpu',
      counts: { done: 2, total: 3 },
      controls_passed: false,
      failed_controls: ['pos_ctrl'],
      roc_auc: 0.35,
    };
    const failed = parseEvent(failedRaw);
    expect(failed).toEqual(failedRaw);

    const doneRaw = {
      seq: 12,
      run_id: 'run-cf-1',
      type: 'run.stage',
      stage: 'controls_first',
      state: 'done',
      engine: 'gnina',
      counts: { done: 3, total: 3 },
      controls_passed: true,
      failed_controls: [],
      roc_auc: 0.94,
    };
    const done = parseEvent(doneRaw);
    expect(done).toEqual(doneRaw);
  });
});
