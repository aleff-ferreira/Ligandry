// THE OPERATOR'S PAGE (`/operator`, hosted, operators only): what the workstation is doing, and the jobs that wait for a yes. The strip above the queue is the machine
// (the GPU and how much of its memory is taken, the processor, memory, disk, the accounts, how long the queue holds it). Each waiting job is a card that makes what it
// would take easy to read at a glance, with the stages and the warnings one click away; Approve (with an optional time limit) and Reject (with an optional note) answer
// it, and Stop ends a job that runs. The page follows the queue every few seconds and when it is looked at again; an answer shows at once and is checked after.
// @copy-sections: results.estimate results.operator results.submissions results.approval
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { asAppError, keys } from '../../shared/api';
import { ComputePlacement, placementLabel, usePlacement, submissionKindWord, submissionStatus, type Submission } from '../../shared/approval';
import { EstimateCard, EstimateStrip } from '../../shared/estimate';
import { formatBytes, formatCount, formatDecimal, formatDuration, formatMegabytes, formatPercent, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Banner, Button, Dialog, EmptyState, ErrorPanel, Kbd, Legend, MiniBar, parseNumberText, TextField, Skeleton, StatusPill, Tag, TextArea, useToast } from '../../shared/ui';
import { approveSubmission, hostedSessionQuery, isNotHosted, OPERATOR_POLL_MS, operatorOverviewQuery, operatorSubmissionsQuery, rejectSubmission, stopSubmission, type OperatorOverview, type SubmissionList } from './client';
import { clampIndex, resultLink, splitForOperator, waitedSeconds } from './model';

const KEY = operatorSubmissionsQuery('all', 200).queryKey;

function Tile({ legend, children, note, bar }: { legend: string; children: React.ReactNode; note?: React.ReactNode; bar?: number }) {
  return (
    <li className="panel space-y-1 p-3.5">
      <Legend as="p">{legend}</Legend>
      <p className="readout text-md text-ink">{children}</p>
      {bar !== undefined ? <MiniBar fraction={bar} className="!w-full" /> : null}
      {note ? <p className="text-xs text-ink-3">{note}</p> : null}
    </li>
  );
}

function Overview({ overview }: { overview: OperatorOverview }) {
  const { gpu, cpu, memory, disk } = overview.hardware;
  const used = memory.total_mib > 0 ? 1 - memory.available_mib / memory.total_mib : 0;
  return (
    <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" aria-label={copy('results.operator.overview')} data-operator-overview="">
      <Tile legend={copy('results.approval.placement.base')} bar={gpu ? gpu.memory_used_mib / Math.max(1, gpu.memory_total_mib) : 0} note={gpu ? copy('results.operator.gpu_load', { load: formatPercent(gpu.utilization_percent / 100), name: gpu.name }) : copy('results.operator.no_gpu')}>
        {gpu ? copy('results.operator.vram', { used: formatMegabytes(gpu.memory_used_mib), total: formatMegabytes(gpu.memory_total_mib) }) : copy('results.estimate.gpu_none')}
      </Tile>
      <Tile legend={copy('results.operator.cpu')} bar={cpu.load_percent / 100} note={copy('results.operator.cpu_note', { threads: formatCount(cpu.threads), load: formatDecimal(cpu.load_1m, 1) })}>
        {formatPercent(cpu.load_percent / 100, 1)}
      </Tile>
      <Tile legend={copy('results.operator.memory')} bar={used} note={copy('results.operator.memory_note', { total: formatMegabytes(memory.total_mib) })}>
        {copy('results.operator.free', { value: formatMegabytes(memory.available_mib) })}
      </Tile>
      <Tile legend={copy('results.operator.disk')}>{copy('results.operator.free', { value: formatBytes(disk.free_gib * 1024 ** 3) })}</Tile>
      <Tile legend={copy('results.operator.queue')} note={copy('results.operator.queue_note', { running: formatCount(overview.queue.started), approved: formatCount(overview.queue.approved) })}>
        {copy('results.operator.waiting', { count: overview.queue.pending, n: formatCount(overview.queue.pending), time: formatDuration(overview.queue.pending_seconds) })}
      </Tile>
      <Tile legend={copy('results.operator.accounts')} bar={overview.accounts.limit > 0 ? overview.accounts.active / overview.accounts.limit : 0}>
        {copy('results.operator.accounts_value', { active: formatCount(overview.accounts.active), limit: formatCount(overview.accounts.limit) })}
      </Tile>
    </ul>
  );
}

