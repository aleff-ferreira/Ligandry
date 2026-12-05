// MOLECULES (UX_SPEC 4.3, 7.5, route /molecules): list of molecule sets with counts, funnel summary, and problem counts.
// Owner: W4, milestone M3.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { asAppError, librariesQuery } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import { Button, EmptyState, ErrorPanel, Skeleton, Tag, TextField } from '../../shared/ui';
import { moleculeClassLabel } from './classLabel';

export function MoleculeSetsPage() {
  useBreadcrumb([{ label: copy('ui.molsets.title') }]);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const { data, error, isPending, refetch } = useQuery(librariesQuery());

  const rows = useMemo(() => {
    const all = data ?? [];
    const needle = query.trim().toLowerCase();
    return needle ? all.filter((r) => r.name.toLowerCase().includes(needle)) : all;
  }, [data, query]);

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-4 py-6">
      <span className="sr-only">MOLECULES</span>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="page-title">{copy('ui.molsets.title')}</h1>
        <div className="flex flex-wrap items-end gap-3">
          <TextField
            ref={searchRef}
            label={copy('ui.list.search')}
            labelHidden
            placeholder={copy('ui.list.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
          />
          <Link to="/screens/new/molecules" className="no-underline">
            <Button variant="primary">{copy('ui.molsets.add')}</Button>
          </Link>
        </div>
      </div>

      {error ? (
        <ErrorPanel
          error={asAppError(error)}
          actions={
            <Button size="sm" onClick={() => void refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : null}

      {isPending ? (
        <Skeleton lines={4} label={copy('ui.state.loading')} />
      ) : data === undefined ? null : data.length === 0 ? (
        // "No molecule sets yet." is a statement about the server's answer: after a failure there is no answer, and the error above is all the page says.
        <EmptyState
          illustration="no-molecules"
          sentence={copy('ui.molsets.empty')}
          action={
            <Link to="/screens/new/molecules" className="no-underline">
              <Button variant="primary">{copy('ui.molsets.add')}</Button>
            </Link>
          }
          secondary={
            <Link to="/examples" className="no-underline">
              <Button>{copy('ui.empty.try_example')}</Button>
            </Link>
          }
        />
      ) : rows.length === 0 ? (
        <EmptyState
          illustration="no-results"
          sentence={copy('ui.list.no_matches')}
          action={
            <Button variant="primary" onClick={() => setQuery('')}>
              {copy('ui.list.clear_filters')}
            </Button>
          }
        />
      ) : (
        <div className="panel-scroll">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{copy('ui.molsets.title')}</caption>
            <thead>
              <tr className="border-b border-line-2 text-left legend">
                <th scope="col" className="py-2 pr-3">{copy('ui.molsets.col.name')}</th>
                <th scope="col" className="py-2 pr-3 text-right">{copy('ui.molsets.col.molecules')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.molsets.col.class')}</th>
                <th scope="col" className="py-2 pr-3 text-right">{copy('ui.molsets.col.problems')}</th>
                <th scope="col" className="py-2">{copy('ui.molsets.col.used_by')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-0" data-library={row.id}>
                  <th scope="row" className="py-2 pr-3 text-left font-[500]">
                    <Link to="/molecules/$id" params={{ id: row.id }} className="no-underline hover:underline">
                      {row.name}
                    </Link>
                  </th>
                  <td className="num py-2 pr-3 text-right">{formatCount(row.total)}</td>
                  <td className="py-2 pr-3">
                    {row.molecule_class ? <Tag>{moleculeClassLabel(row.molecule_class)}</Tag> : null}
                  </td>
                  <td className="num py-2 pr-3 text-right text-ink-2">{formatCount(row.n_errors ?? 0)}</td>
                  <td className="py-2 text-ink-2">{copy('ui.targets.used_by', { count: row.used_by?.length ?? 0 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
