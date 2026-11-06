// RUN.LIVE (UX_SPEC 6.1, route /screens/$id): live and finished screen view with the Run Banner, molecule funnel,
// per-engine progress lanes, pause/resume/stop/restart actions, and sub-route links. Owner: W8, milestone M1.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, asAppError, keys, runQuery } from '../../shared/api';
import { formatCount, formatDecimal, formatDuration } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useRunBanner } from '../../shared/shell';
import { Button, EngineChip, ErrorPanel, EvidenceChip, Progress, RigidStamp, Skeleton, StatusPill, Tag, type StateKind } from '../../shared/ui';

const RUN_STATE: Record<string, StateKind> = {
  queued: 'queued',
  running: 'running',
  paused: 'paused',
  done: 'done',
  failed: 'failure',
  stopped: 'stopped',
  interrupted: 'stopped',
  waiting: 'waiting',
};

export function RunLivePage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const queryClient = useQueryClient();
  const { data, error, isPending, refetch } = useQuery(runQuery(id));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: data?.name ?? id, state: data?.is_example ? copy('ui.breadcrumb.state.example') : undefined },
  ]);

  useRunBanner(
    data?.banner
      ? {
          protein: data.banner.protein,
          molecules: data.banner.molecules,
          seed: data.banner.seed,
          skipped: data.banner.skipped ?? null,
          policies: data.banner.policies ?? [],
          plan_short: data.banner.plan_short,
          stamp: data.banner.stamp === 'rigid_body' ? 'rigid_body' : null,
          engine_changes: data.banner.engine_changes ?? [],
          ledgerHref: `/screens/${id}/problems`,
        }
      : null,
  );

  const control = useMutation({
    mutationFn: async (action: 'pause' | 'resume' | 'stop' | 'restart') => {
      if (action === 'pause') return api.POST('/api/runs/{id}/pause', { params: { path: { id } }, body: {} });
      if (action === 'resume') return api.POST('/api/runs/{id}/resume', { params: { path: { id } }, body: {} });
      if (action === 'stop') return api.POST('/api/runs/{id}/stop', { params: { path: { id } }, body: {} });
      return api.POST('/api/runs/{id}/restart', { params: { path: { id } }, body: {} });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.run(id) }),
  });

  if (isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] py-6">
        <span className="sr-only">RUN.LIVE</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] py-6">
        <span className="sr-only">RUN.LIVE</span>
        <ErrorPanel
          error={asAppError(error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-run-live={data.id}>
      <span className="sr-only">RUN.LIVE</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-[600] text-ink">{data.name}</h1>
          <StatusPill kind={RUN_STATE[data.paused ? 'paused' : data.status] ?? 'info'} />
          {data.is_example ? <Tag>{copy('ui.breadcrumb.state.example')}</Tag> : null}
          {data.banner?.stamp === 'rigid_body' ? <RigidStamp /> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.status === 'running' && !data.paused ? (
            <Button size="sm" onClick={() => control.mutate('pause')} loading={control.isPending}>
              {copy('ui.run.live.pause')}
            </Button>
          ) : null}
          {data.paused || data.status === 'interrupted' ? (
            <Button size="sm" variant="primary" onClick={() => control.mutate('resume')} loading={control.isPending}>
              {copy('ui.run.live.resume')}
            </Button>
          ) : null}
          {data.status === 'running' || data.paused ? (
            <Button size="sm" variant="danger" onClick={() => control.mutate('stop')} loading={control.isPending}>
              {copy('ui.run.live.stop')}
            </Button>
          ) : null}
          {data.status === 'stopped' || data.status === 'failed' ? (
            <Button size="sm" onClick={() => control.mutate('restart')} loading={control.isPending}>
              {copy('ui.run.live.restart')}
            </Button>
          ) : null}
        </div>
      </div>

      <nav aria-label={copy('ui.run.live.title')} className="flex flex-wrap gap-2 border-b border-line pb-3 text-sm">
        <Link to="/screens/$id/results" params={{ id }} className="no-underline">
          <Button variant="primary" size="sm">
            {copy('ui.run.live.open_results')}
          </Button>
        </Link>
        <Link to="/screens/$id/problems" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_problems', { count: formatCount(data.problems ?? 0) })}</Button>
        </Link>
        <Link to="/screens/$id/consensus" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_consensus')}</Button>
        </Link>
        <Link to="/screens/$id/receipts" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_receipts')}</Button>
        </Link>
        <Link to="/screens/$id/record" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_record')}</Button>
        </Link>
        <Link to="/screens/$id/export" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_export')}</Button>
        </Link>
      </nav>

      {data.summary ? <p className="text-base text-ink">{data.summary}</p> : null}
      {data.sentence_plain ? <p className="text-sm text-ink-2">{data.sentence_plain}</p> : null}

      {data.funnel ? (
        <section className="space-y-1 rounded-2 border border-line-2 bg-surface-1 px-4 py-3">
          <h2 className="text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.run.live.funnel')}</h2>
          <p className="num text-sm text-ink">
            {copy('ui.run.live.funnel_line', {
              input: formatCount(data.funnel.input),
              prepared: formatCount(data.funnel.prepared),
              docked: formatCount(data.funnel.docked),
              failed: formatCount(data.funnel.failed),
              skipped: formatCount(data.funnel.skipped),
            })}
          </p>
        </section>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-sm font-[600] text-ink">{copy('ui.run.live.engines')}</h2>
        <div className="space-y-3">
          {(data.engines ?? []).map((eng) => {
            const total = eng.expected || 1;
            const fraction = eng.done / total;
            return (
              <div key={eng.id} className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-4" data-engine-lane={eng.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <EngineChip engine={eng.id} full />
                    <StatusPill kind={RUN_STATE[eng.status] ?? 'info'} />
                  </div>
                  <div className="num flex flex-wrap items-center gap-3 text-xs text-ink-2">
                    <span>
                      {formatCount(eng.done)} / {formatCount(eng.expected)}
                    </span>
                    {eng.batches ? <span>{copy('ui.run.live.batch', { done: formatCount(eng.batches.done), total: formatCount(eng.batches.total) })}</span> : null}
                    {typeof eng.rate_per_s === 'number' ? <span>{copy('ui.run.live.rate', { rate: formatDecimal(eng.rate_per_s, 1) })}</span> : null}
                    {typeof eng.eta_s === 'number' ? <span>{formatDuration(eng.eta_s)}</span> : null}
                    {eng.eta_evidence ? <EvidenceChip evidence={eng.eta_evidence} /> : null}
                  </div>
                </div>
                <Progress fraction={fraction} label={eng.id} />
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