function ReviewCard({ submission, selected, onApprove, onReject, onSelect }: { submission: Submission; selected: boolean; onApprove: () => void; onReject: () => void; onSelect: () => void }) {
  const [details, setDetails] = useState(false);
  const waited = waitedSeconds(submission);
  return (
    <li
      className={`panel space-y-4 p-4 sm:p-5 ${selected ? 'outline outline-2 outline-offset-2 outline-[var(--focus)]' : ''}`}
      data-review-card={submission.id}
      data-selected={selected || undefined}
      aria-current={selected ? 'true' : undefined}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <Tag tone="strong">
              <span className="mono">@{submission.owner?.username ?? '?'}</span>
            </Tag>
            <Tag>{submissionKindWord(submission.kind)}</Tag>
            <span className="text-xs text-ink-3" title={submission.created_at}>
              {copy('results.operator.waited', { time: formatDuration(waited) })}
            </span>
          </div>
          <h2 className="text-lg font-[600] text-ink">{submission.title}</h2>
          {submission.summary ? <p className="text-sm text-ink-2">{submission.summary}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            onClick={() => {
              onSelect();
              onApprove();
            }}
            data-approve=""
          >
            {copy('results.operator.approve')}
            <Kbd keys="a" className="ml-1" />
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              onSelect();
              onReject();
            }}
            data-reject=""
          >
            {copy('results.operator.reject')}
            <Kbd keys="r" className="ml-1" />
          </Button>
        </div>
      </div>
      {submission.estimate ? <EstimateStrip estimate={submission.estimate} /> : <p className="text-sm text-ink-3">{copy('results.operator.no_estimate')}</p>}
      {submission.queue ? (
        <p className="text-sm text-ink-2" data-queue-ahead={submission.queue.position}>
          {submission.queue.position <= 1 ? copy('results.operator.ahead_none') : copy('results.operator.ahead', { count: submission.queue.position - 1, n: formatCount(submission.queue.position - 1), time: formatDuration(submission.queue.ahead_seconds) })}
        </p>
      ) : null}
      {submission.estimate?.warnings && submission.estimate.warnings.length > 0 ? (
        <Banner kind="heads_up" title={copy('results.estimate.warnings')}>
          <ul className="list-inside list-disc space-y-0.5">
            {submission.estimate.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Banner>
      ) : null}
      {submission.estimate ? (
        <div className="space-y-2">
          <button type="button" className="text-sm text-ink-2 underline underline-offset-4 hover:text-ink" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
            {details ? copy('results.operator.hide_details') : copy('results.operator.show_details')}
          </button>
          {details ? <EstimateCard estimate={submission.estimate} emphasis="resources" queue={submission.queue} showWarnings={false} /> : null}
        </div>
      ) : null}
    </li>
  );
}

type Dialogue = { kind: 'approve' | 'reject' | 'stop'; submission: Submission } | null;

