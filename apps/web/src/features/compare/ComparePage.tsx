// COMPARE (UX_SPEC 6.8, route /compare): side-by-side comparison of two screens OR two engines within one screen,
// comparability gate banner (AC-COMPARE-01), replicate badge (AC-COMPARE-02), Spearman + Kendall tau-b, Top-20 Jaccard,
// selectivity/resistance classification, and largest rank movers.
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { asAppError, compareQuery, runsQuery } from '../../shared/api';
import { RankComparisonChart } from '../../shared/charts';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import {
  Banner,
  Button,
  ErrorPanel,
  Figure,
  Select,
  Skeleton,
  Tag,
  TextField,
  type FigureProps,
} from '../../shared/ui';

type FigureLike = FigureProps['figure'];
type CompareMode = 'screens' | 'engines';
type SelectivityFilter = 'all' | 'selective_a' | 'selective_b' | 'shared_top';

interface CompareTableRow {
  ligand: string;
  rank_a?: number | null;
  rank_b?: number | null;
  rank_change?: number | null;
  selectivity_class?: 'selective_a' | 'selective_b' | 'shared_top' | 'neutral' | string;
  a?: FigureLike;
  b?: FigureLike;
  score_a?: FigureLike;
  score_b?: FigureLike;
  delta?: FigureLike | null;
}

function readCompareParams(): {
  a: string;
  b: string;
  mode: CompareMode;
  x: string;
  y: string;
} {
  if (typeof window === 'undefined') {
    return { a: 'run-finished', b: 'run-paused', mode: 'screens', x: '', y: '' };
  }
  const sp = new URLSearchParams(window.location.search);
  const rawMode = sp.get('mode');
  return {
    a: sp.get('a') || 'run-finished',
    b: sp.get('b') || 'run-paused',
    mode: rawMode === 'engines' ? 'engines' : 'screens',
    x: sp.get('x') || '',
    y: sp.get('y') || '',
  };
}

