// CABS-FLEX (`/cabs`): where the three workflows of the component start and where the studies already run are kept. The page does not decide what is possible: the
// server's capabilities say whether CABS-flex runs here (and why not), the flags say which workflows are open, and the list is what the server holds.
// @copy-sections: results.cabs
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Merge, Plus, Spline, Waves, type LucideIcon } from 'lucide-react';
import { asAppError, cabsCapabilitiesQuery, cabsStudiesQuery, type CabsKind } from '../../shared/api';
import { copy } from '../../shared/messages';
import { RUN_POLL_MS } from '../../shared/run-state';
import { useBreadcrumb, useFeature } from '../../shared/shell';
import { Button, ContourField, ErrorPanel, Legend, Skeleton, SpectrumRule, cn } from '../../shared/ui';
import { InstallCard } from './InstallCard';
import { KINDS, kindFlag, kindGives, kindNeeds, kindWord, statusView } from './model';
import { StudiesList } from './StudiesList';

const ICON: Record<CabsKind, LucideIcon> = { flex: Waves, peptide: Spline, dock: Merge };

/** One of the three things CABS-flex does: what it gives, what it needs, and the way in (or why there is none). */
function WorkflowCard({ kind, blocked }: { kind: CabsKind; blocked: string | null }) {
  const flag = useFeature(kindFlag(kind));
  const reason = blocked ?? (flag.loaded && !flag.enabled ? flag.reason : null);
  const Icon = ICON[kind];
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <span className="grid size-10 place-items-center rounded-2 border border-line-2 bg-surface-2 text-ink" aria-hidden="true">
          <Icon size={20} />
        </span>
        {reason ? null : <ArrowRight size={18} className="mt-1 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden="true" />}
      </div>
      <h3 className="mt-4 font-display text-lg font-medium tracking-[-0.01em] text-ink">{kindWord(kind)}</h3>
      <dl className="mt-3 space-y-2.5 text-sm">
        <div>
          <dt className="legend">{copy('results.cabs.studio.gives')}</dt>
          <dd className="mt-0.5 text-ink-2">{kindGives(kind)}</dd>
        </div>
        <div>
          <dt className="legend">{copy('results.cabs.studio.needs')}</dt>
          <dd className="mt-0.5 text-ink-2">{kindNeeds(kind)}</dd>
        </div>
      </dl>
      {reason ? (
        <p className="mt-4 border-t border-line pt-3 text-xs text-ink-3" data-workflow-reason="">
          {reason}
        </p>
      ) : (
        <p className="mt-4 border-t border-line pt-3 text-sm font-[500] text-ink">{copy('results.cabs.studio.start', { workflow: kindWord(kind) })}</p>
      )}
    </>
  );
  if (reason) {
    return (
      <li className="panel flex flex-col p-5 opacity-80" data-workflow={kind} data-workflow-blocked="">
        {body}
      </li>
    );
  }
  return (
    <li>
      <Link to="/cabs/new" search={{ kind, target: undefined, chains: undefined }} className={cn('panel group flex h-full flex-col p-5 no-underline transition-colors hover:bg-hover')} data-workflow={kind}>
        {body}
      </Link>
    </li>
  );
}

export function CabsStudioPage() {
  useBreadcrumb([{ label: copy('results.cabs.title') }]);
  const capabilities = useQuery(cabsCapabilitiesQuery());
  // The list follows a study that is running (5 s) and is left alone once everything has settled.
  const studies = useQuery({
    ...cabsStudiesQuery(),
    refetchInterval: (query) => (((query.state.data as { studies?: { status: string }[] } | undefined)?.studies ?? []).some((s) => statusView(s.status).live) ? RUN_POLL_MS : false),
  });
  const caps = capabilities.data;
  const ready = caps?.ready === true;
  const blocked = !caps ? null : ready ? null : (caps.reason?.title ?? copy('results.cabs.studio.not_ready'));

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-8 py-6" data-cabs-studio="">
      <span className="sr-only">CABS</span>

      <section aria-labelledby="cabs-hero-title" className="panel rise relative overflow-hidden p-6 md:p-10" data-cabs-hero="">
        <ContourField className="pointer-events-none absolute inset-y-0 right-0 h-full w-full text-ink-3 [mask-image:linear-gradient(to_left,black_0%,black_25%,transparent_72%)] md:w-[68%]" />
        <div className="relative max-w-[42rem]">
          <Legend as="p" className="mb-3">
            {copy('results.cabs.studio.legend')}
          </Legend>
          <h1 id="cabs-hero-title" className="display-lg">
            {copy('results.cabs.studio.title')}
          </h1>
          <SpectrumRule className="mt-5 w-24" />
          <p className="mt-5 text-md text-ink-2">{copy('results.cabs.studio.lead')}</p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            {ready || !caps ? (
              <Link to="/cabs/new" search={{ kind: undefined, target: undefined, chains: undefined }} className="no-underline">
                <Button variant="primary" icon={<Plus size={16} />} disabledReason={caps ? undefined : copy('ui.state.loading')}>
                  {copy('results.cabs.studio.new')}
                </Button>
              </Link>
            ) : (
              <Button variant="primary" icon={<Plus size={16} />} disabledReason={blocked ?? undefined}>
                {copy('results.cabs.studio.new')}
              </Button>
            )}
            {caps?.citation?.doi ? (
              <a className="text-sm" href={`https://doi.org/${caps.citation.doi}`} target="_blank" rel="noreferrer noopener">
                {copy('results.cabs.studio.paper')}
              </a>
            ) : null}
          </div>
        </div>
      </section>

      {capabilities.isPending ? (
        <Skeleton lines={3} label={copy('ui.state.loading')} />
      ) : capabilities.error ? (
        <ErrorPanel
          error={asAppError(capabilities.error)}
          actions={
            <Button size="sm" onClick={() => void capabilities.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : caps && !caps.ready ? (
        <InstallCard capabilities={caps} />
      ) : null}

      <section aria-labelledby="cabs-workflows-title" className="space-y-3">
        <div>
          <Legend as="p">{copy('results.cabs.studio.workflows_legend')}</Legend>
          <h2 id="cabs-workflows-title" className="font-display text-xl font-medium tracking-[-0.01em] text-ink">
            {copy('results.cabs.studio.workflows')}
          </h2>
        </div>
        <ul className="grid gap-4 md:grid-cols-3">
          {KINDS.map((kind) => (
            <WorkflowCard key={kind} kind={kind} blocked={blocked} />
          ))}
        </ul>
      </section>

      {studies.isPending ? (
        <Skeleton lines={4} label={copy('ui.state.loading')} />
      ) : studies.error ? (
        <ErrorPanel
          error={asAppError(studies.error)}
          actions={
            <Button size="sm" onClick={() => void studies.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : (
        <StudiesList studies={studies.data?.studies ?? []} total={studies.data?.total ?? 0} />
      )}
    </div>
  );
}
