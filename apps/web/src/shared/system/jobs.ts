// Following a job to its end (API_CONTRACT 4.15) and the Doctor run (4.14), for the screens that start one: a
// self-test, a limits probe, a repair, a clean-up, the Doctor. `GET /api/jobs/{id}` is the truth and is polled; the
// event stream only brings the Doctor's rows in as each check finishes ("rows appear as checks finish", 7.2).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppError, api, asAppError, doctorReportQuery, jobQuery, keys, openStream, toAppError, unwrap, type StreamHandle } from '../api';
import { copy } from '../messages';
import { normalizeDoctor } from './tolerant';
import type { DoctorReport, DoctorRow, JobRef, SystemJob } from './types';

export type JobStatus = 'idle' | 'starting' | 'running' | 'finished' | 'failed' | 'cancelled';

const POLL_MS = 800;

/** Polls that may fail one after another (the network, a 5xx) before the job is given up on: it runs on the server, and a blip is not its end. */
export const GIVE_UP_AFTER_FAILED_POLLS = 10;

function terminal(status: SystemJob['status'] | undefined): boolean {
  return status === 'finished' || status === 'failed' || status === 'cancelled';
}

/** The server answered that it has no such job (404), or that this browser may not ask (401, 403): asking again changes nothing. */
function definitive(error: unknown): boolean {
  return error instanceof AppError && (error.status === 404 || error.status === 401 || error.status === 403);
}

/** Whether the polling of a job has failed for good: a definitive answer, or too many failures in a row. */
function givenUp(error: unknown, failedPolls: number): boolean {
  return error !== null && error !== undefined && (definitive(error) || failedPolls >= GIVE_UP_AFTER_FAILED_POLLS);
}

/** What the person is told when the polling of a job failed for good. A 404 means the server restarted under it; a long silence means contact was lost. */
function lostJob(error: unknown): AppError {
  const cause = asAppError(error);
  if (cause.status === 401 || cause.status === 403) return cause;
  if (cause.status === 404) {
    return new AppError({ code: 'E_JOB_GONE', status: 404, title: copy('errors.E_JOB_GONE.title'), cause: copy('errors.E_JOB_GONE.cause'), effect: copy('errors.E_JOB_GONE.effect'), todo: copy('errors.E_JOB_GONE.todo'), raw: cause.title });
  }
  return new AppError({
    code: 'E_JOB_LOST',
    status: cause.status,
    title: copy('errors.E_JOB_LOST.title'),
    cause: copy('errors.E_JOB_LOST.cause', { count: GIVE_UP_AFTER_FAILED_POLLS }),
    effect: copy('errors.E_JOB_LOST.effect'),
    todo: copy('errors.E_JOB_LOST.todo'),
    raw: cause.title,
  });
}

export interface JobRun {
  start: (create: () => Promise<JobRef>) => void;
  status: JobStatus;
  job: SystemJob | null;
  error: AppError | null;
  reset: () => void;
}

