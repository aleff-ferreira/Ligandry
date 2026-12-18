// What the pages say about the state of a submission: a shape and a word, never colour alone. Rejected and cancelled are decisions, not faults, so they are
// stopped, not failed; only a job that was approved and then could not start or run is a failure.
// @copy-sections: results.approval
import { copy } from '../messages';
import type { StateKind } from '../ui';
import type { SubmissionKind, SubmissionState } from './types';

export interface SubmissionStatusView {
  kind: StateKind;
  word: string;
}

/** What a submission is called: a started job that was stopped is Stopped (a decision, never a failure), whatever else its state says. */
export function submissionStatus(state: SubmissionState | string, stopped = false, outcome?: string): SubmissionStatusView {
  if ((state === 'started' || state === 'finished') && (stopped || outcome === 'stopped' || outcome === 'cancelled')) return { kind: 'stopped', word: copy('results.approval.state.stopped') };
  switch (state) {
    case 'pending':
      return { kind: 'waiting', word: copy('results.approval.state.pending') };
    case 'approved':
      return { kind: 'ok', word: copy('results.approval.state.approved') };
    case 'starting':
      return { kind: 'running', word: copy('results.approval.state.starting') };
    case 'started':
      return { kind: 'running', word: copy('results.approval.state.started') };
    case 'finished':
      if (outcome === 'failed') return { kind: 'failure', word: copy('results.approval.state.failed') };
      if (outcome === 'interrupted') return { kind: 'failure', word: copy('results.approval.state.interrupted') };
      if (outcome === 'removed') return { kind: 'info', word: copy('results.approval.state.removed') };
      return { kind: 'ok', word: copy('results.approval.state.finished') };
    case 'rejected':
      return { kind: 'stopped', word: copy('results.approval.state.rejected') };
    case 'cancelled':
      return { kind: 'stopped', word: copy('results.approval.state.cancelled') };
    case 'failed':
      return { kind: 'failure', word: copy('results.approval.state.failed') };
    default:
      // A state this interface does not know is shown as the server wrote it, never as one it does know.
      return { kind: 'info', word: String(state) };
  }
}

export function submissionKindWord(kind: SubmissionKind | string): string {
  switch (kind) {
    case 'screen':
      return copy('results.approval.kind.screen');
    case 'cabs.flex':
      return copy('results.approval.kind.cabs_flex');
    case 'cabs.peptide':
      return copy('results.approval.kind.cabs_peptide');
    case 'cabs.dock':
      return copy('results.approval.kind.cabs_dock');
    case 'example':
      return copy('results.approval.kind.example');
    default:
      return String(kind);
  }
}