export function ComparePage() {
  useBreadcrumb([{ label: copy('ui.compare_page.title') }]);
  const initial = useMemo(() => readCompareParams(), []);
  const [mode, setMode] = useState<CompareMode>(initial.mode);
  const [runA, setRunA] = useState(initial.a);
  const [runB, setRunB] = useState(initial.b);
  const [engineX, setEngineX] = useState(initial.x);
  const [engineY, setEngineY] = useState(initial.y);
  const [selectivityFilter, setSelectivityFilter] = useState<SelectivityFilter>('all');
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

  // Discover engines available on runA when in intra-screen engine mode
  const runAEngines = useMemo(() => {
    const match = (runs.data ?? []).find((r) => r.id === runA) as
      | { engines?: Array<string | { id?: string; engine_id?: string }> }
      | undefined;
    const extracted = (match?.engines ?? [])
      .map((e) => (typeof e === 'string' ? e : (e.id ?? e.engine_id ?? '')))
      .filter((s): s is string => Boolean(s));
    return extracted;
  }, [runs.data, runA]);

  useEffect(() => {
    if (mode !== 'engines') return;
    if (runAEngines.length >= 2) {
      if (!engineX || !runAEngines.includes(engineX)) {
        setEngineX(runAEngines[0]!);
      }
      if (!engineY || !runAEngines.includes(engineY) || engineY === (engineX || runAEngines[0])) {
        const second = runAEngines.find((e) => e !== (engineX || runAEngines[0])) ?? runAEngines[1]!;
        setEngineY(second);
      }
    }
  }, [mode, runAEngines, engineX, engineY]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (
      mode === 'screens' &&
      runA === 'run-finished' &&
      runB === 'run-paused' &&
      !window.location.search
    ) {
      return;
    }
    const sp = new URLSearchParams();
    sp.set('a', runA);
    sp.set('b', mode === 'engines' ? runA : runB);
    if (mode === 'engines') {
      sp.set('mode', 'engines');
      if (engineX) sp.set('x', engineX);
      if (engineY) sp.set('y', engineY);
    }
    const next = `?${sp.toString()}`;
    if (window.location.search !== next) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${next}`);
    }
  }, [mode, runA, runB, engineX, engineY]);

  const sameRunInScreenMode = mode === 'screens' && runA === runB;
  const singleEngineInEngineMode =
    mode === 'engines' && runAEngines.length === 1;
  const sameEngineInEngineMode =
    mode === 'engines' && Boolean(engineX) && Boolean(engineY) && engineX === engineY;

  const queryTargetB = mode === 'engines' ? runA : runB;
  const canQuery =
    !sameRunInScreenMode && !singleEngineInEngineMode && !sameEngineInEngineMode;

  const { data, error, isPending, refetch } = useQuery({
    ...compareQuery(
      runA,
      queryTargetB,
      mode === 'engines'
        ? { mode: 'engines', x: engineX || undefined, y: engineY || undefined }
        : { mode: 'screens' },
    ),
    enabled: canQuery,
  });

  const doc = data as
    | (Omit<NonNullable<typeof data>, 'a' | 'b'> & {
        a: { id?: string; name: string; engine?: string };
        b: { id?: string; name: string; engine?: string };
        available_engines?: { a?: string[]; b?: string[] };
        comparable?:
          | boolean
          | { ok?: boolean; verdict?: string; banner?: string | null; is_replicate?: boolean };
        replicates?: boolean;
        is_replicate?: boolean;
        why_not?: string[];
        spearman?: FigureLike;
        summary?: {
          spearman?: number | null;
          kendall_tau?: number | null;
          n?: number;
          top20_overlap?: number;
          top20_jaccard?: number | null;
          selective_a_count?: number;
          selective_b_count?: number;
          shared_top_count?: number;
        };
        movers?: Array<{ ligand: string; rank_change: number }>;
        differences?: Array<{ field: string; a: string; b: string }>;
        rows: CompareTableRow[] | { rows: CompareTableRow[] };
      })
    | undefined;

  const engineOptions = useMemo(() => {
    const list =
      doc?.available_engines?.a && doc.available_engines.a.length > 0
        ? doc.available_engines.a
        : runAEngines.length > 0
          ? runAEngines
          : ['autodock-gpu', 'gnina'];
    return list.map((e) => ({ value: e, label: e }));
  }, [doc?.available_engines?.a, runAEngines]);

  const effectiveEngineX = engineX || doc?.a?.engine || engineOptions[0]?.value || '';
  const effectiveEngineY =
    engineY ||
    doc?.b?.engine ||
    engineOptions.find((o) => o.value !== effectiveEngineX)?.value ||
    engineOptions[0]?.value ||
    '';

  const scoresComparable =
    typeof doc?.comparable === 'boolean'
      ? doc.comparable
      : typeof doc?.comparable === 'object' && doc.comparable !== null
        ? doc.comparable.verdict === 'scores' || Boolean(doc.comparable.ok)
        : false;
  const isReplicate = Boolean(
    doc?.replicates ||
      doc?.is_replicate ||
      (typeof doc?.comparable === 'object' &&
        doc.comparable !== null &&
        doc.comparable.is_replicate),
  );
  const whyNot: string[] =
    doc?.why_not ??
    (typeof doc?.comparable === 'object' && doc?.comparable?.banner
      ? [doc.comparable.banner]
      : []);
  const spearmanFig: FigureLike | null =
    doc?.spearman ??
    (typeof doc?.summary?.spearman === 'number'
      ? { state: 'value', value: doc.summary.spearman, basis: 'computed:spearman' }
      : null);
  const kendallFig: FigureLike | null =
    typeof doc?.summary?.kendall_tau === 'number'
      ? { state: 'value', value: doc.summary.kendall_tau, basis: 'computed:kendall_tau' }
      : null;

  const diffs: Array<{ field: string; a: string; b: string }> =
    doc?.differences ??
    (doc?.plan_diff?.changes ?? []).map((c) => ({
      field: c.label ?? c.path,
      a: String(c.before ?? ''),
      b: String(c.after ?? ''),
    }));
  const rowList: CompareTableRow[] = Array.isArray(doc?.rows)
    ? doc.rows
    : (doc?.rows?.rows ?? []);

  const selACount = useMemo(
    () => rowList.filter((r) => r.selectivity_class === 'selective_a').length,
    [rowList],
  );
  const selBCount = useMemo(
    () => rowList.filter((r) => r.selectivity_class === 'selective_b').length,
    [rowList],
  );
  const sharedTopCount = useMemo(
    () => rowList.filter((r) => r.selectivity_class === 'shared_top').length,
    [rowList],
  );
  const hasSelectivityClasses = selACount + selBCount + sharedTopCount > 0;
  const showDeltaScore =
    scoresComparable && rowList.some((r) => r.delta !== null && r.delta !== undefined);

  const filteredRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rowList.filter((r) => {
      if (needle && !r.ligand.toLowerCase().includes(needle)) return false;
      if (selectivityFilter !== 'all' && r.selectivity_class !== selectivityFilter) {
        return false;
      }
      return true;
    });
  }, [rowList, query, selectivityFilter]);

  const chartPoints = useMemo(
    () =>
      filteredRows
        .filter(
          (r): r is CompareTableRow & { rank_a: number; rank_b: number } =>
            typeof r.rank_a === 'number' && typeof r.rank_b === 'number',
        )
        .map((r) => ({ ligand: r.ligand, rankA: r.rank_a, rankB: r.rank_b })),
    [filteredRows],
  );

  const nonZeroMovers = useMemo(
    () =>
      (doc?.movers ?? []).filter(
        (m) => typeof m.rank_change === 'number' && m.rank_change !== 0,
      ),
    [doc?.movers],
  );

  const runOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of runs.data ?? []) map.set(r.id, r.name);
    if (!map.has(runA)) map.set(runA, data?.a?.name ?? runA);
    if (!map.has(runB)) map.set(runB, data?.b?.name ?? runB);
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  }, [runs.data, runA, runB, data?.a?.name, data?.b?.name]);

  const labelA =
    mode === 'engines' && doc?.a?.engine
      ? `${doc.a.name} (${doc.a.engine})`
      : (data?.a?.name ?? runA);
  const labelB =
    mode === 'engines' && doc?.b?.engine
      ? `${doc.b.name} (${doc.b.engine})`
      : (data?.b?.name ?? runB);

  return (
    <div
      className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6"
      data-compare-page=""
    >
      <span className="sr-only">COMPARE</span>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-[600] text-ink">
              {copy('ui.compare_page.title')}
            </h1>
            {isReplicate ? (
              <Tag tone="strong">{copy('results.compare.replicate_badge')}</Tag>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5" data-compare-modes="">
            <Button
              size="sm"
              variant={mode === 'screens' ? 'primary' : 'secondary'}
              onClick={() => setMode('screens')}
            >
              {copy('results.compare.mode_screens')}
            </Button>
            <Button
              size="sm"
              variant={mode === 'engines' ? 'primary' : 'secondary'}
              onClick={() => setMode('engines')}
            >
              {copy('results.compare.mode_engines')}
            </Button>
          </div>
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
          {mode === 'screens' ? (
            <>
              <div className="w-52">
                <Select
                  label={copy('results.compare.run_a')}
                  value={runA}
                  onChange={setRunA}
                  options={runOptions}
                />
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
                <Select
                  label={copy('results.compare.run_b')}
                  value={runB}
                  onChange={setRunB}
                  options={runOptions}
                />
              </div>
            </>
          ) : (
            <>
              <div className="w-52">
                <Select
                  label={copy('results.compare.run_a')}
                  value={runA}
                  onChange={setRunA}
                  options={runOptions}
                />
              </div>
              <div className="w-40">
                <Select
                  label={copy('results.compare.engine_x')}
                  value={effectiveEngineX}
                  onChange={setEngineX}
                  options={engineOptions}
                />
              </div>
              <Button
                size="sm"
                onClick={() => {
                  setEngineX(effectiveEngineY);
                  setEngineY(effectiveEngineX);
                }}
              >
                {copy('results.compare.swap')}
              </Button>
              <div className="w-40">
                <Select
                  label={copy('results.compare.engine_y')}
                  value={effectiveEngineY}
                  onChange={setEngineY}
                  options={engineOptions}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {sameRunInScreenMode ? (
        <Banner kind="info" title={copy('results.compare.same_run')} />
      ) : singleEngineInEngineMode ? (
        <Banner kind="info" title={copy('results.compare.single_engine_run')} />
      ) : sameEngineInEngineMode ? (
        <Banner kind="info" title={copy('results.compare.same_engine')} />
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
          {!scoresComparable || whyNot.length > 0 ? (
            <Banner kind="heads_up" title={copy('results.compare.not_comparable_title')}>
              {whyNot.length > 0
                ? whyNot.join(' ')
                : copy('results.compare.not_comparable_default')}
            </Banner>
          ) : null}

          <div
            className="flex flex-wrap items-center justify-between gap-4 rounded-3 border border-line-2 bg-surface-1 p-5"
            data-compare-summary=""
          >
            <div>
              <p className="text-sm font-[600] text-ink">
                {labelA} vs {labelB}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-6">
              {spearmanFig ? (
                <div className="text-right">
                  <p className="text-xs text-ink-3">
                    {copy('ui.compare_page.spearman')}
                  </p>
                  <Figure
                    figure={spearmanFig}
                    basis={spearmanFig.basis ?? 'computed:spearman'}
                    kind="decimal"
                    decimals={3}
                  />
                </div>
              ) : null}
              {kendallFig ? (
                <div className="text-right">
                  <p className="text-xs text-ink-3">
                    {copy('results.compare.kendall_tau')}
                  </p>
                  <Figure
                    figure={kendallFig}
                    basis={kendallFig.basis ?? 'computed:kendall_tau'}
                    kind="decimal"
                    decimals={3}
                  />
                </div>
              ) : null}
              {typeof doc?.summary?.top20_overlap === 'number' ? (
                <div className="text-right">
                  <p className="text-xs text-ink-3">
                    {copy('results.compare.top20_overlap')}
                  </p>
                  <p className="num text-sm font-[600] text-ink">
                    {formatCount(doc.summary.top20_overlap)}
                  </p>
                </div>
              ) : null}
              {typeof doc?.summary?.top20_jaccard === 'number' ? (
                <div className="text-right">
                  <p className="text-xs text-ink-3">
                    {copy('results.compare.top20_jaccard')}
                  </p>
                  <p className="num text-sm font-[600] text-ink">
                    {formatDecimal(doc.summary.top20_jaccard, 2)}
                  </p>
                </div>
              ) : null}
            </div>
          </div>

          {chartPoints.length > 0 ? (
            <RankComparisonChart nameA={labelA} nameB={labelB} points={chartPoints} />
          ) : null}

          {nonZeroMovers.length > 0 ? (
            <section
              className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-4"
              data-compare-movers=""
            >
              <h2 className="text-xs font-[600] uppercase tracking-[0.02em] text-ink-3">
                {copy('results.compare.movers_title')}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {nonZeroMovers.map((m) => {
                  const active = query.trim().toLowerCase() === m.ligand.toLowerCase();
                  const shift =
                    m.rank_change > 0
                      ? `+${formatCount(m.rank_change)}`
                      : formatCount(m.rank_change);
                  return (
                    <Button
                      key={m.ligand}
                      size="sm"
                      variant={active ? 'primary' : 'secondary'}
                      onClick={() => setQuery(active ? '' : m.ligand)}
                    >
                      {`${m.ligand} (${shift})`}
                    </Button>
                  );
                })}
              </div>
            </section>
          ) : null}

          {diffs.length > 0 ? (
            <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5">
              <h2 className="text-base font-[600] text-ink">
                {copy('ui.compare_page.differences')}
              </h2>
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-line-2 text-left text-xs uppercase tracking-[0.02em] text-ink-3">
                    <th scope="col" className="py-2 pr-3">
                      {copy('ui.compare_page.col.field')}
                    </th>
                    <th scope="col" className="py-2 pr-3">
                      {labelA}
                    </th>
                    <th scope="col" className="py-2">
                      {labelB}
                    </th>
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

          {hasSelectivityClasses ? (
            <div
              className="flex flex-wrap items-center gap-2"
              data-compare-selectivity-filter=""
            >
              <Button
                size="sm"
                variant={selectivityFilter === 'all' ? 'primary' : 'secondary'}
                onClick={() => setSelectivityFilter('all')}
              >
                {copy('results.compare.filter_all', {
                  count: formatCount(rowList.length),
                })}
              </Button>
              <Button
                size="sm"
                variant={selectivityFilter === 'selective_a' ? 'primary' : 'secondary'}
                onClick={() => setSelectivityFilter('selective_a')}
              >
                {copy('results.compare.filter_sel_a', {
                  count: formatCount(selACount),
                })}
              </Button>
              <Button
                size="sm"
                variant={selectivityFilter === 'selective_b' ? 'primary' : 'secondary'}
                onClick={() => setSelectivityFilter('selective_b')}
              >
                {copy('results.compare.filter_sel_b', {
                  count: formatCount(selBCount),
                })}
              </Button>
              <Button
                size="sm"
                variant={selectivityFilter === 'shared_top' ? 'primary' : 'secondary'}
                onClick={() => setSelectivityFilter('shared_top')}
              >
                {copy('results.compare.filter_shared_top', {
                  count: formatCount(sharedTopCount),
                })}
              </Button>
            </div>
          ) : null}

          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.compare_page.title')}</caption>
              <thead>
                <tr className="border-b border-line-2 text-left text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">
                  <th scope="col" className="py-2 pr-3">
                    {copy('ui.compare_page.col.ligand')}
                  </th>
                  {hasSelectivityClasses ? (
                    <th scope="col" className="py-2 pr-3">
                      {copy('results.compare.col_selectivity')}
                    </th>
                  ) : null}
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy('ui.compare_page.col.rank_a')}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy('ui.compare_page.col.rank_b')}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy('results.compare.col_delta_rank')}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy('ui.compare_page.col.score_a')}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy('ui.compare_page.col.score_b')}
                  </th>
                  {showDeltaScore ? (
                    <th scope="col" className="py-2 text-right">
                      {copy('results.compare.col_delta_score')}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row: CompareTableRow) => {
                  const figA = row.a ?? row.score_a;
                  const figB = row.b ?? row.score_b;
                  const deltaRank =
                    typeof row.rank_a === 'number' && typeof row.rank_b === 'number'
                      ? row.rank_b - row.rank_a
                      : null;
                  return (
                    <tr
                      key={row.ligand}
                      className="border-b border-line last:border-0"
                      data-compare-row={row.ligand}
                    >
                      <th scope="row" className="py-2 pr-3 text-left font-[500]">
                        {row.ligand}
                      </th>
                      {hasSelectivityClasses ? (
                        <td className="py-2 pr-3">
                          {row.selectivity_class === 'selective_a' ? (
                            <Tag tone="strong">{copy('results.compare.badge_sel_a')}</Tag>
                          ) : row.selectivity_class === 'selective_b' ? (
                            <Tag tone="strong">{copy('results.compare.badge_sel_b')}</Tag>
                          ) : row.selectivity_class === 'shared_top' ? (
                            <Tag tone="neutral">
                              {copy('results.compare.badge_shared_top')}
                            </Tag>
                          ) : (
                            <span className="text-xs text-ink-3">
                              {copy('results.molecule.plif_none')}
                            </span>
                          )}
                        </td>
                      ) : null}
                      <td className="num py-2 pr-3 text-right">
                        {typeof row.rank_a === 'number' ? formatCount(row.rank_a) : null}
                      </td>
                      <td className="num py-2 pr-3 text-right">
                        {typeof row.rank_b === 'number' ? formatCount(row.rank_b) : null}
                      </td>
                      <td className="num py-2 pr-3 text-right text-ink-2">
                        {deltaRank !== null
                          ? deltaRank > 0
                            ? `+${formatCount(deltaRank)}`
                            : formatCount(deltaRank)
                          : null}
                      </td>
                      <td className="py-2 pr-3 text-right">
                        {figA ? (
                          <Figure
                            figure={figA}
                            basis={figA.basis ?? `compare:a:${row.ligand}`}
                            kind={figA.unit === 'kcal/mol' ? 'energy' : 'generic'}
                          />
                        ) : null}
                      </td>
                      <td className="py-2 pr-3 text-right">
                        {figB ? (
                          <Figure
                            figure={figB}
                            basis={figB.basis ?? `compare:b:${row.ligand}`}
                            kind={figB.unit === 'kcal/mol' ? 'energy' : 'generic'}
                          />
                        ) : null}
                      </td>
                      {showDeltaScore ? (
                        <td className="py-2 text-right">
                          {row.delta ? (
                            <Figure
                              figure={row.delta}
                              basis={row.delta.basis ?? `compare:delta:${row.ligand}`}
                              kind={row.delta.unit === 'kcal/mol' ? 'energy' : 'generic'}
                            />
                          ) : null}
                        </td>
                      ) : null}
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
