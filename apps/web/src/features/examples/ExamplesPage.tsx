// EXAMPLES (UX_SPEC 7.6): a real run on real engines, labelled Example, never a simulation. The cards come from
// `GET /api/samples`; the duration is printed only when the server says it was measured here (promise policy, 3.13),
// and a sample whose component is missing shows its install fix instead of a dead button (2.8 Why-not).
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { api, asAppError, samplesQuery, type SampleDoc } from '../../shared/api';
import { formatCount, formatDurationRange } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useFeature, useFixRunner } from '../../shared/shell';
import { Button, EngineChip, ErrorPanel, EvidenceChip, Skeleton, Tag } from '../../shared/ui';

function SampleCard({ sample }: { sample: SampleDoc }) {
  const navigate = useNavigate();
  const runFix = useFixRunner();
  const open = useMutation({
    mutationFn: async () => {
      const r = await api.POST('/api/samples/{id}/open', { params: { path: { id: sample.id } }, body: {} });
      return r.data;
    },
    onSuccess: (data) => {
      if (data?.draft_id) void navigate({ to: '/screens/new' });
    },
  });
  const duration = sample.duration ? formatDurationRange(sample.duration.seconds) : null;
  return (
    <section aria-labelledby={`sample-${sample.id}`} className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-6" data-sample={sample.id}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`sample-${sample.id}`} className="text-lg font-[600] text-ink">
          {sample.title}
        </h2>
        <Tag tone="strong">{copy('ui.breadcrumb.state.example')}</Tag>
      </div>
      <p className="text-ink-2">{sample.body}</p>
      <p className="text-sm text-ink-3">{copy('ui.examples.real')}</p>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <div className="flex gap-2">
          <dt className="text-ink-3">{copy('ui.targets.title')}</dt>
          <dd className="text-ink">
            {sample.target.name} <span className="num text-ink-3">{copy('ui.targets.atoms', { count: formatCount(sample.target.atoms) })}</span>
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-ink-3">{copy('ui.molsets.col.molecules')}</dt>
          <dd className="num text-ink">{formatCount(sample.molecules.count)}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {[...sample.engines_required, ...sample.engines_optional].map((id) => (
          <EngineChip key={id} engine={id} full />
        ))}
      </div>
      <p className="text-sm text-ink-2">
        {duration ? (
          <>
            {copy('ui.examples.duration', { duration })} <EvidenceChip evidence="measured_here" showAll />
          </>
        ) : (
          copy('ui.examples.duration_unknown')
        )}
      </p>
      {sample.molecules.triggers.length > 0 ? (
        <ul className="space-y-1 text-sm text-ink-2">
          {sample.molecules.triggers.map((t) => (
            <li key={t.name} data-trigger={t.decision ?? t.flag ?? t.name}>
              <span className="mono">{t.name}</span> {t.why}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {sample.installed ? (
          <Button variant="primary" onClick={() => open.mutate()} loading={open.isPending} disabledReason={sample.runnable ? undefined : (sample.reason ?? undefined)}>
            {copy('ui.examples.run')}
          </Button>
        ) : sample.install_fix ? (
          <Button variant="primary" onClick={() => runFix(sample.install_fix!)}>
            {sample.install_fix.label}
          </Button>
        ) : (
          <Button variant="primary" disabledReason={sample.reason ?? copy('ui.state.gated')}>
            {copy('ui.examples.run')}
          </Button>
        )}
        {sample.last_run ? (
          <Link to="/screens/$id" params={{ id: sample.last_run.run_id }} className="text-sm">
            {copy('ui.examples.open_running')}
          </Link>
        ) : null}
      </div>
      {open.error ? <ErrorPanel error={asAppError(open.error)} /> : null}
      <p className="text-xs text-ink-3">{sample.provenance.text}</p>
    </section>
  );
}

export function ExamplesPage() {
  useBreadcrumb([{ label: copy('ui.examples.title') }]);
  const samples = useFeature('samples');
  const { data, error, isPending, refetch } = useQuery({ ...samplesQuery(), enabled: samples.enabled });

  if (!samples.enabled)
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-4 py-6">
        <h1 className="text-xl font-[600] text-ink">{copy('ui.examples.title')}</h1>
        <p className="text-ink-2">{copy('ui.examples.no_engine')}</p>
        <Link to="/setup/check" className="no-underline">
          <Button variant="primary">{copy('ui.examples.setup')}</Button>
        </Link>
        <p className="text-sm text-ink-3">{samples.reason}</p>
      </div>
    );

  if (isPending)
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <Skeleton lines={4} label={copy('ui.state.loading')} />
      </div>
    );

  if (error || !data)
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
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

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6">
      <h1 className="text-xl font-[600] text-ink">{copy('ui.examples.title')}</h1>
      {data.map((sample) => (
        <SampleCard key={sample.id} sample={sample} />
      ))}
    </div>
  );
}
