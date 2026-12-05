// COMPARE (UX_SPEC 6.8, route /compare): side-by-side comparison of two screens OR two engines within one screen,
// comparability gate banner (AC-COMPARE-01), replicate badge (AC-COMPARE-02), Spearman + Kendall tau-b, Top-20 Jaccard,
// selectivity/resistance classification, and largest rank movers.
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { asAppError, capNote, compareQuery, coverage, keys, runsQuery, type RunRow } from '../../shared/api';
import { RankComparisonChart } from '../../shared/charts';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { RUN_POLL_MS, RunStateNotice, resultsPollInterval, runPhase, useReadAgainWhenSettled } from '../../shared/run-state';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import {
  Banner,
  Button,
  EmptyState,
  ErrorPanel,
  Figure,
  Select,
  Skeleton,
  Tag,
  TextField,
  type FigureProps,
} from '../../shared/ui';

type FigureLike = FigureProps['figure'];
type CompareMode = 'screens' | 'engines' | 'replicates' | 'poses';
type SelectivityFilter = 'all' | 'selective_a' | 'selective_b' | 'shared_top';

interface ReplicateLigandRow {
  ligand: string;
  engine: string;
  n_seeds?: number;
  n_converged?: number;
  convergence_rate?: number | null;
  mean?: number | null;
  sd?: number | null;
  median?: number | null;
  iqr?: number | null;
  pose_stability_rate?: number | null;
  median_pairwise_rmsd_A?: number | null;
}

interface ReplicateSummaryDoc {
  seed_runs?: Array<{ run_id: string; name?: string; status?: string }>;
  per_ligand?: ReplicateLigandRow[];
  summary?: {
    n_runs?: number;
    n_ligands?: number;
    mean_convergence_rate?: number | null;
    mean_pose_stability_rate?: number | null;
    median_pairwise_rmsd_A?: number | null;
  };
}

interface PoseRescoreSummaryRow {
  rescore_id: string;
  ligand: string;
  source_engine: string;
  pose_rank: number;
  treatments: Array<{
    id: string;
    label?: string;
    vina_affinity?: FigureLike;
    delta_vina_kcal?: number | null;
    water_contacts?: { min_water_dist_A?: number | null; clash_count?: number };
  }>;
}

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

/** Whether any of the screens named is still running (queued or running; a paused one does not move). */
function anyScreenRunning(rows: readonly RunRow[], ids: readonly string[]): boolean {
  return rows.some((r) => ids.includes(r.id) && resultsPollInterval(runPhase(r)) !== false);
}

function readCompareParams(): {
  a: string;
  b: string;
  mode: CompareMode;
  x: string;
  y: string;
} {
  if (typeof window === 'undefined') {
    return { a: '', b: '', mode: 'screens', x: '', y: '' };
  }
  const sp = new URLSearchParams(window.location.search);
  const rawMode = sp.get('mode');
  const mode: CompareMode =
    rawMode === 'engines' || rawMode === 'replicates' || rawMode === 'poses' ? rawMode : 'screens';
  return {
    // The screens a link names; without one the page opens on the first two screens of the list (below), never on demo ids.
    a: sp.get('a') || '',
    b: sp.get('b') || '',
    mode,
    x: sp.get('x') || '',
    y: sp.get('y') || '',
  };
}

