// N005: what the Export page makes of an export document. The server's states of an export are building, ready and failed (a cancelled export ends failed
// with its sentence); a job can also be queued, running, finished, failed or cancelled (API_CONTRACT 1.5, 8.15). Whatever the page is told, it stops asking
// at every state that is not a live one, and it never shows a failure or a cancellation without the server's words.
import { describe, expect, it } from 'vitest';
import { BUILD_POLL_MS, bundleState } from './bundleState';

describe('bundleState: what an export document says', () => {
  it('is building for the states of a bundle that is being made, and for no document yet', () => {
    for (const status of ['building', 'queued', 'running', 'pending']) {
      expect(bundleState({ status }), status).toMatchObject({ state: 'building', pollMs: BUILD_POLL_MS });
    }
    expect(bundleState(undefined)).toMatchObject({ state: 'building', pollMs: BUILD_POLL_MS });
    expect(bundleState({})).toMatchObject({ state: 'building', pollMs: BUILD_POLL_MS });
  });

  it('is ready, and stops asking, for ready, finished and done, and when the server says it is ready', () => {
    for (const status of ['ready', 'finished', 'done']) {
      expect(bundleState({ status }), status).toMatchObject({ state: 'ready', pollMs: false, words: null });
    }
    expect(bundleState({ status: 'building', ready: true })).toMatchObject({ state: 'ready', pollMs: false });
  });

  it('is failed, and stops asking, for failed with the server\'s own words', () => {
    expect(bundleState({ status: 'failed', error: 'No space left on the device.' })).toEqual({ state: 'failed', status: 'failed', cancelled: false, words: 'No space left on the device.', pollMs: false });
  });

  it('is cancelled, and stops asking, for a cancelled export: its words are the server\'s, else the job\'s, else the page\'s own', () => {
    const server = bundleState({ status: 'cancelled', error: 'The export was cancelled before the file was finished; no file was kept.' });
    expect(server).toMatchObject({ state: 'failed', cancelled: true, pollMs: false, words: 'The export was cancelled before the file was finished; no file was kept.' });
    const job = bundleState({ status: 'canceled', job: { status: 'cancelled', error: { title: 'The job was cancelled.' } } });
    expect(job).toMatchObject({ state: 'failed', cancelled: true, pollMs: false, words: 'The job was cancelled.' });
    const none = bundleState({ status: 'cancelled' });
    expect(none).toMatchObject({ state: 'failed', cancelled: true, pollMs: false });
    expect(none.words).toBe('The export was cancelled before the file was finished; no file was kept.');
  });

  it('takes a row still building whose job has ended without a file as a failure, with the job\'s words', () => {
    expect(bundleState({ status: 'building', job: { status: 'failed', error: { title: 'The export stopped.' } } })).toMatchObject({ state: 'failed', cancelled: false, pollMs: false, words: 'The export stopped.' });
    expect(bundleState({ status: 'building', job: { status: 'cancelled', error: null } })).toMatchObject({ state: 'failed', cancelled: true, pollMs: false });
    expect(bundleState({ status: 'building', job: { status: 'running', error: null } })).toMatchObject({ state: 'building', pollMs: BUILD_POLL_MS });
  });

  it('stops asking for a state it does not know, and says which one it is', () => {
    expect(bundleState({ status: 'archived' })).toEqual({ state: 'unknown', status: 'archived', cancelled: false, words: null, pollMs: false });
  });
});
