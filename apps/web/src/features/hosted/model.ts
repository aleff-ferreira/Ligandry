// What the two hosted pages decide, with no React in it: which submissions are open, how a list is split for the operator (waiting, running, answered), how long a
// submission has waited, and what the cards of the operator's queue stand on.
import type { Submission, SubmissionFilter } from '../../shared/approval';
import { isOpen } from '../../shared/approval';

/** The filters of the person's own list. */
export const OWN_FILTERS: readonly Extract<SubmissionFilter, 'open' | 'all'>[] = ['open', 'all'];

/** How many submissions are open (waiting, approved, starting), from the counts the list came with. */
export function openCount(counts: Record<string, number> | undefined): number {
  return (counts?.pending ?? 0) + (counts?.approved ?? 0) + (counts?.starting ?? 0);
}

/** Whether anything in the list is still moving: the page asks again while it is. A started job is, until it is stopped or its page says otherwise, the operator's to watch. */
export function anyOpen(list: readonly Submission[] | undefined): boolean {
  return (list ?? []).some((s) => isOpen(s.state) || (s.state === 'started' && !s.stopped));
}

export interface OperatorSplit {
  /** Waiting for a decision, the oldest first: the order they would run in. */
  pending: Submission[];
  /** Running now, and approved ones about to. */
  running: Submission[];
  /** Everything that has an answer and is not running: newest first. */
  history: Submission[];
}

export function splitForOperator(list: readonly Submission[]): OperatorSplit {
  const byAge = (a: Submission, b: Submission) => Date.parse(a.created_at) - Date.parse(b.created_at);
  const pending = list.filter((s) => s.state === 'pending').sort(byAge);
  const running = list.filter((s) => (s.state === 'started' && !s.stopped) || s.state === 'approved' || s.state === 'starting').sort(byAge);
  const history = list.filter((s) => !pending.includes(s) && !running.includes(s)).sort((a, b) => Date.parse(b.decided_at ?? b.created_at) - Date.parse(a.decided_at ?? a.created_at));
  return { pending, running, history };
}

/** How long a submission has waited, in seconds, at `now` (never negative). */
export function waitedSeconds(submission: Submission, now: number = Date.now()): number {
  return Math.max(0, (now - Date.parse(submission.created_at)) / 1000);
}

/** The run or the study a started job became, as the route to open it; null while it has none. */
export function resultLink(submission: Submission): { to: '/screens/$id' | '/cabs/$studyId'; params: { id: string } | { studyId: string } } | null {
  if (submission.result?.run_id) return { to: '/screens/$id', params: { id: submission.result.run_id } };
  if (submission.result?.study_id) return { to: '/cabs/$studyId', params: { studyId: submission.result.study_id } };
  return null;
}

/** The submission that comes next after `index` in a list that may have shrunk: the card the keyboard stands on stays in range. */
export function clampIndex(index: number, length: number): number {
  return length <= 0 ? 0 : Math.min(Math.max(0, index), length - 1);
}