/** Starts a job and follows it until it finishes; `onSettled` fires once with the last document of the job. */
export function useJobRun(onSettled?: (job: SystemJob | null, error: AppError | null) => void): JobRun {
  const [jobId, setJobId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const settled = useRef(false);
  const callback = useRef(onSettled);
  callback.current = onSettled;

  const query = useQuery({
    ...jobQuery(jobId ?? ''),
    enabled: jobId !== null,
    // The poll repeats by itself every 0.8 s, so a failed one is not retried on top of that; it stops at the job's end or when it has failed for good.
    retry: false,
    refetchInterval: (q) => (terminal(q.state.data?.status) || givenUp(q.state.error, q.state.errorUpdateCount) ? false : POLL_MS),
  });
  const job = jobId !== null ? (query.data ?? null) : null;
  // An error of the poll is not the job's end by itself (a blip, a restart that the next poll sees past), but a 404 or a long silence is.
  const gaveUp = jobId !== null && !terminal(job?.status) && givenUp(query.error, query.errorUpdateCount);
  const lost = useMemo(() => (gaveUp ? lostJob(query.error) : null), [gaveUp, query.error]);

  const start = useCallback((create: () => Promise<JobRef>) => {
    settled.current = false;
    setError(null);
    setJobId(null);
    setStarting(true);
    create()
      .then((ref) => setJobId(ref.job_id))
      .catch((e: unknown) => {
        const err = asAppError(e);
        setError(err);
        if (!settled.current) {
          settled.current = true;
          callback.current?.(null, err);
        }
      })
      .finally(() => setStarting(false));
  }, []);

  useEffect(() => {
    if (job && terminal(job.status) && !settled.current) {
      settled.current = true;
      callback.current?.(job, null);
    }
  }, [job]);

  // A job that cannot be followed any more ends here, once: with the last document of it that was read, and the reason.
  useEffect(() => {
    if (lost && !settled.current) {
      settled.current = true;
      callback.current?.(job, lost);
    }
  }, [lost, job]);

  const reset = useCallback(() => {
    settled.current = false;
    setJobId(null);
    setError(null);
    setStarting(false);
  }, []);

  const failure = error ?? lost;
  let status: JobStatus = 'idle';
  if (starting) status = 'starting';
  else if (failure) status = 'failed';
  else if (jobId !== null) status = job && terminal(job.status) ? (job.status as JobStatus) : 'running';
  return { start, status, job, error: failure, reset };
}

/**
 * Why a job did not finish, as an error of four parts, or `null` while nothing went wrong (not started, running, finished). `JobRun.error` is only for a job that could not be
 * started or followed (the server no longer has it, contact was lost); a job that failed on the server is a document with `status: 'failed'` and the error the server wrote on
 * it, and one that was stopped says that it did not finish, in the words of a failure. `what` names the job in those words ("The removal of AutoDock-GPU"). A dialog that
 * closes when its job ends must not close for any of these: the person has to read why.
 */
export function jobFailure(run: Pick<JobRun, 'error' | 'job'>, what: string): AppError | null {
  if (run.error) return run.error;
  const job = run.job;
  if (!job || (job.status !== 'failed' && job.status !== 'cancelled')) return null;
  if (job.error) return toAppError(500, { error: job.error });
  return new AppError({ code: 'E_JOB_FAILED', status: 0, title: copy('errors.E_JOB_FAILED.title', { title: what }), effect: copy('errors.E_JOB_FAILED.effect'), todo: copy('errors.E_JOB_FAILED.todo') });
}

export interface DoctorRun {
  /** Runs every check; each row arrives as its check finishes. */
  run: (options?: { include_test_screen?: boolean; engines?: string[] }) => void;
  running: boolean;
  /** The rows so far while running, else the rows of the latest report. */
  rows: DoctorRow[];
  report: DoctorReport | null;
  /** True when no full check has been run yet (the server answers 404 with no report). */
  none: boolean;
  loading: boolean;
  error: AppError | null;
  refetch: () => void;
}

export function useDoctorRun(): DoctorRun {
  const queryClient = useQueryClient();
  const reportQuery = useQuery({ ...doctorReportQuery(), select: normalizeDoctor, retry: false });
  const [live, setLive] = useState<DoctorRow[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const stream = useRef<StreamHandle | null>(null);

  const finish = useCallback(() => {
    stream.current?.close();
    stream.current = null;
    void queryClient.invalidateQueries({ queryKey: keys.doctorReport() }).then(() => setLive(null));
  }, [queryClient]);

  const jobs = useJobRun((_job, err) => {
    if (err) setError(err);
    finish();
  });

  useEffect(() => () => stream.current?.close(), []);

  const run = useCallback(
    (options: { include_test_screen?: boolean; engines?: string[] } = {}) => {
      setError(null);
      setLive([]);
      jobs.start(async () => {
        const ref = unwrap(await api.POST('/api/doctor', { body: options }));
        stream.current?.close();
        stream.current = openStream({
          url: ref.events_url,
          scope: 'doctor',
          onEvents: (events) => {
            for (const event of events) {
              if (event.type !== 'doctor.step') continue;
              const row: DoctorRow = { id: event.id, group: event.group, status: event.status, title: event.title, detail: event.detail, fixes: event.fixes as DoctorRow['fixes'], smoke_test: null, preflight: null };
              setLive((rows) => [...(rows ?? []).filter((r) => r.id !== row.id), row]);
            }
          },
        });
        return ref;
      });
    },
    [jobs],
  );

  const missing = reportQuery.error instanceof AppError ? reportQuery.error.status === 404 : false;
  const report = reportQuery.data ?? null;
  const running = jobs.status === 'starting' || jobs.status === 'running';
  return {
    run,
    running,
    rows: running && live ? live : (report?.rows ?? []),
    report,
    none: missing && !running,
    loading: reportQuery.isPending && !missing,
    error: error ?? (reportQuery.error && !missing ? asAppError(reportQuery.error) : null),
    refetch: () => void reportQuery.refetch(),
  };
}
