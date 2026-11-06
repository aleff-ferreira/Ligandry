// Following a job to its end (API_CONTRACT 4.15) and the Doctor run (4.14), for the screens that start one: a
// self-test, a limits probe, a repair, a clean-up, the Doctor. `GET /api/jobs/{id}` is the truth and is polled; the
// event stream only brings the Doctor's rows in as each check finishes ("rows appear as checks finish", 7.2).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppError, api, asAppError, doctorReportQuery, jobQuery, keys, openStream, unwrap, type StreamHandle } from '../api';
import { normalizeDoctor } from './tolerant';
import type { DoctorReport, DoctorRow, JobRef, SystemJob } from './types';

export type JobStatus = 'idle' | 'starting' | 'running' | 'finished' | 'failed' | 'cancelled';

const POLL_MS = 800;

function terminal(status: SystemJob['status'] | undefined): boolean {
  return status === 'finished' || status === 'failed' || status === 'cancelled';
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
    refetchInterval: (q) => (terminal(q.state.data?.status) ? false : POLL_MS),
  });
  const job = jobId !== null ? (query.data ?? null) : null;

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

  const reset = useCallback(() => {
    settled.current = false;
    setJobId(null);
    setError(null);
    setStarting(false);
  }, []);

  let status: JobStatus = 'idle';
  if (starting) status = 'starting';
  else if (error) status = 'failed';
  else if (jobId !== null) status = job && terminal(job.status) ? (job.status as JobStatus) : 'running';
  return { start, status, job, error, reset };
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
