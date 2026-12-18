// The submissions of the hosted workstation (the gateway's documents, not the native API's: they are not in the generated contract). A job that starts a
// computation (a screen, a CABS-flex study) is held as a submission until the operator approves it; the answer to that request is then HTTP 202 with the
// submission instead of the job. A staff account is never held.
import type { JobEstimateDoc } from '../api';

export type SubmissionState = 'pending' | 'approved' | 'starting' | 'started' | 'finished' | 'rejected' | 'cancelled' | 'failed';
export type SubmissionKind = 'screen' | 'cabs.flex' | 'cabs.peptide' | 'cabs.dock' | 'example';

export const SUBMISSION_STATES: readonly SubmissionState[] = ['pending', 'approved', 'starting', 'started', 'finished', 'rejected', 'cancelled', 'failed'];

export interface Submission {
  id: string;
  kind: SubmissionKind;
  title: string;
  summary: string;
  state: SubmissionState;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  note: string | null;
  /** When the job began to run; null until then. */
  started_at?: string | null;
  /** The gateway stopped a started job by hand or at its time limit: it did not fail, and it is told apart from a job that did. */
  stopped?: boolean;
  owner?: { id: number; username: string };
  estimate: JobEstimateDoc | null;
  placement?: string;
  result: { run_id?: string; study_id?: string; screen_id?: string; outcome?: string } | null;
  error: { code: string; title: string; cause: string | null } | null;
  limits: { deadline_seconds: number | null } | null;
  queue: { position: number; ahead_seconds: number } | null;
}

/** Where the list of submissions may be asked for: one state, the ones still open, or all of them. */
export type SubmissionFilter = SubmissionState | 'open' | 'all';

export interface AwaitingApproval {
  code: 'AWAITING_APPROVAL';
  submission: Submission;
}

/** The 202 of a held request: `POST /api/runs` and `POST /api/cabs/studies` answer it in place of the job when the operator has to approve first. */
export function isAwaitingApproval(value: unknown): value is AwaitingApproval {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { code?: unknown; submission?: unknown };
  return v.code === 'AWAITING_APPROVAL' && typeof v.submission === 'object' && v.submission !== null && typeof (v.submission as { id?: unknown }).id === 'string';
}

/** A submission that is still waiting, or approved and not yet running: the person's list follows these until they settle. */
export function isOpen(state: SubmissionState): boolean {
  return state === 'pending' || state === 'approved' || state === 'starting';
}
