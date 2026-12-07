// RUN.PROBLEMS (UX_SPEC 6.2, route /screens/$id/problems): molecule ledger and problem rows with search/filter,
// audited free bonds, engine confirmation, verbatim error text, CSV download, and retry action. Owner: W8, M2.
// A ledger row is one molecule in one engine (a molecule two engines failed is two rows); the ledger is paged by cursor (F201).
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { STALE, api, asAppError, keys, runQuery, unwrap } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { ScreenRoute } from '../../shared/run-state';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import { saveTextFile } from '../../shared/system';
import {
  Banner,
  Button,
  EmptyState,
  EngineChip,
  ErrorPanel,
  Figure,
  SegmentedControl,
  Skeleton,
  StatusPill,
  Tag,
  TextField,
  type StateKind,
} from '../../shared/ui';
import { ledgerCsv, ledgerPageOf, ledgerRowKey, rowIsRetryable, type LedgerDocLike, type LedgerPage, type LedgerRowItem } from './ledger';

const LEDGER_PAGE = 200;
/** The CSV is read in larger pages: it takes the whole ledger. */
const CSV_PAGE = 1000;

const ROW_STATE: Record<string, StateKind> = {
  done: 'done',
  failed: 'failure',
  invalid: 'invalid',
  prep_failed: 'failure',
  skipped: 'skipped',
  not_attempted: 'stopped',
  pending: 'queued',
};

/** "Stopped" says nothing about a molecule the screen never reached, and "Failed" nothing about a preparation: say which. */
const ROW_WORD: Partial<Record<string, () => string>> = {
  not_attempted: () => copy('results.problems.status_not_attempted'),
  prep_failed: () => copy('results.problems.status_prep_failed'),
};

interface RetryAnswer {
  message?: string;
  retrying?: number;
  launched?: boolean;
}

/** Keyed by the screen: the search and the filter of one screen's ledger do not carry over to another's (N088). */
export function RunProblemsPage() {
  return <ScreenRoute>{(id) => <RunProblems key={id} id={id} />}</ScreenRoute>;
}