export function OperatorPage() {
  useBreadcrumb([{ label: copy('results.operator.title') }]);
  const queryClient = useQueryClient();
  const toast = useToast();
  const session = useQuery(hostedSessionQuery());
  const allowed = session.data?.operator === true;
  const overview = useQuery({ ...operatorOverviewQuery(), enabled: allowed, refetchInterval: OPERATOR_POLL_MS, refetchOnWindowFocus: true });
  const list = useQuery({ ...operatorSubmissionsQuery('all', 200), enabled: allowed, refetchInterval: OPERATOR_POLL_MS, refetchOnWindowFocus: true });
  const split = useMemo(() => splitForOperator(list.data?.submissions ?? []), [list.data]);
  const [index, setIndex] = useState(0);
  const [dialog, setDialog] = useState<Dialogue>(null);
  const [note, setNote] = useState('');
  const [timeLimit, setTimeLimit] = useState('');
  const minutes = parseNumberText(timeLimit);
  const canPlace = allowed && session.data?.placement === true;
  const selected = dialog?.kind === 'approve' ? dialog.submission : null;
  const assigning = canPlace && (selected?.kind === 'example' || selected?.kind === 'screen');
  const engines = selected?.kind === 'example' ? ['autodock-gpu'] : (selected?.estimate?.stages ?? []).filter((s) => s.resource === 'gpu').map((s) => s.id);
  const controls = usePlacement(canPlace, assigning ? engines : [], 'next', selected?.kind === 'example');
  const limitError = selected && timeLimit.trim() !== '' && (minutes === null || !Number.isFinite(minutes) || minutes < 1 || minutes > 525600)
    ? copy('results.approval.placement.deadline') : undefined;
  const disabledReason = limitError ?? (assigning ? controls.reason : undefined);
  const current = split.pending[clampIndex(index, split.pending.length)];

  const refresh = useCallback(() => void queryClient.invalidateQueries({ queryKey: [...keys.all, 'hosted'] }), [queryClient]);
  // Keep the exact decision visible until the server confirms it. A stale pin or a lost
  // race must never look like an approval, clear the note or quietly change devices.
  const answer = useMutation({
    mutationFn: async (d: NonNullable<Dialogue>) => {
      if (d.kind === 'approve') return approveSubmission(d.submission.id, { note, minutes, target: assigning ? controls.choice.target : 'auto' });
      if (d.kind === 'reject') return rejectSubmission(d.submission.id, note);
      return stopSubmission(d.submission.id);
    },
    onSuccess: (doc, d) => {
      queryClient.setQueryData<SubmissionList>(KEY, (before) => before && ({ ...before, submissions: before.submissions.map((s) => (s.id === doc.id ? doc : s)) }));
      toast(d.kind === 'approve' ? copy('results.operator.approved', { title: d.submission.title }) : d.kind === 'reject' ? copy('results.operator.rejected', { title: d.submission.title }) : copy('results.operator.stopped', { title: d.submission.title }));
      if (assigning) controls.reset();
      setNote('');
      setTimeLimit('');
      setDialog(null);
    },
    onSettled: refresh,
  });

  const open = useCallback((kind: 'approve' | 'reject' | 'stop', submission: Submission) => {
    setNote('');
    setTimeLimit('');
    answer.reset();
    setDialog({ kind, submission });
  }, [answer]);

  // a approves, r rejects, j and k move between the waiting jobs: the page is a queue to be worked through from the keyboard.
  useEffect(() => {
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || dialog !== null || typing(e.target)) return;
      if (e.key === 'j') setIndex((i) => clampIndex(i + 1, split.pending.length));
      else if (e.key === 'k') setIndex((i) => clampIndex(i - 1, split.pending.length));
      else if (e.key === 'a' && current) open('approve', current);
      else if (e.key === 'r' && current) open('reject', current);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, dialog, open, split.pending.length]);

  const frame = (children: React.ReactNode) => (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-operator-page="">
      <span className="sr-only">OPERATOR</span>
      {children}
    </div>
  );
  if (session.isPending) return frame(<Skeleton lines={5} label={copy('ui.state.loading')} />);
  if (isNotHosted(session.error)) return frame(<EmptyState sentence={copy('results.submissions.not_hosted')} action={<Link to="/">{copy('ui.action.back')}</Link>} />);
  if (session.error) return frame(<ErrorPanel error={asAppError(session.error)} />);
  if (!allowed) return frame(<EmptyState sentence={copy('results.operator.not_operator')} action={<Link to={'/submissions' as never}>{copy('results.operator.to_submissions')}</Link>} />);

  const failure = answer.error ? asAppError(answer.error) : null;
  return frame(
    <>
      <header className="space-y-1">
        <Legend as="p">{copy('results.operator.legend')}</Legend>
        <h1 className="page-title">{copy('results.operator.title')}</h1>
        <p className="max-w-[72ch] text-sm text-ink-2">{copy('results.operator.lead')}</p>
      </header>

      {overview.data ? <Overview overview={overview.data} /> : overview.error ? <ErrorPanel error={asAppError(overview.error)} /> : <Skeleton lines={2} label={copy('ui.state.loading')} />}
      {canPlace && !assigning && split.pending.length === 0 ? <ComputePlacement controls={controls} next /> : null}

      <section className="space-y-3" aria-labelledby="operator-queue" data-operator-section="queue">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Legend as="p">{copy('results.operator.queue_legend')}</Legend>
            <h2 id="operator-queue" className="font-display text-xl font-medium tracking-[-0.01em] text-ink">
              {copy('results.operator.queue_title')}
              <span className="num ml-2 text-sm font-[400] text-ink-3">{formatCount(split.pending.length)}</span>
            </h2>
          </div>
          {split.pending.length > 0 ? (
            <p className="hidden items-center gap-1.5 text-xs text-ink-3 md:inline-flex">
              <Kbd keys="j" /> <Kbd keys="k" /> {copy('results.operator.keys_move')} · <Kbd keys="a" /> {copy('results.operator.keys_approve')} · <Kbd keys="r" /> {copy('results.operator.keys_reject')}
            </p>
          ) : null}
        </div>
        {list.isPending ? (
          <Skeleton lines={6} label={copy('ui.state.loading')} />
        ) : list.error ? (
          <ErrorPanel error={asAppError(list.error)} actions={<Button size="sm" onClick={() => void list.refetch()}>{copy('ui.action.try_again')}</Button>} />
        ) : split.pending.length === 0 ? (
          <EmptyState sentence={copy('results.operator.queue_empty')} action={<span className="text-sm text-ink-3">{copy('results.operator.queue_empty_note')}</span>} />
        ) : (
          <ul className="grid gap-4" data-operator-queue="">
            {split.pending.map((s, i) => (
              <ReviewCard key={s.id} submission={s} selected={i === clampIndex(index, split.pending.length)} onSelect={() => setIndex(i)} onApprove={() => open('approve', s)} onReject={() => open('reject', s)} />
            ))}
          </ul>
        )}
      </section>

      {canPlace && !assigning && split.pending.length > 0 ? <ComputePlacement controls={controls} next /> : null}

      <section className="space-y-3" aria-labelledby="operator-running" data-operator-section="running">
        <div>
          <Legend as="p">{copy('results.operator.running_legend')}</Legend>
          <h2 id="operator-running" className="font-display text-xl font-medium tracking-[-0.01em] text-ink">
            {copy('results.operator.running_title')}
            <span className="num ml-2 text-sm font-[400] text-ink-3">{formatCount(split.running.length)}</span>
          </h2>
        </div>
        {split.running.length === 0 ? (
          <p className="text-sm text-ink-2">{copy('results.operator.running_empty')}</p>
        ) : (
          <ul className="grid gap-3" data-operator-running="">
            {split.running.map((s) => {
              const link = session.data?.account === s.owner?.id ? resultLink(s) : null;
              const status = submissionStatus(s.state, s.stopped, s.result?.outcome);
              return (
                <li key={s.id} className="panel space-y-3 p-4" data-running={s.id}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-base font-[600] text-ink">{s.title}</span>
                        <StatusPill kind={status.kind} word={status.word} />
                        {s.placement && (s.kind === 'screen' || s.kind === 'example') ? <Tag>{placementLabel(s.placement)}</Tag> : null}
                      </div>
                      <p className="text-xs text-ink-3">
                        <span className="mono">@{s.owner?.username}</span> · {copy('results.operator.started', { when: formatRelative(s.started_at ?? s.decided_at ?? s.created_at) })}
                        {s.limits?.deadline_seconds ? ` · ${copy('results.operator.limit', { time: formatDuration(s.limits.deadline_seconds) })}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {link ? (
                        <Link to={link.to as never} params={link.params as never} className="no-underline">
                          <Button size="sm">{s.result?.run_id ? copy('results.submissions.open_run') : copy('results.submissions.open_study')}</Button>
                        </Link>
                      ) : null}
                      {s.state === 'started' ? (
                        <Button size="sm" variant="danger" onClick={() => open('stop', s)} data-stop="">
                          {copy('results.operator.stop')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {s.estimate ? <EstimateStrip estimate={s.estimate} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-3" data-operator-section="history">
        <div>
          <Legend as="p">{copy('results.operator.history_legend')}</Legend>
          <h2 id="operator-history" className="font-display text-xl font-medium tracking-[-0.01em] text-ink">
            {copy('results.operator.history_title')}
          </h2>
        </div>
        {split.history.length === 0 ? (
          <p className="text-sm text-ink-2">{copy('results.operator.history_empty')}</p>
        ) : (
          <div className="panel overflow-x-auto" role="region" aria-labelledby="operator-history" tabIndex={0}>
            <table className="w-full min-w-[40rem] border-collapse text-sm" data-operator-history="">
              <caption className="sr-only">{copy('results.operator.history_title')}</caption>
              <thead>
                <tr className="legend border-b border-line-2 text-left">
                  <th scope="col" className="px-4 py-2.5">{copy('results.operator.col_job')}</th>
                  <th scope="col" className="px-3 py-2.5">{copy('results.operator.col_owner')}</th>
                  <th scope="col" className="px-3 py-2.5">{copy('results.operator.col_state')}</th>
                  <th scope="col" className="px-3 py-2.5">{copy('results.operator.col_answered')}</th>
                  <th scope="col" className="px-4 py-2.5">{copy('results.operator.col_note')}</th>
                </tr>
              </thead>
              <tbody>
                {split.history.slice(0, 40).map((s) => {
                  const status = submissionStatus(s.state, s.stopped, s.result?.outcome);
                  return (
                    <tr key={s.id} className="border-b border-line align-top last:border-0" data-history={s.id}>
                      <th scope="row" className="px-4 py-2.5 text-left font-[500] text-ink">{s.title}
                        {s.placement && s.placement !== 'auto' ? <span className="mt-1 block text-xs text-ink-3">{placementLabel(s.placement)}</span> : null}
                      </th>
                      <td className="mono px-3 py-2.5 text-xs text-ink-2">@{s.owner?.username}</td>
                      <td className="px-3 py-2.5"><StatusPill kind={status.kind} word={status.word} /></td>
                      <td className="px-3 py-2.5 text-xs text-ink-2">{s.decided_at ? `${formatRelative(s.decided_at)}${s.decided_by ? ` · ${s.decided_by}` : ''}` : '—'}</td>
                      <td className="px-4 py-2.5 text-xs text-ink-2">{s.note ?? s.error?.title ?? ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog
        open={dialog !== null}
        dismissable={!answer.isPending}
        className={assigning ? 'placement-approval' : 'max-h-[90dvh] overflow-y-auto'}
        onOpenChange={(o) => {
          if (!o && !answer.isPending) setDialog(null);
        }}
        title={dialog?.kind === 'approve' ? copy('results.operator.approve_title', { title: dialog.submission.title }) : dialog?.kind === 'reject' ? copy('results.operator.reject_title', { title: dialog.submission.title }) : copy('results.operator.stop_title', { title: dialog?.submission.title ?? '' })}
        description={dialog?.kind === 'approve' ? copy('results.operator.approve_body', { owner: dialog.submission.owner?.username ?? '' }) : dialog?.kind === 'reject' ? copy('results.operator.reject_body') : copy('results.operator.stop_body')}
        actions={
          <>
            <Button disabledReason={answer.isPending ? copy('ui.state.loading') : undefined} onClick={() => setDialog(null)}>{copy('ui.action.cancel')}</Button>
            {dialog ? (
              <Button variant={dialog.kind === 'approve' ? 'primary' : 'danger'} loading={answer.isPending} disabledReason={disabledReason} onClick={() => !disabledReason && answer.mutate(dialog)} data-confirm={dialog.kind}>
                {assigning && controls.pinned ? copy('results.approval.placement.approve', { device: controls.label }) : dialog.kind === 'approve' ? copy('results.operator.approve_confirm') : dialog.kind === 'reject' ? copy('results.operator.reject_confirm') : copy('results.operator.stop_confirm')}
              </Button>
            ) : null}
          </>
        }
      >
        {failure ? <ErrorPanel error={failure} alert /> : null}
        {dialog && dialog.kind !== 'stop' ? (
          <div className="space-y-4">
            {dialog.submission.estimate && assigning ? (
              <details className="rounded-2 border border-line bg-surface-2 text-sm">
                <summary className="cursor-pointer px-3 py-2 text-ink-2">
                  {copy('results.approval.placement.review_estimate')} · <span className="readout">{formatDuration(dialog.submission.estimate.seconds.typical)}</span>
                </summary>
                <EstimateStrip estimate={dialog.submission.estimate} columns="narrow" />
              </details>
            ) : dialog.submission.estimate ? <EstimateStrip estimate={dialog.submission.estimate} columns="narrow" /> : null}
            {assigning ? <ComputePlacement controls={controls} /> : null}
            <div className={assigning ? 'grid gap-4 sm:grid-cols-[1fr_2fr]' : 'space-y-4'}>
            {dialog.kind === 'approve' ? (
              <TextField label={copy('results.operator.limit_label') + ' (' + copy('results.operator.minutes') + ')'} help={copy('results.operator.limit_help')} error={limitError} inputMode="decimal" value={timeLimit} onChange={(e) => setTimeLimit(e.target.value)} />
            ) : null}
            <TextArea maxLength={1000} label={copy('results.operator.note_label')} help={dialog.kind === 'approve' ? copy('results.operator.note_help_approve') : copy('results.operator.note_help_reject')} value={note} onChange={(e) => setNote(e.target.value)} rows={assigning ? 2 : 3} />
            </div>
          </div>
        ) : null}
      </Dialog>
    </>,
  );
}
