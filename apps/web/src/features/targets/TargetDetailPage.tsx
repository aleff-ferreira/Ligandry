// TARGETS detail (UX_SPEC 4.1, route /targets/$id): structure analysis, chains, hetero groups, and saved pockets.
// Owner: W4, milestone M3.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { asAppError, receptorQuery } from '../../shared/api';
import { formatCount, formatDecimal, formatHash } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, CopyField, ErrorPanel, Skeleton, Tag } from '../../shared/ui';

export function TargetDetailPage() {
  const { id = 'tgt-tr' } = useParams({ strict: false }) as { id?: string };
  const { data, error, isPending, refetch } = useQuery(receptorQuery(id));

  useBreadcrumb([{ label: copy('ui.targets.title'), href: '/targets' }, { label: data?.name ?? id }]);

  if (isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">TARGETS</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">TARGETS</span>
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
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-target-detail={data.id}>
      <span className="sr-only">TARGETS</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-[600] text-ink">{data.name}</h1>
          {data.is_example ? <Tag>{copy('ui.breadcrumb.state.example')}</Tag> : null}
        </div>
        <span className="num text-sm text-ink-2">{copy('ui.targets.atoms', { count: formatCount(data.atoms) })}</span>
      </div>

      <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.targets.col.chains')}</h2>
        <ul className="space-y-2 text-sm">
          {(data.chains ?? []).map((chain) => (
            <li key={chain.id} className="flex items-center justify-between border-b border-line pb-2 last:border-0 last:pb-0">
              <span className="font-[500] text-ink">
                {chain.id} <span className="text-ink-3">({chain.kind})</span>
              </span>
              <span className="num text-ink-2">
                {copy('ui.targets.residues', { count: formatCount(chain.residues) })}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.targets.pockets')}</h2>
        {(data.pockets ?? []).length === 0 ? (
          <p className="text-sm text-ink-2">{copy('ui.targets.no_pockets')}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {(data.pockets ?? []).map((p) => {
              const rawP = p as typeof p & { pocket_id?: string; center?: number[]; size?: number[] };
              const center = rawP.center ?? rawP.box?.center ?? [];
              const size = rawP.size ?? rawP.box?.size ?? [];
              return (
                <li key={rawP.id ?? rawP.pocket_id ?? rawP.name ?? 'pocket'} className="rounded-2 border border-line p-3">
                  <p className="font-[500] text-ink">{rawP.name}</p>
                  <p className="num text-xs text-ink-2">
                    ({center.map((v: number) => formatDecimal(v, 2)).join(', ')}) · {size.map((v: number) => formatDecimal(v, 2)).join(' × ')} Å
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-sm font-[500] text-ink">{copy('ui.targets.col.hash')}</h2>
        <CopyField what={data.name} value={formatHash(data.sha256)} />
      </section>

      <div>
        <Link to="/targets" className="text-sm">
          {copy('ui.action.back')}
        </Link>
      </div>
    </div>
  );
}
