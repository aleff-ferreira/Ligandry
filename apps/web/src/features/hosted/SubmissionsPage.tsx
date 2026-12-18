// MY SUBMISSIONS (`/submissions`, hosted only): the jobs this account sent for the operator's approval, and what became of each. A job that waits shows where it is in
// the queue and what is ahead of it; one that was approved links to its run or study; one that was not says why in the operator's words; one that failed says so in
// the server's. The list follows what is open every few seconds and is left alone once everything has settled.
// @copy-sections: results.submissions results.approval
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { asAppError, keys } from '../../shared/api';
import { placementLabel, submissionKindWord, submissionStatus, type Submission, type SubmissionFilter } from '../../shared/approval';
import { EstimateCard, EstimateStrip } from '../../shared/estimate';
import { formatAbsolute, formatCount, formatDuration, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, buttonLinkClass, EmptyState, ErrorPanel, Legend, SegmentedControl, Skeleton, StatusPill, Tag, useToast } from '../../shared/ui';
import { cancelSubmission, hostedSessionQuery, isNotHosted, submissionsQuery, SUBMISSIONS_POLL_MS } from './client';
import { anyOpen, openCount, resultLink } from './model';

function SubmissionCard({ submission, onCancel, cancelling }: { submission: Submission; onCancel: () => void; cancelling: boolean }) {
  const status = submissionStatus(submission.state, submission.stopped, submission.result?.outcome);
  const [details, setDetails] = useState(false);
  const link = resultLink(submission);
  const decided = submission.decided_at ? formatRelative(submission.decided_at) : null;
  return (
    <li className="panel space-y-3 p-4 sm:p-5" data-submission={submission.id} data-submission-state={submission.state} data-stopped={submission.stopped || undefined}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="min-w-0 text-base font-[600] text-ink">{submission.title}</h2>
            <StatusPill kind={status.kind} word={status.word} />
            {submission.placement && submission.state !== 'pending' && submission.state !== 'rejected' && submission.state !== 'cancelled' && (submission.kind === 'screen' || submission.kind === 'example') ? (
              <Tag>{placementLabel(submission.placement)}</Tag>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
            <Tag>{submissionKindWord(submission.kind)}</Tag>
            <span title={formatAbsolute(submission.created_at)}>{copy('results.submissions.sent', { when: formatRelative(submission.created_at) })}</span>
            {decided && submission.decided_by ? <span title={submission.decided_at ? formatAbsolute(submission.decided_at) : undefined}>{copy('results.submissions.answered', { when: decided, who: submission.decided_by })}</span> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {submission.state === 'pending' ? (
            <Button size="sm" variant="danger" loading={cancelling} onClick={onCancel} data-submission-cancel="">
              {copy('results.submissions.cancel')}
            </Button>
          ) : null}
          {submission.result?.screen_id ? (
            <a className="text-sm underline underline-offset-4" data-submission-open="" href={'/ligandry/triagens/' + encodeURIComponent(submission.result.screen_id) + '/'}>
              {copy('results.approval.placement.example')}
            </a>
          ) : null}
          {link ? (
            <Link to={link.to as never} params={link.params as never} className={buttonLinkClass('primary', 'sm')} data-variant="primary" data-submission-open="">
              {submission.result?.run_id ? copy('results.submissions.open_run') : copy('results.submissions.open_study')}
            </Link>
          ) : null}
        </div>
      </div>

      {submission.summary ? <p className="text-sm text-ink-2">{submission.summary}</p> : null}

      {submission.state === 'pending' && submission.queue ? (
        <p className="rounded-2 border border-line bg-surface-2 px-3 py-2 text-sm text-ink-2" data-submission-queue={submission.queue.position}>
          {submission.queue.position <= 1
            ? submission.queue.ahead_seconds < 1
              ? copy('results.submissions.queue_free')
              : copy('results.submissions.queue_first', { wait: formatDuration(submission.queue.ahead_seconds) })
            : copy('results.submissions.queue', { count: submission.queue.position - 1, position: formatCount(submission.queue.position), ahead: formatCount(submission.queue.position - 1), wait: formatDuration(submission.queue.ahead_seconds) })}
        </p>
      ) : null}

      {submission.note ? (
        <blockquote className="border-l-2 border-line-2 pl-3 text-sm text-ink-2" data-submission-note="">
          <span className="legend block">{copy('results.submissions.note')}</span>
          {submission.note}
        </blockquote>
      ) : null}

      {submission.state === 'failed' && submission.error ? (
        <div className="rounded-2 border border-line-2 bg-surface-2 px-3 py-2 text-sm" data-submission-error={submission.error.code} role="status">
          <p className="font-[500] text-ink">{submission.error.title}</p>
          {submission.error.cause ? <p className="mt-0.5 whitespace-pre-line text-ink-2">{submission.error.cause}</p> : null}
        </div>
      ) : null}
      {submission.stopped ? <p className="text-sm text-ink-2">{copy('results.submissions.stopped_note')}</p> : null}

      {submission.estimate ? (
        <div className="space-y-2">
          <EstimateStrip estimate={submission.estimate} />
          <button type="button" className="text-sm text-ink-2 underline underline-offset-4 hover:text-ink" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
            {details ? copy('results.submissions.hide_details') : copy('results.submissions.show_details')}
          </button>
          {details ? <EstimateCard estimate={submission.estimate} queue={submission.state === 'pending' ? submission.queue : null} /> : null}
        </div>
      ) : null}
    </li>
  );
}

export function SubmissionsPage() {
  useBreadcrumb([{ label: copy('results.submissions.title') }]);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [filter, setFilter] = useState<Extract<SubmissionFilter, 'open' | 'all'>>('all');
  const session = useQuery(hostedSessionQuery());
  const hosted = session.isSuccess;
  const list = useQuery({ ...submissionsQuery(filter), enabled: hosted, refetchInterval: (q) => (anyOpen((q.state.data as { submissions?: Submission[] } | undefined)?.submissions) ? SUBMISSIONS_POLL_MS : false) });
  const cancel = useMutation({
    mutationFn: async (id: string) => cancelSubmission(id),
    onSuccess: () => {
      toast(copy('results.submissions.cancelled'));
      void queryClient.invalidateQueries({ queryKey: [...keys.all, 'hosted'] });
    },
  });
  const counts = list.data?.counts;
  const frame = (children: React.ReactNode) => (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-submissions-page="">
      <span className="sr-only">SUBMISSIONS</span>
      {children}
    </div>
  );
  if (session.isPending) return frame(<Skeleton lines={4} label={copy('ui.state.loading')} />);
  if (isNotHosted(session.error)) return frame(<EmptyState sentence={copy('results.submissions.not_hosted')} action={<Link to="/">{copy('ui.action.back')}</Link>} />);
  if (session.error) return frame(<ErrorPanel error={asAppError(session.error)} />);
  const rows = list.data?.submissions ?? [];
  return frame(
    <>
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="space-y-1">
          <Legend as="p">{copy('results.submissions.legend')}</Legend>
          <h1 className="page-title">{copy('results.submissions.title')}</h1>
          <p className="max-w-[68ch] text-sm text-ink-2">{copy('results.submissions.lead')}</p>
        </div>
        <SegmentedControl
          label={copy('results.submissions.filter')}
          value={filter}
          onChange={(v) => setFilter(v as 'open' | 'all')}
          options={[
            { value: 'open', label: copy('results.submissions.filter_open', { count: formatCount(openCount(counts)) }) },
            { value: 'all', label: copy('results.submissions.filter_all') },
          ]}
        />
      </header>
      {cancel.error ? <ErrorPanel error={asAppError(cancel.error)} /> : null}
      {list.isPending ? (
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      ) : list.error ? (
        <ErrorPanel
          error={asAppError(list.error)}
          actions={
            <Button size="sm" onClick={() => void list.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        <EmptyState
          sentence={filter === 'open' ? copy('results.submissions.empty_open') : copy('results.submissions.empty')}
          action={
            filter === 'open' && (counts ? Object.values(counts).some((n) => n > 0) : false) ? (
              <Button onClick={() => setFilter('all')}>{copy('results.submissions.show_all')}</Button>
            ) : (
              <Link to="/screens/new" className={buttonLinkClass()} data-variant="primary">
                {copy('results.submissions.start')}
              </Link>
            )
          }
        />
      ) : (
        <ul className="grid gap-3" data-submissions-list="">
          {rows.map((s) => (
            <SubmissionCard key={s.id} submission={s} cancelling={cancel.isPending && cancel.variables === s.id} onCancel={() => cancel.mutate(s.id)} />
          ))}
        </ul>
      )}
    </>,
  );
}
