// COMPARE (UX_SPEC 6.8, route /compare): side-by-side comparison of two screens with URL-synced run pickers (?a=&b=),
// comparability gate banner (AC-COMPARE-01), replicate badge (AC-COMPARE-02), plan diff, Spearman Figure, and rows.
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { asAppError, compareQuery, runsQuery } from '../../shared/api';
import { RankComparisonChart } from '../../shared/charts';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import { Banner, Button, ErrorPanel, Figure, Select, Skeleton, Tag, TextField, type FigureProps } from '../../shared/ui';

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

function readCompareParams(): { a: string; b: string } {
  if (typeof window === 'undefined') return { a: 'run-finished', b: 'run-paused' };
  const sp = new URLSearchParams(window.location.search);
  return {
    a: sp.get('a') || 'run-finished',
    b: sp.get('b') || 'run-paused',
  };
}

export function ComparePage() {
  useBreadcrumb([{ label: copy('ui.compare_page.title') }]);
  const initial = useMemo(() => readCompareParams(), []);
  const [runA, setRunA] = useState(initial.a);
  const [runB, setRunB] = useState(initial.b);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const runs = useQuery(runsQuery());

  useEffect(() => {
    const list = runs.data ?? [];
    if (list.length >= 2 && initial.a === 'run-finished' && initial.b === 'run-paused') {
      const hasFinished = list.some((r) => r.id === 'run-finished');
      const hasPaused = list.some((r) => r.id === 'run-paused');
      if (!hasFinished || !hasPaused) {
        setRunA(list[0]!.id);
        setRunB(list[1]!.id);
      }
    }
  }, [runs.data, initial.a, initial.b]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (runA === 'run-finished' && runB === 'run-paused' && !window.location.search) return;
    const sp = new URLSearchParams();
    sp.set('a', runA);
    sp.set('b', runB);
    const next = `?${sp.toString()}`;
    if (window.location.search !== next) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${next}`);
    }
  }, [runA, runB]);

  const sameRun = runA === runB;
  const { data, error, isPending, refetch } = useQuery({ ...compareQuery(runA, runB), enabled: !sameRun });

  const doc = data as
    | (typeof data & {
        comparable?: boolean | { ok?: boolean; banner?: string; is_replicate?: boolean };
        is_replicate?: boolean;
        why_not?: string[];
        spearman?: FigureLike;
        differences?: Array<{ field: string; a: string; b: string }>;
        rows: CompareTableRow[] | { rows: CompareTableRow[] };
      })
    | undefined;

  const isComparable =
    typeof doc?.comparable === 'boolean'
      ? doc.comparable
      : typeof doc?.comparable === 'object' && doc.comparable !== null
        ? Boolean((doc.comparable as { ok?: boolean }).ok)
        : true;
  const isReplicate = Boolean(
    doc?.is_replicate || (typeof doc?.comparable === 'object' && doc.comparable !== null && (doc.comparable as { is_replicate?: boolean }).is_replicate),
  );
  const whyNot: string[] =
    doc?.why_not ??
    (typeof doc?.comparable === 'object' && doc?.comparable?.banner ? [doc.comparable.banner] : []);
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

  const filteredRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? rowList.filter((r) => r.ligand.toLowerCase().includes(needle)) : rowList;
  }, [rowList, query]);

  const chartPoints = useMemo(
    () =>
      filteredRows
        .filter((r): r is CompareTableRow & { rank_a: number; rank_b: number } => typeof r.rank_a === 'number' && typeof r.rank_b === 'number')
        .map((r) => ({ ligand: r.ligand, rankA: r.rank_a, rankB: r.rank_b })),
    [filteredRows],
  );

  const runOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of runs.data ?? []) map.set(r.id, r.name);
    if (!map.has(runA)) map.set(runA, data?.a?.name ?? runA);
    if (!map.has(runB)) map.set(runB, data?.b?.name ?? runB);
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  }, [runs.data, runA, runB, data?.a?.name, data?.b?.name]);

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-compare-page="">
      <span className="sr-only">COMPARE</span>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-[600] text-ink">{copy('ui.compare_page.title')}</h1>
          {isReplicate ? <Tag tone="strong">{copy('results.compare.replicate_badge')}</Tag> : null}
        </div>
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
          <div className="w-52">
            <Select label={copy('results.compare.run_a')} value={runA} onChange={setRunA} options={runOptions} />
          </div>
          <Button
            size="sm"
            onClick={() => {
              setRunA(runB);
              setRunB(runA);
            }}
          >
            {copy('results.compare.swap')}
          </Button>
          <div className="w-52">
            <Select label={copy('results.compare.run_b')} value={runB} onChange={setRunB} options={runOptions} />
          </div>
        </div>
      </div>

      {sameRun ? (
        <Banner kind="info" title={copy('results.compare.same_run')} />
      ) : isPending ? (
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
          {!isComparable || whyNot.length > 0 ? (
            <Banner kind="heads_up" title={copy('results.compare.not_comparable_title')}>
              {whyNot.length > 0 ? whyNot.join(' ') : copy('results.compare.not_comparable_default')}
            </Banner>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-3 border border-line-2 bg-surface-1 p-5">
            <div>
              <p className="text-sm font-[600] text-ink">
                {data.a.name} vs {data.b.name}
              </p>
            </div>
            {spearmanFig ? (
              <div className="text-right">
                <p className="text-xs text-ink-3">{copy('ui.compare_page.spearman')}</p>
                <Figure figure={spearmanFig} basis={spearmanFig.basis ?? 'computed:spearman'} kind="decimal" decimals={3} />
              </div>
            ) : null}
          </div>

          {chartPoints.length > 0 ? (
            <RankComparisonChart nameA={data.a.name} nameB={data.b.name} points={chartPoints} />
          ) : null}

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
                  <th scope="col" className="py-2 pr-3 text-right">{copy('results.compare.col_delta_rank')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.compare_page.col.score_a')}</th>
                  <th scope="col" className="py-2 text-right">{copy('ui.compare_page.col.score_b')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row: CompareTableRow) => {
                  const figA = row.a ?? row.score_a;
                  const figB = row.b ?? row.score_b;
                  const deltaRank =
                    typeof row.rank_a === 'number' && typeof row.rank_b === 'number' ? row.rank_b - row.rank_a : null;
                  return (
                    <tr key={row.ligand} className="border-b border-line last:border-0" data-compare-row={row.ligand}>
                      <th scope="row" className="py-2 pr-3 text-left font-[500]">
                        {row.ligand}
                      </th>
                      <td className="num py-2 pr-3 text-right">{typeof row.rank_a === 'number' ? formatCount(row.rank_a) : null}</td>
                      <td className="num py-2 pr-3 text-right">{typeof row.rank_b === 'number' ? formatCount(row.rank_b) : null}</td>
                      <td className="num py-2 pr-3 text-right text-ink-2">
                        {deltaRank !== null ? (deltaRank > 0 ? `+${formatCount(deltaRank)}` : formatCount(deltaRank)) : null}
                      </td>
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
