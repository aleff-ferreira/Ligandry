// What the pages say about a submission: the shape and word of each state (a stopped job is Stopped, never a failure), the kinds, and the 202 that holds a request.
import { describe, expect, it } from 'vitest';
import { isAwaitingApproval, isOpen, submissionKindWord, submissionStatus, SUBMISSION_STATES } from '.';

describe('submissionStatus', () => {
  it('has a word and a shape for every state', () => {
    const seen = SUBMISSION_STATES.map((s) => [s, submissionStatus(s)] as const);
    expect(seen.map(([, v]) => v.word)).toEqual(['Waiting for approval', 'Approved', 'Starting', 'Running', 'Finished', 'Not approved', 'Cancelled', 'Failed']);
    expect(submissionStatus('finished', false, 'failed').kind).toBe('failure');
    expect(submissionStatus('finished', false, 'interrupted').word).toBe('Interrupted');
    expect(submissionStatus('finished', true, 'failed').word).toBe('Stopped');
    expect(submissionStatus('finished', false, 'removed').kind).toBe('info');
    expect(submissionStatus('failed').kind).toBe('failure');
    expect(submissionStatus('rejected').kind).toBe('stopped');
    expect(submissionStatus('pending').kind).toBe('waiting');
  });

  it('calls a started job that was stopped Stopped, and never a failure', () => {
    expect(submissionStatus('started', true)).toEqual({ kind: 'stopped', word: 'Stopped' });
    expect(submissionStatus('started', false).kind).toBe('running');
    expect(submissionStatus('failed', true).kind).toBe('failure');
  });

  it('shows a state it does not know as the server wrote it', () => {
    expect(submissionStatus('on_hold')).toEqual({ kind: 'info', word: 'on_hold' });
  });
});

describe('the kinds', () => {
  it('names each kind of job in words', () => {
    expect(['screen', 'cabs.flex', 'cabs.peptide', 'cabs.dock', 'example'].map(submissionKindWord)).toEqual(['Screen', 'Protein flexibility', 'Peptide model', 'Peptide docking', 'Example screen']);
    expect(submissionKindWord('mystery')).toBe('mystery');
  });
});

describe('isAwaitingApproval', () => {
  const submission = { id: 'a1', kind: 'screen', title: 't', summary: '', state: 'pending' };
  it('knows the 202 of a held request', () => {
    expect(isAwaitingApproval({ code: 'AWAITING_APPROVAL', submission })).toBe(true);
  });
  it('does not take a run, a study or a malformed answer for it', () => {
    expect(isAwaitingApproval({ id: 'run-1', status: 'queued' })).toBe(false);
    expect(isAwaitingApproval({ code: 'AWAITING_APPROVAL' })).toBe(false);
    expect(isAwaitingApproval({ code: 'AWAITING_APPROVAL', submission: {} })).toBe(false);
    expect(isAwaitingApproval(null)).toBe(false);
    expect(isAwaitingApproval('AWAITING_APPROVAL')).toBe(false);
  });
});

describe('isOpen', () => {
  it('is true while a submission waits or is about to run, and false once it has an end', () => {
    expect(['pending', 'approved', 'starting'].every((s) => isOpen(s as never))).toBe(true);
    expect(['started', 'rejected', 'cancelled', 'failed'].some((s) => isOpen(s as never))).toBe(false);
  });
});
