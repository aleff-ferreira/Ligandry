// TARGETS (UX_SPEC 4.1, 7.5, route /targets): list of prepared protein targets with search, atom and chain counts,
// sha256 hashes, and direct links to each target's analysis. Owner: W4, milestone M3.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { asAppError, capNote, receptorsPageQuery, receptorsQuery } from '../../shared/api';
import { formatCount, formatHash } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import { Button, EmptyState, ErrorPanel, Skeleton, Tag, TextField } from '../../shared/ui';

export function TargetsPage() {
  useBreadcrumb([{ label: copy('ui.targets.title') }]);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const { data, error, isPending, refetch } = useQuery(receptorsQuery());
  // The list reads every page of targets up to the cap (F188), and says so when the server has more than that.
  const cappedTargets = capNote(useQuery(receptorsPageQuery()).data);

  const rows = useMemo(() => {
    const all = data ?? [];
    const needle = query.trim().toLowerCase();
    return needle ? all.filter((r) => r.name.toLowerCase().includes(needle)) : all;
  }, [data, query]);

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-4 py-6">
      <span className="sr-only">TARGETS</span>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="page-title">{copy('ui.targets.title')}</h1>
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
          <Link to="/screens/new/target" className="no-underline">
            <Button variant="primary">{copy('ui.targets.add')}</Button>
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
        // "No targets yet." is a statement about the server's answer: after a failure there is no answer, and the error above is all the page says.
        <EmptyState
          illustration="no-target"
          sentence={copy('ui.targets.empty')}
          action={
            <Link to="/screens/new/target" className="no-underline">
              <Button variant="primary">{copy('ui.targets.add')}</Button>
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
          {cappedTargets ? (
            <p className="pb-2 text-sm text-ink-3" data-list-capped="">
              {cappedTargets}
            </p>
          ) : null}
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{copy('ui.targets.title')}</caption>
            <thead>
              <tr className="border-b border-line-2 text-left legend">
                <th scope="col" className="py-2 pr-3">{copy('ui.targets.col.name')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.targets.col.chains')}</th>
                <th scope="col" className="py-2 pr-3 text-right">{copy('ui.targets.col.atoms')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.targets.col.hash')}</th>
                <th scope="col" className="py-2">{copy('ui.targets.col.used_by')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-0" data-target={row.id}>
                  <th scope="row" className="py-2 pr-3 text-left font-[500]">
                    <Link to="/targets/$id" params={{ id: row.id }} className="no-underline hover:underline">
                      {row.name}
                    </Link>{' '}
                    {row.is_example ? <Tag>{copy('ui.breadcrumb.state.example')}</Tag> : null}
                  </th>
                  <td className="py-2 pr-3 text-ink-2">
                    {copy('ui.targets.chains', { count: row.chains?.length ?? 0 })}
                  </td>
                  <td className="num py-2 pr-3 text-right">{formatCount(row.atoms)}</td>
                  <td className="mono py-2 pr-3 text-xs text-ink-3">{formatHash(row.sha256)}</td>
                  <td className="py-2 text-ink-2">
                    {copy('ui.targets.used_by', { count: row.used_by?.length ?? 0 })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
