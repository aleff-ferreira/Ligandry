// MOLECULES detail (UX_SPEC 4.3, route /molecules/$id): molecule set funnel, preview list, and audit readiness.
// Owner: W4, milestone M3.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { asAppError, libraryQuery } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, ErrorPanel, Skeleton, Tag } from '../../shared/ui';

export function MoleculeSetDetailPage() {
  const { id = 'lib-example' } = useParams({ strict: false }) as { id?: string };
  const { data, error, isPending, refetch } = useQuery(libraryQuery(id));

  const lib = data && 'name' in data ? data : null;
  useBreadcrumb([{ label: copy('ui.molsets.title'), href: '/molecules' }, { label: lib?.name ?? id }]);

  if (isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">MOLECULES</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">MOLECULES</span>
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

  const funnel = lib?.funnel;
  const previewNames: string[] = lib
    ? (lib.preview ?? []).map((item) => (typeof item === 'string' ? item : String((item as { name?: string })?.name ?? '')))
    : 'rows' in data
      ? data.rows.map((r) => r.name)
      : [];

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-library-detail={lib?.id ?? id}>
      <span className="sr-only">MOLECULES</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-[600] text-ink">{lib?.name ?? id}</h1>
          {lib?.molecule_class ? <Tag>{lib.molecule_class}</Tag> : null}
        </div>
        <span className="num text-sm text-ink-2">{formatCount(data.total)}</span>
      </div>

      {funnel ? (
        <section className="rounded-3 border border-line-2 bg-surface-1 p-5 text-sm text-ink-2">
          {copy('ui.molsets.funnel', {
            read: formatCount(funnel.read),
            valid: formatCount(funnel.valid ?? 0),
            unique: formatCount(funnel.unique ?? 0),
            selected: formatCount(funnel.selected ?? 0),
          })}
        </section>
      ) : null}

      <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.molsets.preview')}</h2>
        <ul className="mono space-y-1 text-sm text-ink-2">
          {previewNames.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </section>

      <section className="space-y-1 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.molsets.audit')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.molsets.audit_pending')}</p>
      </section>

      <div>
        <Link to="/molecules" className="text-sm">
          {copy('ui.action.back')}
        </Link>
      </div>
    </div>
  );
}
