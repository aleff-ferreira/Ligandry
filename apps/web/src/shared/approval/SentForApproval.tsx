// The page of a request that was held (HTTP 202 `AWAITING_APPROVAL`): not a toast, because nothing has started and the person needs to know what happens next,
// what the job would take and where to look for the answer. It shows the submission's id, the estimate the operator will read, and the way to the person's own submissions.
// @copy-sections: results.approval
import { Link } from '@tanstack/react-router';
import { Hourglass } from 'lucide-react';
import { EstimateCard } from '../estimate';
import { formatAbsolute } from '../lib';
import { copy } from '../messages';
import { Button, ContourField, CopyField, Legend, SpectrumRule, StatusPill } from '../ui';
import { submissionKindWord, submissionStatus } from './state';
import type { Submission } from './types';

export interface SentForApprovalProps {
  submission: Submission;
  /** Returns to what the person was doing (the form, the review). Absent: no such button. */
  onBack?: () => void;
  backLabel?: string;
}

export function SentForApproval({ submission, onBack, backLabel }: SentForApprovalProps) {
  const status = submissionStatus(submission.state, submission.stopped);
  return (
    <div className="space-y-4" data-sent-for-approval={submission.id}>
      <section aria-labelledby="sent-title" className="panel rise relative overflow-hidden p-6 md:p-8">
        <ContourField className="pointer-events-none absolute inset-y-0 right-0 h-full w-full text-ink-3 [mask-image:linear-gradient(to_left,black_0%,black_20%,transparent_70%)] md:w-[60%]" />
        <div className="relative max-w-[38rem]">
          <Legend as="p" className="mb-3 flex items-center gap-2">
            <Hourglass size={14} aria-hidden="true" />
            {copy('results.approval.label')}
          </Legend>
          <h1 id="sent-title" className="display-lg">
            {copy('results.approval.title')}
          </h1>
          <SpectrumRule className="mt-5 w-24" />
          <p className="mt-5 text-md text-ink-2">{copy('results.approval.lead')}</p>
          <dl className="mt-6 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
            <div className="space-y-1">
              <dt className="legend">{copy('results.approval.job')}</dt>
              <dd className="text-ink">
                <span className="font-[500]">{submission.title}</span>
                <span className="block text-ink-2">{submissionKindWord(submission.kind)}</span>
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="legend">{copy('results.approval.status')}</dt>
              <dd>
                <StatusPill kind={status.kind} word={status.word} />
                <span className="mt-0.5 block text-ink-2">{copy('results.approval.sent_at', { when: formatAbsolute(submission.created_at) })}</span>
              </dd>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <dt className="legend">{copy('results.approval.id')}</dt>
              <dd>
                <CopyField what={copy('results.approval.id')} value={submission.id} />
              </dd>
            </div>
          </dl>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Link to={'/submissions' as never} className="no-underline" data-sent-link="submissions">
              <Button variant="primary">{copy('results.approval.see')}</Button>
            </Link>
            {onBack ? <Button onClick={onBack}>{backLabel ?? copy('results.approval.back')}</Button> : null}
          </div>
        </div>
      </section>

      {submission.estimate ? <EstimateCard estimate={submission.estimate} queue={submission.queue} emphasis="time" heading={copy('results.approval.estimate_heading')} /> : null}
      <p className="text-xs text-ink-3">{copy('results.approval.after')}</p>
    </div>
  );
}
