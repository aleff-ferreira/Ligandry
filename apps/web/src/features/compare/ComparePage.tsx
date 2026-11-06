// COMPARE (UX_SPEC 6.8, route /compare): side-by-side comparison of two screens with plan differences, Spearman
// correlation Figure, and matched molecule rows. Owner: W7, milestone M5.
import { useQuery } from '@tanstack/react-query';
import { asAppError, compareQuery } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, ErrorPanel, Figure, Skeleton, type FigureProps } from '../../shared/ui';

type FigureLike = FigureProps['figure'];

interface CompareTableRow {
  ligand: string;
  rank_a?: number | null;
  rank_b?: number | null;
  a?: FigureLike;
  b?: FigureLike;
  score_a?: FigureLike;
  score_b?: FigureLike;
}

export function ComparePage() {
  useBreadcrumb([{ label: copy('ui.compare_page.title') }]);
  const { data, error, isPending, refetch } = useQuery(compareQuery('run-finished', 'run-paused'));
  const doc = data as
    | (typeof data & {
        why_not?: string[];
        spearman?: FigureLike;
        differences?: Array<{ field: string; a: string; b: string }>;
        rows: CompareTableRow[] | { rows: CompareTableRow[] };
      })
    | undefined;
  const whyNot: string[] = doc?.why_not ?? (doc?.comparable?.banner ? [doc.comparable.banner] : []);
  const spearmanFig: FigureLike | null =
    doc?.spearman ??
    (typeof doc?.summary?.spearman === 'number'
      ? { state: 'value', value: doc.summary.spearman, basis: 'computed:spearman' }
      : null);
  const diffs: Array<{ field: string; a: string; b: string }> =
    doc?.differences ??
    (doc?.plan_diff?.changes ?? []).map((c) => ({
      field: c.label ?? c.path,
      a: String(c.before ?? ''),
      b: String(c.after ?? ''),
    }));
  const rowList: CompareTableRow[] = Array.isArray(doc?.rows) ? doc.rows : (doc?.rows?.rows ?? []);

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-compare-page="">
      <span className="sr-only">COMPARE</span>
      <h1 className="text-xl font-[600] text-ink">{copy('ui.compare_page.title')}</h1>

      {isPending ? (
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      ) : error || !data ? (
        <ErrorPanel
          error={asAppError(error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-3 border border-line-2 bg-surface-1 p-5">
            <div>
              <p className="text-sm font-[600] text-ink">
                {data.a.name} vs {data.b.name}
              </p>
              {whyNot.map((w: string) => (
                <p key={w} className="mt-1 text-sm text-ink-2">
                  {w}
                </p>
              ))}
            </div>
            {spearmanFig ? (
              <div className="text-right">
                <p className="text-xs text-ink-3">{copy('ui.compare_page.spearman')}</p>
                <Figure figure={spearmanFig} basis={spearmanFig.basis ?? 'computed:spearman'} kind="decimal" />
              </div>
            ) : null}
          </div>

          {diffs.length > 0 ? (
            <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5">
              <h2 className="text-base font-[600] text-ink">{copy('ui.compare_page.differences')}</h2>
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-line-2 text-left text-xs uppercase tracking-[0.02em] text-ink-3">
                    <th scope="col" className="py-2 pr-3">{copy('ui.compare_page.col.field')}</th>
                    <th scope="col" className="py-2 pr-3">{data.a.name}</th>
                    <th scope="col" className="py-2">{data.b.name}</th>
                  </tr>
                </thead>
                <tbody>
                  {diffs.map((d) => (
                    <tr key={d.field} className="border-b border-line last:border-0">
                      <th scope="row" className="py-2 pr-3 text-left font-[500]">
                        {d.field}
                      </th>
                      <td className="py-2 pr-3 text-ink-2">{d.a}</td>
                      <td className="py-2 text-ink-2">{d.b}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}

          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.compare_page.title')}</caption>
              <thead>
                <tr className="border-b border-line-2 text-left text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">
                  <th scope="col" className="py-2 pr-3">{copy('ui.compare_page.col.ligand')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.compare_page.col.rank_a')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.compare_page.col.rank_b')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.compare_page.col.score_a')}</th>
                  <th scope="col" className="py-2 text-right">{copy('ui.compare_page.col.score_b')}</th>
                </tr>
              </thead>
              <tbody>
                {rowList.map((row: CompareTableRow) => {
                  const figA = row.a ?? row.score_a;
                  const figB = row.b ?? row.score_b;
                  return (
                    <tr key={row.ligand} className="border-b border-line last:border-0" data-compare-row={row.ligand}>
                      <th scope="row" className="py-2 pr-3 text-left font-[500]">
                        {row.ligand}
                      </th>
                      <td className="num py-2 pr-3 text-right">{typeof row.rank_a === 'number' ? formatCount(row.rank_a) : null}</td>
                      <td className="num py-2 pr-3 text-right">{typeof row.rank_b === 'number' ? formatCount(row.rank_b) : null}</td>
                      <td className="py-2 pr-3 text-right">
                        {figA ? <Figure figure={figA} basis={figA.basis ?? `compare:a:${row.ligand}`} kind="energy" /> : null}
                      </td>
                      <td className="py-2 text-right">
                        {figB ? <Figure figure={figB} basis={figB.basis ?? `compare:b:${row.ligand}`} kind="energy" /> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