function RunProblems({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'problems'>('all');
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const run = useQuery(runQuery(id));
  const ledger = useInfiniteQuery({
    queryKey: [...keys.runLedger(id), 'pages'],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }): Promise<LedgerPage> =>
      ledgerPageOf(
        unwrap(await api.GET('/api/runs/{id}/ledger', { params: { path: { id }, query: { limit: LEDGER_PAGE, ...(pageParam ? { cursor: pageParam } : {}) } } })) as LedgerDocLike,
      ),
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: STALE.live,
  });

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.run.problems.title') },
  ]);

  // "Retry failed molecules" forgets the retryable failures and continues the screen: say what the server will redo, and read the
  // ledger and the screen again (the screen runs now, and the rows it redoes leave the ledger).
  const retry = useMutation({
    mutationFn: async (): Promise<RetryAnswer> =>
      unwrap(await api.POST('/api/runs/{id}/retry', { params: { path: { id } }, body: { items: { all_retryable: true } } })) as RetryAnswer,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.runLedger(id) });
      void queryClient.invalidateQueries({ queryKey: keys.run(id) });
    },
  });

  // The whole ledger, a page at a time with the cursor, as the server's own CSVs are written (a header, one line per pair).
  const csv = useMutation({
    mutationFn: async () => {
      const rows: LedgerRowItem[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = ledgerPageOf(
          unwrap(await api.GET('/api/runs/{id}/ledger', { params: { path: { id }, query: { limit: CSV_PAGE, ...(cursor ? { cursor } : {}) } } })) as LedgerDocLike,
        );
        rows.push(...page.rows);
        if (!page.next || page.next === cursor) break;
        cursor = page.next;
      }
      saveTextFile(`ligandry_${id}_ledger.csv`, ledgerCsv(rows), 'text/csv;charset=utf-8');
    },
  });

  const pages = ledger.data?.pages;
  const allRows: LedgerRowItem[] = useMemo(() => pages?.flatMap((page) => page.rows) ?? [], [pages]);
  const total = pages?.[0]?.total ?? allRows.length;

  const retryableCount = useMemo(() => allRows.filter(rowIsRetryable).length, [allRows]);
  // Rows on a page not loaded yet may be retryable too; the server decides what the retry takes up.
  const canRetry = retryableCount > 0 || ledger.hasNextPage;

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((row) => {
      const flags = row.flags ?? (row.flag ? [row.flag] : []);
      const isProblem = row.status !== 'done' || flags.length > 0 || Boolean(row.reason ?? row.message);
      if (filterMode === 'problems' && !isProblem) return false;
      if (!q) return true;
      return (
        row.ligand.toLowerCase().includes(q) ||
        (row.engine ?? '').toLowerCase().includes(q) ||
        flags.some((f) => f.toLowerCase().includes(q)) ||
        (row.reason ?? row.message ?? '').toLowerCase().includes(q)
      );
    });
  }, [allRows, filterMode, search]);

  const filtering = Boolean(search.trim()) || filterMode === 'problems';
  const retryReason = run.data?.active ? copy('results.problems.retry_running') : !canRetry ? copy('results.problems.retry_none') : undefined;

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-run-problems={id}>
      <span className="sr-only">RUN.PROBLEMS</span>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="page-title">{copy('ui.run.problems.title')}</h1>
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
          <Button size="sm" onClick={() => csv.mutate()} loading={csv.isPending}>
            {copy('results.problems.download_csv')}
          </Button>
          <Button size="sm" onClick={() => retry.mutate()} loading={retry.isPending} disabledReason={retryReason}>
            {copy('ui.run.problems.retry')}
          </Button>
          <Link to="/screens/$id/results" params={{ id }} className="no-underline">
            <Button size="sm" variant="primary">
              {copy('ui.run.live.open_results')}
            </Button>
          </Link>
        </div>
      </div>

      {retry.data ? (
        <Banner
          kind="info"
          live="status"
          title={retry.data.message ?? copy('results.problems.retry_started')}
          actions={
            retry.data.launched ? (
              <Link to="/screens/$id" params={{ id }} className="text-sm text-ink underline underline-offset-2">
                {copy('results.partial.open_live')}
              </Link>
            ) : undefined
          }
        />
      ) : null}
      {retry.error ? <ErrorPanel alert error={asAppError(retry.error)} /> : null}
      {csv.error ? <ErrorPanel alert error={asAppError(csv.error)} /> : null}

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
        <>
          <p className="text-sm text-ink-3" data-ledger-count="">
            {filtering
              ? copy('results.problems.showing_filtered', { shown: formatCount(visibleRows.length), loaded: formatCount(allRows.length), total: formatCount(total) })
              : copy('ui.list.showing', { shown: formatCount(allRows.length), total: formatCount(total) })}
          </p>
          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.run.problems.title')}</caption>
              <thead>
                <tr className="border-b border-line-2 text-left legend">
                  <th scope="col" className="py-2 pr-3">{copy('ui.run.problems.col.ligand')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.run.problems.col.engine')}</th>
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
                    <tr key={ledgerRowKey(row)} className="border-b border-line last:border-0" data-ledger-row={row.ligand} data-ledger-engine={row.engine ?? undefined}>
                      <th scope="row" className="py-2 pr-3 text-left font-[500]">
                        <Link to="/screens/$id/results/$ligand" params={{ id, ligand: row.ligand }} className="no-underline hover:underline">
                          {row.ligand}
                        </Link>
                      </th>
                      <td className="py-2 pr-3">{row.engine ? <EngineChip engine={row.engine} /> : null}</td>
                      <td className="py-2 pr-3">
                        <StatusPill kind={ROW_STATE[row.status] ?? 'info'} word={ROW_WORD[row.status]?.()} />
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
          {ledger.hasNextPage ? (
            <div className="flex justify-center">
              <Button onClick={() => void ledger.fetchNextPage()} loading={ledger.isFetchingNextPage}>
                {copy('results.problems.show_more')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
