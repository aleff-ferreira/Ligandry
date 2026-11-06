// RUN.PROBLEMS (UX_SPEC 6.2, route /screens/$id/problems): molecule ledger and problem rows with audited free bonds,
// engine confirmation, flags, and retry action. Owner: W8, milestone M2.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, asAppError, keys, runLedgerQuery, runQuery } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, ErrorPanel, Figure, Skeleton, StatusPill, Tag, type FigureProps, type StateKind } from '../../shared/ui';

const ROW_STATE: Record<string, StateKind> = {
  done: 'done',
  failed: 'failure',
  skipped: 'skipped',
  pending: 'queued',
};

export function RunProblemsPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const queryClient = useQueryClient();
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
  const rows: Array<{
    ligand: string;
    status: string;
    free_bonds?: FigureProps['figure'];
    engine_confirmed?: number | null;
    flags?: string[];
    flag?: string | null;
    reason?: string | null;
    message?: string | null;
  }> = Array.isArray(rawRows) ? rawRows : (rawRows?.rows ?? []);

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-run-problems={id}>
      <span className="sr-only">RUN.PROBLEMS</span>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-[600] text-ink">{copy('ui.run.problems.title')}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => retry.mutate()} loading={retry.isPending}>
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
              {rows.map((row) => (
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
                      {(row.flags ?? (row.flag ? [row.flag] : [])).map((f: string) => (
                        <Tag key={f}>
                          <span className="mono">{f}</span>
                        </Tag>
                      ))}
                    </span>
                  </td>
                  <td className="py-2 text-ink-2">{row.reason ?? row.message ?? null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
