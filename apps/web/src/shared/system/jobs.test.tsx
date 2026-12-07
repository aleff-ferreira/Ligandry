// F236: following a job to its end. The poll is `GET /api/jobs/{id}`; jobs live in the server's memory, so after a restart the server answers 404 for a
// job it was running. A hook that reads only the job's own status says `running` for ever and polls every 0.8 s without end.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api } from '../api';
import { GIVE_UP_AFTER_FAILED_POLLS, jobFailure, useJobRun, type JobRun } from './jobs';

const ref = { job_id: 'job-1', events_url: '/api/jobs/job-1/events', kind: 'self_test', status: 'running' } as never;
const doc = (status: string) => ({ data: { job_id: 'job-1', kind: 'self_test', status, title: 'Self-test' }, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const notFound = () => new AppError({ code: 'E_NOT_FOUND', status: 404, title: "Unknown job 'job-1'." });
const offline = () => new AppError({ code: 'NETWORK', status: 0, title: 'Ligandry is not responding.' });

function mount(onSettled = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 10 } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  const rendered = renderHook(() => useJobRun(onSettled), { wrapper });
  return { ...rendered, onSettled };
}

/** Moves the clock, then lets what the last timer scheduled (TanStack Query hands its results over with a 0 ms timer) run. */
const advance = async (ms: number) => {
  await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
};

/** Starts the job and lets the first poll happen: the poll's timers exist only once React has rendered the job id. */
const begin = async (result: { current: JobRun }) => {
  act(() => result.current.start(async () => ref));
  await advance(0);
};

/** The job polls that were asked for. */
const polls = (get: { mock: { calls: unknown[][] } }) => get.mock.calls.filter((c) => c[0] === '/api/jobs/{id}').length;

describe('useJobRun (API_CONTRACT 4.15)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a job the server no longer knows ends as failed, with a message that says so, and the polling stops', async () => {
    const get = vi.spyOn(api, 'GET').mockRejectedValue(notFound());
    const { result, onSettled } = mount();
    await begin(result);
    expect(result.current.status).toBe('failed');
    expect(result.current.error?.code).toBe('E_JOB_GONE');
    expect(result.current.error?.title).toBe('Ligandry no longer has this job');
    expect(result.current.error?.cause_text).toMatch(/restarted/);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0]?.[0]).toBeNull();
    expect(onSettled.mock.calls[0]?.[1]).toBe(result.current.error);

    const asked = polls(get);
    await advance(20_000);
    expect(polls(get)).toBe(asked);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('a few failed polls are a blip of the network, not the end of a job that runs on the server', async () => {
    let failing = 3;
    let state = 'running';
    vi.spyOn(api, 'GET').mockImplementation((async () => {
      if (failing > 0) {
        failing -= 1;
        throw offline();
      }
      return doc(state);
    }) as never);
    const { result, onSettled } = mount();
    await begin(result);
    await advance(5_000);
    expect(result.current.status).toBe('running');
    expect(result.current.error).toBeNull();
    expect(onSettled).not.toHaveBeenCalled();

    state = 'finished';
    await advance(2_000);
    expect(result.current.status).toBe('finished');
    expect(result.current.error).toBeNull();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect((onSettled.mock.calls[0]?.[0] as { status: string }).status).toBe('finished');
    expect(onSettled.mock.calls[0]?.[1]).toBeNull();
  });

  it('a server that stays unreachable ends the job as failed, says the job may still be running, once, and the polling stops', async () => {
    const get = vi.spyOn(api, 'GET').mockRejectedValue(offline());
    const { result, onSettled } = mount();
    await begin(result);
    await advance(60_000);
    expect(result.current.status).toBe('failed');
    expect(result.current.error?.code).toBe('E_JOB_LOST');
    expect(result.current.error?.effect).toMatch(/may still be running/);
    expect(result.current.error?.raw).toBe('Ligandry is not responding.');
    expect(onSettled).toHaveBeenCalledTimes(1);
    const asked = polls(get);
    expect(asked).toBe(GIVE_UP_AFTER_FAILED_POLLS);
    await advance(30_000);
    expect(polls(get)).toBe(asked);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("a person who may not ask (401) gets the server's own answer, at once", async () => {
    const denied = new AppError({ code: 'NOT_SIGNED_IN', status: 401, title: 'This browser is not signed in.' });
    vi.spyOn(api, 'GET').mockRejectedValue(denied);
    const { result, onSettled } = mount();
    await begin(result);
    expect(result.current.status).toBe('failed');
    expect(result.current.error).toBe(denied);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('a job that finishes is settled as before, with no error', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue(doc('finished'));
    const { result, onSettled } = mount();
    await begin(result);
    expect(result.current.status).toBe('finished');
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0]?.[1]).toBeNull();
  });
});

// N061: a dialog that closes when its job ends has to know whether the job did not finish. The hook keeps a job that failed on the server as a document with
// `status: 'failed'` and an `error`; its own `error` is only for a job that could not be started or followed.
describe('jobFailure', () => {
  const failed = (over: Record<string, unknown> = {}) => ({ job_id: 'job-1', kind: 'component.remove', status: 'failed', error: null, ...over }) as never;
  const failure = (over: Record<string, unknown> = {}) => ({
    code: 'E_JOB_FAILED',
    severity: 'failure',
    title: 'Removing AutoDock-GPU did not finish.',
    cause: 'Permission denied: /home/me/.ligandry/engines/autodock-gpu',
    effect: 'Nothing was changed.',
    fixes: [{ id: 'retry', label: 'Try again', kind: 'retry' }],
    raw: null,
    subject: null,
    request_id: 'abcd1234',
    ...over,
  });

  it('is nothing while a job runs, before it starts, and after it finished', () => {
    expect(jobFailure({ error: null, job: null }, 'The removal of AutoDock-GPU')).toBeNull();
    expect(jobFailure({ error: null, job: failed({ status: 'running' }) }, 'The removal of AutoDock-GPU')).toBeNull();
    expect(jobFailure({ error: null, job: failed({ status: 'finished' }) }, 'The removal of AutoDock-GPU')).toBeNull();
  });

  it('is what the polling reports: a job that did not start, that the server no longer has, or that was lost', () => {
    const gone = new AppError({ code: 'E_JOB_GONE', status: 404, title: 'Ligandry no longer has this job' });
    expect(jobFailure({ error: gone, job: null }, 'The removal of AutoDock-GPU')).toBe(gone);
  });

  it('is the error the server wrote on a job that failed, with its four parts', () => {
    const error = jobFailure({ error: null, job: failed({ error: failure() }) }, 'The removal of AutoDock-GPU')!;
    expect(error).toBeInstanceOf(AppError);
    expect([error.code, error.title, error.cause_text, error.effect, error.todo]).toEqual(['E_JOB_FAILED', 'Removing AutoDock-GPU did not finish.', 'Permission denied: /home/me/.ligandry/engines/autodock-gpu', 'Nothing was changed.', 'Try again']);
  });

  it('says that the job did not finish, in the catalogue\'s words, for a job that failed with no error or was stopped', () => {
    for (const status of ['failed', 'cancelled']) {
      const error = jobFailure({ error: null, job: failed({ status }) }, 'The removal of AutoDock-GPU')!;
      expect(error.code).toBe('E_JOB_FAILED');
      expect(error.title).toBe('The removal of AutoDock-GPU did not finish');
      expect(error.effect).toBe('Nothing was changed.');
      expect(error.todo).toMatch(/^Try again/);
    }
  });
});