export function ComparePage() {
  useBreadcrumb([{ label: copy('ui.compare_page.title') }]);
  const navigate = useNavigate();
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

  // A screen that is still running changes what the comparison says: the page follows it while it runs and names it (F203).
  const runs = useQuery({
    ...runsQuery(),
    refetchInterval: (query) => {
      const raw = query.state.data as RunRow[] | { rows?: RunRow[] } | undefined;
      return anyScreenRunning(Array.isArray(raw) ? raw : (raw?.rows ?? []), [runA, runB]) ? RUN_POLL_MS : false;
    },
  });
  const comparedRows = (runs.data ?? []).filter((r) => r.id === runA || (mode !== 'engines' && r.id === runB));
  const pairRunning = anyScreenRunning(comparedRows, [runA, runB]);
  useReadAgainWhenSettled(pairRunning, [[...keys.all, 'compare'], keys.runs()]);

  // Open on the first two screens of the list unless a link named them. With fewer than two screens there is nothing to choose
  // from: the page says so (below) instead of asking the server for screens that do not exist (F214).
  useEffect(() => {
    const list = runs.data ?? [];
    if (list.length === 0 || (runA && runB)) return;
    const a = runA || list[0]!.id;
    const b = runB || (list.find((r) => r.id !== a)?.id ?? '');
    if (a !== runA) setRunA(a);
    if (b !== runB) setRunB(b);
  }, [runs.data, runA, runB]);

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
    if (typeof window === 'undefined' || !runA) return;
    const sp = new URLSearchParams();
    sp.set('a', runA);
    const other = mode === 'engines' ? runA : runB;
    if (other) sp.set('b', other);
    if (mode !== 'screens') {
      sp.set('mode', mode);
      if (mode === 'engines') {
        if (engineX) sp.set('x', engineX);
        if (engineY) sp.set('y', engineY);
      }
    }
    const next = `?${sp.toString()}`;
    if (window.location.search !== next) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${next}`);
    }
  }, [mode, runA, runB, engineX, engineY]);

  // Comparing needs two screens (one with two engines, for the engine view). Fewer is not an error to ask the server about.
  const screenCount = (runs.data ?? []).length;
  const tooFewScreens = !runs.isPending && !runs.error && (screenCount === 0 || (mode !== 'engines' && screenCount < 2));
  const sameRunInScreenMode = mode === 'screens' && Boolean(runA) && runA === runB;
  const singleEngineInEngineMode =
    mode === 'engines' && runAEngines.length === 1;
  const sameEngineInEngineMode =
    mode === 'engines' && Boolean(engineX) && Boolean(engineY) && engineX === engineY;

  const queryTargetB = mode === 'engines' ? runA : runB;
  const canQuery =
    !tooFewScreens &&
    Boolean(runA) &&
    Boolean(queryTargetB) &&
    !sameRunInScreenMode &&
    !singleEngineInEngineMode &&
    !sameEngineInEngineMode;

  const { data, error, isPending, refetch } = useQuery({
    ...compareQuery(
      runA,
      queryTargetB,
      mode === 'engines'
        ? { mode: 'engines', x: engineX || undefined, y: engineY || undefined }
        : { mode },
    ),
    enabled: canQuery,
    refetchInterval: pairRunning ? RUN_POLL_MS : false,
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
        replicate_summary?: ReplicateSummaryDoc | null;
        pose_rescores?: { a?: PoseRescoreSummaryRow[]; b?: PoseRescoreSummaryRow[] } | null;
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

  // The server counts the classes over every row of the comparison; the table holds the rows up to the cap (F202), so a count of the held rows is only the fallback.
  const selACount = useMemo(
    () => doc?.summary?.selective_a_count ?? rowList.filter((r) => r.selectivity_class === 'selective_a').length,
    [doc?.summary?.selective_a_count, rowList],
  );
  const selBCount = useMemo(
    () => doc?.summary?.selective_b_count ?? rowList.filter((r) => r.selectivity_class === 'selective_b').length,
    [doc?.summary?.selective_b_count, rowList],
  );
  const sharedTopCount = useMemo(
    () => doc?.summary?.shared_top_count ?? rowList.filter((r) => r.selectivity_class === 'shared_top').length,
    [doc?.summary?.shared_top_count, rowList],
  );
  const cappedRows = capNote(doc?.rows, 'controls');
  const allRowsCount = coverage(doc?.rows)?.total ?? rowList.length;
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
    if (runA && !map.has(runA)) map.set(runA, data?.a?.name ?? runA);
    if (runB && !map.has(runB)) map.set(runB, data?.b?.name ?? runB);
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
            <h1 className="page-title">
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
            <Button
              size="sm"
              variant={mode === 'replicates' ? 'primary' : 'secondary'}
              onClick={() => setMode('replicates')}
            >
              {copy('results.compare.mode_replicates')}
            </Button>
            <Button
              size="sm"
              variant={mode === 'poses' ? 'primary' : 'secondary'}
              onClick={() => setMode('poses')}
            >
              {copy('results.compare.mode_poses')}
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
          {mode !== 'engines' ? (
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

      {comparedRows.map((r) => (
        <RunStateNotice key={r.id} id={r.id} run={r} named />
      ))}

      {runs.error ? (
        <ErrorPanel
          error={asAppError(runs.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void runs.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : tooFewScreens ? (
        <EmptyState
          illustration="no-results"
          sentence={copy('results.compare.too_few', { count: screenCount })}
          action={
            <Button variant="primary" onClick={() => void navigate({ to: '/screens/new' })}>
              {copy('ui.screens.new')}
            </Button>
          }
        />
      ) : sameRunInScreenMode ? (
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

          <div className="flex flex-wrap items-center justify-between gap-4 panel p-5" data-compare-summary="">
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

          {mode === 'replicates' && doc?.replicate_summary ? (
            <section className="panel space-y-3 p-5" data-compare-replicates="">
              <h2 className="text-base font-[600] text-ink">{copy('results.compare.replicates_title')}</h2>
              <p className="text-xs text-ink-2">
                {copy('results.compare.replicates_summary', {
                  runs: formatCount(doc.replicate_summary.summary?.n_runs ?? 0),
                  conv:
                    typeof doc.replicate_summary.summary?.mean_convergence_rate === 'number'
                      ? `${formatDecimal(doc.replicate_summary.summary.mean_convergence_rate * 100, 0)}%`
                      : 'n/a',
                  stab:
                    typeof doc.replicate_summary.summary?.mean_pose_stability_rate === 'number'
                      ? `${formatDecimal(doc.replicate_summary.summary.mean_pose_stability_rate * 100, 0)}%`
                      : 'n/a',
                  rmsd:
                    typeof doc.replicate_summary.summary?.median_pairwise_rmsd_A === 'number'
                      ? `${formatDecimal(doc.replicate_summary.summary.median_pairwise_rmsd_A, 2)} Å`
                      : 'n/a',
                })}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-line text-left text-ink-3">
                      <th className="py-1.5 pr-3">Ligand</th>
                      <th className="py-1.5 pr-3">Engine</th>
                      <th className="py-1.5 pr-3 text-right">{copy('results.compare.col_mean_sd')}</th>
                      <th className="py-1.5 pr-3 text-right">{copy('results.compare.col_median_iqr')}</th>
                      <th className="py-1.5 pr-3 text-right">{copy('results.compare.col_convergence')}</th>
                      <th className="py-1.5 pr-3 text-right">{copy('results.compare.col_pose_stability')}</th>
                      <th className="py-1.5 text-right">{copy('results.compare.col_pairwise_rmsd')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {(doc.replicate_summary.per_ligand ?? []).map((r) => (
                      <tr key={`${r.ligand}:${r.engine}`}>
                        <td className="py-1.5 pr-3 font-[500] text-ink">{r.ligand}</td>
                        <td className="py-1.5 pr-3 mono text-ink-2">{r.engine}</td>
                        <td className="num py-1.5 pr-3 text-right">
                          {typeof r.mean === 'number' ? `${formatDecimal(r.mean, 2)} ± ${formatDecimal(r.sd ?? 0, 2)}` : '—'}
                        </td>
                        <td className="num py-1.5 pr-3 text-right">
                          {typeof r.median === 'number' ? `${formatDecimal(r.median, 2)} (${formatDecimal(r.iqr ?? 0, 2)})` : '—'}
                        </td>
                        <td className="num py-1.5 pr-3 text-right">
                          {typeof r.convergence_rate === 'number' ? `${formatDecimal(r.convergence_rate * 100, 0)}%` : '—'}
                        </td>
                        <td className="num py-1.5 pr-3 text-right">
                          {typeof r.pose_stability_rate === 'number' ? `${formatDecimal(r.pose_stability_rate * 100, 0)}%` : '—'}
                        </td>
                        <td className="num py-1.5 text-right">
                          {typeof r.median_pairwise_rmsd_A === 'number' ? `${formatDecimal(r.median_pairwise_rmsd_A, 2)} Å` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {mode === 'poses' ? (
            <section className="panel space-y-3 p-5" data-compare-poses="">
              <h2 className="text-base font-[600] text-ink">{copy('results.compare.mode_poses')}</h2>
              {(() => {
                const resA = doc?.pose_rescores?.a ?? [];
                const resB = runB !== runA ? (doc?.pose_rescores?.b ?? []) : [];
                if (resA.length === 0 && resB.length === 0) {
                  return <p className="text-sm text-ink-2">{copy('results.compare.poses_empty')}</p>;
                }
                const renderGroup = (title: string | null, list: PoseRescoreSummaryRow[]) => (
                  <div className="space-y-2">
                    {title ? <p className="text-xs font-[600] text-ink-2">{title}</p> : null}
                    {list.map((rec) => (
                      <div key={rec.rescore_id} className="rounded-2 border border-line bg-surface-2 p-3 text-xs space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-[600] text-ink">{`${rec.ligand} · ${rec.source_engine} pose #${formatCount(rec.pose_rank)}`}</span>
                          <span className="mono text-ink-3">{rec.rescore_id}</span>
                        </div>
                        <div className="flex flex-wrap gap-3">
                          {rec.treatments.map((t) => (
                            <Tag key={t.id}>
                              {`${t.label ?? t.id}: ${typeof t.vina_affinity?.value === 'number' ? `${formatDecimal(t.vina_affinity.value, 2)} kcal/mol` : 'n/a'}`}
                            </Tag>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                );
                return (
                  <div className="space-y-3">
                    {resA.length > 0 ? renderGroup(resB.length > 0 ? labelA : null, resA) : null}
                    {resB.length > 0 ? renderGroup(labelB, resB) : null}
                  </div>
                );
              })()}
            </section>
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
            <section className="space-y-2 panel p-5">
              <h2 className="text-base font-[600] text-ink">{copy('ui.compare_page.differences')}</h2>
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-line-2 text-left legend">
                    <th scope="col" className="py-2 pr-3">{copy('ui.compare_page.col.field')}</th>
                    <th scope="col" className="py-2 pr-3">{labelA}</th>
                    <th scope="col" className="py-2">{labelB}</th>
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
                  count: formatCount(allRowsCount),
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

          {cappedRows ? (
            <p className="text-sm text-ink-3" data-list-capped="">
              {cappedRows}
            </p>
          ) : null}

          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.compare_page.title')}</caption>
              <thead>
                <tr className="border-b border-line-2 text-left legend">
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
