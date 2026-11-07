// RUN.PROBLEMS (UX_SPEC 6.2, route /screens/$id/problems): molecule ledger and problem rows with search/filter,
// audited free bonds, engine confirmation, verbatim error text, CSV download, and retry action. Owner: W8, M2.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { api, asAppError, keys, runLedgerQuery, runQuery } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import {
  Button,
  EmptyState,
  ErrorPanel,
  Figure,
  SegmentedControl,
  Skeleton,
  StatusPill,
  Tag,
  TextField,
  type FigureProps,
  type StateKind,
} from '../../shared/ui';

const ROW_STATE: Record<string, StateKind> = {
  done: 'done',
  failed: 'failure',
  skipped: 'skipped',
  not_attempted: 'stopped',
  pending: 'queued',
};

interface LedgerRowItem {
  ligand: string;
  status: string;
  free_bonds?: FigureProps['figure'];
  engine_confirmed?: number | null;
  flags?: string[];
  flag?: string | null;
  reason?: string | null;
  message?: string | null;
  raw?: string | null;
}

export function RunProblemsPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'problems'>('all');
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const run = useQuery(runQuery(id));
  const ledger = useQuery(runLedgerQuery(id));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.run.problems.title') },
  ]);

  const retry = useMutation({
    mutationFn: async () => api.POST('/api/runs/{id}/retry', { params: { path: { id } }, body: { items: { all_retryable: true } } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.runLedger(id) }),
  });

  const rawRows = ledger.data?.rows;
  const allRows: LedgerRowItem[] = useMemo(
    () => (Array.isArray(rawRows) ? rawRows : (rawRows?.rows ?? [])),
    [rawRows],
  );

  const failedCount = useMemo(
    () => allRows.filter((r) => r.status === 'failed' || r.status === 'not_attempted').length,
    [allRows],
  );

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((row) => {
      const flags = row.flags ?? (row.flag ? [row.flag] : []);
      const isProblem = row.status !== 'done' || flags.length > 0 || Boolean(row.reason ?? row.message);
      if (filterMode === 'problems' && !isProblem) return false;
      if (!q) return true;
      return (
        row.ligand.toLowerCase().includes(q) ||
        flags.some((f) => f.toLowerCase().includes(q)) ||
        (row.reason ?? row.message ?? '').toLowerCase().includes(q)
      );
    });
  }, [allRows, filterMode, search]);

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-run-problems={id}>
      <span className="sr-only">RUN.PROBLEMS</span>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-xl font-[600] text-ink">{copy('ui.run.problems.title')}</h1>
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            ref={searchRef}
            label={copy('ui.list.search')}
            labelHidden
            placeholder={copy('ui.list.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            type="search"
          />
          <SegmentedControl
            label={copy('results.problems.filter_label')}
            value={filterMode}
            onChange={(v) => setFilterMode(v as 'all' | 'problems')}
            options={[
              { value: 'all', label: copy('results.problems.filter_all') },
              { value: 'problems', label: copy('results.problems.filter_problems') },
            ]}
          />
          <a href={`/api/runs/${encodeURIComponent(id)}/ledger?format=csv`} download className="no-underline">
            <Button size="sm">{copy('results.problems.download_csv')}</Button>
          </a>
          <Button
            size="sm"
            onClick={() => retry.mutate()}
            loading={retry.isPending}
            disabledReason={failedCount === 0 ? copy('results.problems.retry_none') : undefined}
          >
            {copy('ui.run.problems.retry')}
          </Button>
          <Link to="/screens/$id/results" params={{ id }} className="no-underline">
            <Button size="sm" variant="primary">
              {copy('ui.run.live.open_results')}
            </Button>
          </Link>
        </div>
      </div>

      {ledger.isPending ? (
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      ) : ledger.error || !ledger.data ? (
        <ErrorPanel
          error={asAppError(ledger.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void ledger.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : visibleRows.length === 0 ? (
        <EmptyState
          illustration="no-results"
          sentence={search.trim() ? copy('ui.list.no_matches') : copy('results.problems.empty')}
          action={
            search.trim() || filterMode === 'problems' ? (
              <Button
                variant="primary"
                onClick={() => {
                  setSearch('');
                  setFilterMode('all');
                }}
              >
                {copy('ui.list.clear_filters')}
              </Button>
            ) : (
              <Link to="/screens/$id/results" params={{ id }} className="no-underline">
                <Button variant="primary">{copy('ui.run.live.open_results')}</Button>
              </Link>
            )
          }
        />
      ) : (
        <div className="panel-scroll">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{copy('ui.run.problems.title')}</caption>
            <thead>
              <tr className="border-b border-line-2 text-left text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">
                <th scope="col" className="py-2 pr-3">{copy('ui.run.problems.col.ligand')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.run.problems.col.status')}</th>
                <th scope="col" className="py-2 pr-3 text-right">{copy('ui.run.problems.col.free_bonds')}</th>
                <th scope="col" className="py-2 pr-3 text-right">{copy('ui.run.problems.col.confirmed')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.run.problems.col.flags')}</th>
                <th scope="col" className="py-2">{copy('ui.run.problems.col.reason')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => {
                const flags = row.flags ?? (row.flag ? [row.flag] : []);
                return (
                  <tr key={row.ligand} className="border-b border-line last:border-0" data-ledger-row={row.ligand}>
                    <th scope="row" className="py-2 pr-3 text-left font-[500]">
                      <Link to="/screens/$id/results/$ligand" params={{ id, ligand: row.ligand }} className="no-underline hover:underline">
                        {row.ligand}
                      </Link>
                    </th>
                    <td className="py-2 pr-3">
                      <StatusPill kind={ROW_STATE[row.status] ?? 'info'} />
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {row.free_bonds ? <Figure figure={row.free_bonds} basis={row.free_bonds.basis ?? `ledger:${row.ligand}`} kind="count" /> : null}
                    </td>
                    <td className="num py-2 pr-3 text-right text-ink-2">
                      {typeof row.engine_confirmed === 'number' ? formatCount(row.engine_confirmed) : null}
                    </td>
                    <td className="py-2 pr-3">
                      <span className="inline-flex flex-wrap gap-1">
                        {flags.map((f: string) => (
                          <Tag key={f}>
                            <span className="mono">{f}</span>
                          </Tag>
                        ))}
                      </span>
                    </td>
                    <td className="py-2 text-ink-2">
                      <div>{row.reason ?? row.message ?? null}</div>
                      {row.raw ? <code className="mono mt-0.5 block text-xs text-ink-3">{row.raw}</code> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
