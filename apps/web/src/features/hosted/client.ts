// The hosted workstation's own endpoints, which the gateway serves and the native API does not (so they are not in the generated contract): who is signed in, the
// person's submissions, and the operator's overview, queue and decisions. Plain JSON requests with the error mapping of the typed client. A local program answers
// none of these (404), and the pages read that as "this is not the hosted workstation".
import { queryOptions } from '@tanstack/react-query';
import { AppError, keys, requestJson, STALE } from '../../shared/api';
import type { Submission, SubmissionFilter } from '../../shared/approval';

export interface HostedSession {
  account: number;
  username: string;
  operator: boolean;
  placement?: boolean;
  approval: boolean;
}

export interface SubmissionList {
  submissions: Submission[];
  /** How many submissions are in each state, whatever the filter. */
  counts: Record<string, number>;
}

export interface OperatorOverview {
  hardware: {
    gpu: { name: string; memory_total_mib: number; memory_used_mib: number; utilization_percent: number } | null;
    cpu: { threads: number; load_1m: number; load_percent: number };
    memory: { total_mib: number; available_mib: number };
    disk: { free_gib: number };
  };
  queue: { pending: number; approved: number; started: number; pending_seconds: number };
  accounts: { active: number; limit: number };
}

/** How often the pages ask again while something is moving: a tester waiting for an answer, an operator watching a queue. */
export const SUBMISSIONS_POLL_MS = 4_000;
export const OPERATOR_POLL_MS = 5_000;

/** The server has no such endpoint (404): this is a local program, not the hosted workstation. */
export const isNotHosted = (error: unknown): boolean => error instanceof AppError && error.status === 404;

export const hostedSessionQuery = () =>
  queryOptions({
    queryKey: keys.hostedSession(),
    queryFn: async () => (await requestJson<HostedSession>('GET', '/api/hosted/session')).data,
    staleTime: STALE.system,
    retry: false,
  });

export const submissionsQuery = (state: SubmissionFilter = 'all') =>
  queryOptions({
    queryKey: keys.submissions(state),
    queryFn: async () => (await requestJson<SubmissionList>('GET', `/api/submissions?state=${encodeURIComponent(state)}`)).data,
    staleTime: STALE.live,
  });

export const operatorOverviewQuery = () =>
  queryOptions({
    queryKey: keys.operatorOverview(),
    queryFn: async () => (await requestJson<OperatorOverview>('GET', '/api/operator/overview')).data,
    staleTime: STALE.live,
  });

export const operatorSubmissionsQuery = (state: SubmissionFilter = 'all', limit = 200) =>
  queryOptions({
    queryKey: keys.operatorSubmissions(`${state}:${limit}`),
    queryFn: async () => (await requestJson<SubmissionList>('GET', `/api/operator/submissions?state=${encodeURIComponent(state)}&limit=${limit}`)).data,
    staleTime: STALE.live,
  });

export async function cancelSubmission(id: string): Promise<Submission> {
  return (await requestJson<Submission>('POST', `/api/submissions/${encodeURIComponent(id)}/cancel`)).data;
}

/** The shortest time limit the gateway takes, in seconds. A limit shorter than a minute is not a limit a job can be started under. */
export const MIN_DEADLINE_SECONDS = 60;

/** A time limit typed in minutes, as the seconds the gateway takes; null (no limit) for nothing typed and for anything that is not a limit. */
export function deadlineSeconds(minutes: number | null): number | null {
  if (minutes === null || !Number.isFinite(minutes)) return null;
  const seconds = Math.round(minutes * 60);
  return seconds >= MIN_DEADLINE_SECONDS ? seconds : null;
}

export async function approveSubmission(id: string, answer: { note?: string; minutes?: number | null; target?: string }): Promise<Submission> {
  const seconds = deadlineSeconds(answer.minutes ?? null);
  const body: { note?: string; deadline_seconds?: number; target?: string } = {};
  if (answer.target && answer.target !== 'auto') body.target = answer.target;
  if (answer.note?.trim()) body.note = answer.note.trim();
  if (seconds !== null) body.deadline_seconds = seconds;
  return (await requestJson<Submission>('POST', `/api/operator/submissions/${encodeURIComponent(id)}/approve`, body)).data;
}

export async function rejectSubmission(id: string, note?: string): Promise<Submission> {
  return (await requestJson<Submission>('POST', `/api/operator/submissions/${encodeURIComponent(id)}/reject`, note?.trim() ? { note: note.trim() } : {})).data;
}

export async function stopSubmission(id: string): Promise<Submission> {
  return (await requestJson<Submission>('POST', `/api/operator/submissions/${encodeURIComponent(id)}/stop`, {})).data;
}
