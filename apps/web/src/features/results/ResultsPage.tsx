// RESULTS (UX_SPEC 6.3, route /screens/$id/results): virtualised result grid (AC-RESULTS-02), URL-synced search/filter/sort
// with active filter chip (AC-RESULTS-04), ScoreHistogram with table twin (AC-RESULTS-06), all eight Figure states (HT01),
// FlexBadge, RigidStamp, and struck-through invalid scores (AC-RESULTS-05). Owner: W8, milestone M1.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { asAppError, resultSummaryQuery, resultsQuery, runQuery, type Figure as FigureDoc } from '../../shared/api';
import { ScatterChart, ScoreLandscape, resultAggregatesQuery, seriesFromStarts, type LandscapeSeries, type ScatterPoint } from '../../shared/charts';
import { FlexBadge, type FlexSummary } from '../../shared/chem';
import { decodeFilters, decodeSearch, encodeFilters, encodeSearch, formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useRunBanner, useSearchFocus } from '../../shared/shell';
import {
  Banner,
  Button,
  EmptyState,
  EngineChip,
  ErrorPanel,
  Figure,
  RigidStamp,
  SegmentedControl,
  Select,
  Skeleton,
  Tag,
  TextField,
  cn,
  engineKey,
  type FigureKind,
} from '../../shared/ui';

/** A scatter of fewer dots than this says nothing a table does not. */
const MIN_SCATTER_POINTS = 3;

interface ResultCol {
  id: string;
  label: string;
  engine: string;
  unit?: string | null;
  kind?: string;
  direction?: 'lower_better' | 'higher_better';
  primary?: boolean;
}

interface RawRowInput {
  rank?: number | null;
  ligand: string;
  status?: string;
  complete?: boolean | null;
  problems?: number;
  control?: 'binder' | 'nonbinder' | 'non_binder' | null;
  stamp?: string | null;
  invalid?: 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'POSE_OUTSIDE_BOX' | null;
  flex?: {
    free_bonds?: FigureDoc;
    free?: number | null;
    rdkit_strict?: number | null;
    frozen_by_user?: number;
    engine_confirmed?: unknown;
    basis?: 'engine' | 'estimated' | 'n/a';
    flags?: string[];
    options_hash?: string | null;
    label?: string;
    mode?: FlexSummary['mode'];
  } | null;
  scores?: Record<string, FigureDoc | undefined>;
  engines?: Record<
    string,
    {
      score: FigureDoc;
      invalid?: 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'POSE_OUTSIDE_BOX' | null;
      status?: string;
    }
  >;
  flags?: string[];
}

interface NormalizedResultRow {
  rank: number | null;
  ligand: string;
  status: string;
  control: string | null;
  stamp: string | null;
  invalid: 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'POSE_OUTSIDE_BOX' | null;
  flexBadgeSummary: FlexSummary | null;
  freeBondsFig?: FigureDoc;
  flexLabel?: string;
  scores: Record<string, FigureDoc | undefined>;
  flags: string[];
}

const ResultsUrlSchema = z.object({
  q: z.string().default(''),
  status: z.enum(['all', 'done', 'problems']).default('all'),
  sort: z.enum(['rank', 'name']).default('rank'),
  filter: z.string().default(''),
});

function readInitialUrlState() {
  if (typeof window === 'undefined') {
    return { q: '', status: 'all' as const, sort: 'rank' as const, scoreMin: null as number | null, scoreMax: null as number | null, ignoredCount: 0 };
  }
  const sp = new URLSearchParams(window.location.search);
  const raw: Record<string, unknown> = {};
  sp.forEach((v, k) => {
    raw[k] = v;
  });
  const decoded = decodeSearch(ResultsUrlSchema, raw);
  const parsedFilters = decodeFilters(decoded.value.filter);
  const scoreRange = parsedFilters.filters.find((f) => 'min' in f && f.field === 'score');
  return {
    q: decoded.value.q,
    status: decoded.value.status,
    sort: decoded.value.sort,
    scoreMin: scoreRange && 'min' in scoreRange ? scoreRange.min : null,
    scoreMax: scoreRange && 'min' in scoreRange ? scoreRange.max : null,
    ignoredCount: decoded.ignored.length + parsedFilters.ignored,
  };
}

function normalizeRow(raw: RawRowInput): NormalizedResultRow {
  const scores: Record<string, FigureDoc | undefined> = raw.scores ? { ...raw.scores } : {};
  let derivedInvalid = raw.invalid ?? null;
  let derivedStatus = raw.status ?? 'done';
  if (!raw.scores && raw.engines) {
    for (const [engId, cell] of Object.entries(raw.engines)) {
      scores[engId] = cell.score;
      if (!derivedInvalid && cell.invalid) derivedInvalid = cell.invalid;
      if (cell.status === 'failed') derivedStatus = 'failed';
    }
  } else if (!raw.status && typeof raw.problems === 'number' && raw.problems > 0) {
    derivedStatus = 'failed';
  }

  let flexBadgeSummary: FlexSummary | null = null;
  if (raw.flex?.mode) {
    const rawConf = raw.flex.engine_confirmed;
    const confirmedNum =
      typeof rawConf === 'number'
        ? rawConf
        : rawConf && typeof rawConf === 'object'
          ? (Object.values(rawConf as Record<string, { value?: number }>)[0]?.value ?? null)
          : null;
    flexBadgeSummary = {
      mode: raw.flex.mode,
      free: typeof raw.flex.free === 'number' ? raw.flex.free : (raw.flex.free_bonds?.value ?? null),
      rdkit_strict: raw.flex.rdkit_strict ?? null,
      frozen_by_user: raw.flex.frozen_by_user ?? 0,
      engine_confirmed: confirmedNum,
      basis: raw.flex.basis ?? 'engine',
      flags: (raw.flex.flags ?? raw.flags ?? []) as FlexSummary['flags'],
      options_hash: raw.flex.options_hash ?? null,
      label: raw.flex.label ?? '',
    };
  }

  return {
    rank: raw.rank ?? null,
    ligand: raw.ligand,
    status: derivedStatus,
    control: raw.control ?? null,
    stamp: raw.stamp ?? null,
    invalid: derivedInvalid,
    flexBadgeSummary,
    freeBondsFig: raw.flex?.free_bonds,
    flexLabel: raw.flex?.label,
    scores,
    flags: raw.flags ?? [],
  };
}

export function ResultsPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const initial = useMemo(() => readInitialUrlState(), []);
  const [q, setQ] = useState(initial.q);
  const [statusFilter, setStatusFilter] = useState<'all' | 'done' | 'problems'>(initial.status);
  const [sortBy, setSortBy] = useState<'rank' | 'name'>(initial.sort);
  const [scoreRange, setScoreRange] = useState<{ min: number | null; max: number | null }>({
    min: initial.scoreMin,
    max: initial.scoreMax,
  });
  const [picked, setPicked] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const filterStr =
      scoreRange.min !== null || scoreRange.max !== null
        ? encodeFilters([{ field: 'score', min: scoreRange.min, max: scoreRange.max }])
        : '';
    const encoded = encodeSearch(ResultsUrlSchema, {
      q: q.trim(),
      status: statusFilter,
      sort: sortBy,
      filter: filterStr,
    });
    const keysWithoutV = Object.keys(encoded).filter((k) => k !== 'v');
    const nextSearch = keysWithoutV.length > 0 ? `?${new URLSearchParams(encoded).toString()}` : '';
    if (window.location.search !== nextSearch) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${nextSearch}`);
    }
  }, [q, statusFilter, sortBy, scoreRange]);

  const run = useQuery(runQuery(id));
  const summary = useQuery(resultSummaryQuery(id));
  const results = useQuery(resultsQuery(id, { q: q.trim() || undefined }));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.results_page.title') },
  ]);

  useRunBanner(
    run.data?.banner
      ? {
          protein: run.data.banner.protein,
          molecules: run.data.banner.molecules,
          seed: run.data.banner.seed,
          skipped: run.data.banner.skipped ?? null,
          policies: run.data.banner.policies ?? [],
          plan_short: run.data.banner.plan_short,
          stamp: run.data.banner.stamp === 'rigid_body' ? 'rigid_body' : null,
          engine_changes: run.data.banner.engine_changes ?? [],
          ledgerHref: `/screens/${id}/problems`,
        }
      : null,
  );

  const rawData = results.data as
    | {
        columns?: ResultCol[];
        rows?: RawRowInput[];
        total?: number;
      }
    | undefined;

  const normalizedRows = useMemo(() => (rawData?.rows ?? []).map(normalizeRow), [rawData?.rows]);

  const columns: ResultCol[] = useMemo(() => {
    if (rawData?.columns && rawData.columns.length > 0) {
      return rawData.columns.filter((c) => c.id !== 'rank');
    }
    const engineIds = new Set<string>();
    for (const r of normalizedRows) {
      for (const k of Object.keys(r.scores)) engineIds.add(k);
    }
    return [...engineIds].map((engId, idx) => ({
      id: engId,
      label: engId,
      engine: engId,
      unit: null,
      kind: 'energy',
      primary: idx === 0,
    }));
  }, [rawData?.columns, normalizedRows]);

  const primaryCol = useMemo(() => columns.find((c) => c.primary) ?? columns[0] ?? null, [columns]);

  const visibleRows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = normalizedRows.filter((row) => {
      if (needle && !row.ligand.toLowerCase().includes(needle)) return false;
      if (statusFilter === 'done' && (row.status !== 'done' || row.invalid !== null)) return false;
      if (statusFilter === 'problems' && row.status === 'done' && row.flags.length === 0 && row.invalid === null) return false;
      if ((scoreRange.min !== null || scoreRange.max !== null) && primaryCol) {
        const val = row.scores[primaryCol.id]?.value;
        if (typeof val !== 'number' || !Number.isFinite(val)) return false;
        if (scoreRange.min !== null && val < scoreRange.min) return false;
        if (scoreRange.max !== null && val > scoreRange.max) return false;
      }
      return true;
    });
    if (sortBy === 'name') {
      return [...filtered].sort((a, b) => a.ligand.localeCompare(b.ligand));
    }
    return filtered;
  }, [normalizedRows, q, statusFilter, scoreRange, primaryCol, sortBy]);

  const totalCount = rawData?.total ?? normalizedRows.length;

  const summaryDoc = summary.data as
    | {
        text?: string;
        found?: { text?: string; comparable?: { text?: string[] } };
        comparable?: string[];
        not_comparable?: string[];
        histogram?: { bins: number[]; counts: number[] };
      }
    | undefined;
  const summaryText = summaryDoc?.text ?? summaryDoc?.found?.text;
  const comparableList: string[] = summaryDoc?.comparable ?? summaryDoc?.found?.comparable?.text ?? [];
  const notComparableList: string[] = summaryDoc?.not_comparable ?? [];

  const histogramData = useMemo(() => {
    if (summaryDoc?.histogram && summaryDoc.histogram.bins.length > 0) {
      return summaryDoc.histogram;
    }
    if (!primaryCol) return null;
    const numericScores = normalizedRows
      .filter((r) => r.invalid === null)
      .map((r) => r.scores[primaryCol.id]?.value)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (numericScores.length === 0) return null;
    const lo = Math.min(...numericScores);
    const hi = Math.max(...numericScores);
    const binTotal = 6;
    const width = hi > lo ? (hi - lo) / binTotal : 1;
    const bins = Array.from({ length: binTotal }, (_, i) => lo + i * width);
    const counts = Array.from({ length: binTotal }, () => 0);
    for (const s of numericScores) {
      const idx = Math.min(binTotal - 1, Math.max(0, Math.floor((s - lo) / width)));
      counts[idx] = (counts[idx] ?? 0) + 1;
    }
    return { bins, counts };
  }, [summaryDoc?.histogram, primaryCol, normalizedRows]);

  const controlScore = useMemo(() => {
    if (!primaryCol) return null;
    const ctrlRow = normalizedRows.find((r) => r.control === 'binder');
    const v = ctrlRow?.scores[primaryCol.id]?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }, [normalizedRows, primaryCol]);

  // The chart numbers of the whole run (server-computed bins, one lane per engine). A server without them leaves the one
  // lane the summary's histogram gives, exactly as before.
  const aggregates = useQuery(resultAggregatesQuery(id));
  const primaryEngine = primaryCol ? engineKey(primaryCol.engine) : null;
  const landscapeSeries = useMemo<LandscapeSeries[]>(() => {
    const colOf = (engine: string): ResultCol | undefined => {
      const key = engineKey(engine);
      const ofEngine = columns.filter((c) => key !== null && engineKey(c.engine) === key);
      return ofEngine.find((c) => c.primary) ?? ofEngine.find((c) => c.kind !== 'ki') ?? ofEngine[0];
    };
    const fromServer = (aggregates.data?.distributions ?? []).map((d): LandscapeSeries => {
      const col = colOf(d.engine);
      const isPrimary = engineKey(d.engine) === primaryEngine;
      return {
        engine: d.engine,
        scoreName: col?.label,
        edges: d.edges,
        counts: d.counts,
        unit: d.unit ?? col?.unit ?? '',
        direction: d.direction ?? col?.direction ?? 'lower_better',
        control: d.control ?? (isPrimary ? controlScore : null),
        controlBand: d.band,
      };
    });
    if (fromServer.length > 0) {
      return [...fromServer].sort((a, b) => Number(engineKey(b.engine) === primaryEngine) - Number(engineKey(a.engine) === primaryEngine));
    }
    if (!histogramData) return [];
    const one = seriesFromStarts(
      { engine: primaryCol?.engine ?? 'ad', scoreName: primaryCol?.label, unit: primaryCol?.unit || 'kcal/mol', direction: primaryCol?.direction ?? 'lower_better', control: controlScore },
      histogramData.bins,
      histogramData.counts,
    );
    return one ? [one] : [];
  }, [aggregates.data, columns, primaryEngine, histogramData, primaryCol, controlScore]);

  // The page holds every row (small runs): the live count is then the table's own count, not a sum of bins.
  const rowsComplete = normalizedRows.length >= totalCount;
  const primaryValues = useMemo(() => {
    if (!primaryCol || !rowsComplete) return null;
    return normalizedRows.map((r) => r.scores[primaryCol.id]?.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  }, [normalizedRows, primaryCol, rowsComplete]);
  const countInRange = useCallback(
    (min: number | null, max: number | null) => {
      if (!primaryValues) return null;
      return { count: primaryValues.filter((v) => (min === null || v >= min) && (max === null || v <= max)).length, total: primaryValues.length };
    },
    [primaryValues],
  );

  // Score against free bonds: the server's dots for the engine of the main rank, each with the name of its molecule (or its
  // 2D bins above the row cap). The page draws what it is sent; the reference slope comes with the basis it rests on.
  const sizeDoc = aggregates.data?.size.find((d) => engineKey(d.engine) === primaryEngine) ?? null;
  const sizePoints = useMemo<ScatterPoint[]>(() => (sizeDoc?.points ?? []).map((p, i) => ({ id: p.name ?? `#${i + 1}`, label: p.name ?? `#${i + 1}`, x: p.x, y: p.y })), [sizeDoc]);
  const slope = sizeDoc?.slope ?? null;

  const hasActiveFilter = Boolean(q.trim() || statusFilter !== 'all' || scoreRange.min !== null || scoreRange.max !== null);
  const clearAllFilters = useCallback(() => {
    setQ('');
    setStatusFilter('all');
    setScoreRange({ min: null, max: null });
  }, []);

  const rowVirtualizer = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 44,
    overscan: 10,
  });

  // A dot picked in the chart brings its row into view (the table scrolls inside its own region).
  const rowsRef = useRef(visibleRows);
  rowsRef.current = visibleRows;
  useEffect(() => {
    if (!picked) return;
    const at = rowsRef.current.findIndex((r) => r.ligand === picked);
    if (at >= 0) rowVirtualizer.scrollToIndex(at, { align: 'center' });
  }, [picked, rowVirtualizer]);

  const vItems = rowVirtualizer.getVirtualItems();
  const renderedRows =
    vItems.length > 0
      ? vItems.map((vi) => visibleRows[vi.index]!)
      : visibleRows.slice(0, 60);
  const paddingTop = vItems.length > 0 ? (vItems[0]?.start ?? 0) : 0;
  const lastVirtual = vItems[vItems.length - 1];
  const paddingBottom = vItems.length > 0 && lastVirtual ? rowVirtualizer.getTotalSize() - lastVirtual.end : 0;
  const totalCols = 4 + columns.length;

  const filterSummaryParts: string[] = [];
  if (q.trim()) filterSummaryParts.push(`"${q.trim()}"`);
  if (statusFilter !== 'all') filterSummaryParts.push(statusFilter);
  if (scoreRange.min !== null || scoreRange.max !== null) {
    const lo = scoreRange.min !== null ? formatDecimal(scoreRange.min, 1) : '...';
    const hi = scoreRange.max !== null ? formatDecimal(scoreRange.max, 1) : '...';
    filterSummaryParts.push(`${lo}..${hi}`);
  }

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-5 py-6" data-results-page={id}>
      <span className="sr-only">RESULTS</span>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{copy('ui.results_page.title')}</h1>
          {summaryText ? <p className="mt-1 text-sm text-ink-2">{summaryText}</p> : null}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            ref={searchRef}
            label={copy('ui.list.search')}
            labelHidden
            placeholder={copy('ui.list.search')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            type="search"
          />
          <SegmentedControl
            label={copy('results.grid.filter_status')}
            value={statusFilter}
            onChange={(v) => setStatusFilter(v as 'all' | 'done' | 'problems')}
            options={[
              { value: 'all', label: copy('results.grid.status_all') },
              { value: 'done', label: copy('results.grid.status_done') },
              { value: 'problems', label: copy('results.grid.status_problems') },
            ]}
          />
          <div className="w-36">
            <Select
              label={copy('results.grid.sort_label')}
              labelHidden
              value={sortBy}
              onChange={(v) => setSortBy(v as 'rank' | 'name')}
              options={[
                { value: 'rank', label: copy('results.grid.sort_rank') },
                { value: 'name', label: copy('results.grid.sort_name') },
              ]}
            />
          </div>
          <Link to="/screens/$id/problems" params={{ id }} className="no-underline">
            <Button size="sm">{copy('results.summary.open_problems')}</Button>
          </Link>
          <Link to="/screens/$id/consensus" params={{ id }} className="no-underline">
            <Button size="sm">{copy('ui.run.live.open_consensus')}</Button>
          </Link>
          <Link to="/screens/$id/export" params={{ id }} className="no-underline">
            <Button size="sm">{copy('ui.run.live.open_export')}</Button>
          </Link>
        </div>
      </div>

      {initial.ignoredCount > 0 ? (
        <Banner kind="info" title={copy('results.grid.ignored_url', { count: formatCount(initial.ignoredCount) })} />
      ) : null}

      {summaryDoc ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="legend">{copy('ui.results_page.comparable')}:</span>
          {comparableList.map((c: string) => (
            <Tag key={c}>{c}</Tag>
          ))}
          {notComparableList.map((nc: string) => (
            <Tag key={nc} tone="strong">
              {nc}
            </Tag>
          ))}
        </div>
      ) : null}

      {landscapeSeries.length > 0 ? (
        <ScoreLandscape series={landscapeSeries} range={scoreRange} onApplyRange={(min, max) => setScoreRange({ min, max })} countInRange={countInRange} />
      ) : null}

      {primaryCol && sizeDoc && sizePoints.length >= MIN_SCATTER_POINTS ? (
        <ScatterChart
          title={copy('results.chart.size_title')}
          summary={
            slope !== null
              ? copy('results.chart.size_summary', { n: formatCount(sizePoints.length), score: primaryCol.label, slope: formatDecimal(slope.value, 2), unit: primaryCol.unit || 'kcal/mol', basis: slope.basis })
              : copy('results.chart.size_summary_plain', { n: formatCount(sizePoints.length), score: primaryCol.label })
          }
          nameColumn={copy('results.chart.col_molecule')}
          points={sizePoints}
          x={{ label: copy('results.chart.size_x'), integer: true }}
          y={{ label: copy('results.chart.col_score'), unit: primaryCol.unit || 'kcal/mol', hint: primaryCol.direction === 'higher_better' ? copy('results.chart.direction_higher') : copy('results.chart.direction_lower') }}
          engine={primaryCol.engine}
          reference={slope !== null ? { slope: slope.value, label: copy('results.chart.size_reference', { slope: formatDecimal(slope.value, 2), unit: primaryCol.unit || 'kcal/mol' }) } : null}
          // Without names a dot cannot be matched to a table row, so it cannot be picked for the page.
          selectedId={sizeDoc.named ? picked : null}
          onSelect={sizeDoc.named ? setPicked : undefined}
          decimals={{ x: 0, y: 1 }}
          status={
            !sizeDoc.named ? (
              <span data-no-names="">{copy('results.chart.no_names')}</span>
            ) : picked ? (
              <span className="flex flex-wrap items-center gap-2" data-picked={picked}>
                <span className="readout text-ink">{copy('results.chart.size_picked', { name: picked })}</span>
                <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
                  {copy('results.chart.size_clear')}
                </Button>
              </span>
            ) : null
          }
        />
      ) : sizeDoc?.binned ? (
        <p className="text-sm text-ink-3" data-size-binned="">
          {copy('results.chart.size_binned')}
        </p>
      ) : null}

      {hasActiveFilter ? (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-active-filter="">
          <Tag tone="strong">{copy('results.grid.active_filters', { summary: filterSummaryParts.join(', ') })}</Tag>
          <Button size="sm" onClick={clearAllFilters}>
            {copy('ui.list.clear_filters')}
          </Button>
        </div>
      ) : null}

      {results.isPending ? (
        <Skeleton lines={6} label={copy('ui.state.loading')} />
      ) : results.error || !results.data ? (
        <ErrorPanel
          error={asAppError(results.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void results.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : visibleRows.length === 0 ? (
        <EmptyState
          illustration="no-results"
          sentence={copy('ui.list.no_matches')}
          action={
            <Button variant="primary" onClick={clearAllFilters}>
              {copy('ui.list.clear_filters')}
            </Button>
          }
        />
      ) : (
        <>
          <p className="text-sm text-ink-3">
            {copy('ui.list.showing', { shown: formatCount(visibleRows.length), total: formatCount(totalCount) })}
          </p>
          <div
            ref={scrollRef}
            tabIndex={0}
            role="region"
            aria-label={copy('ui.results_page.title')}
            className="relative max-h-[68vh] overflow-auto rounded-2 border border-line"
          >
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.results_page.title')}</caption>
              <thead className="sticky top-0 z-10 bg-surface-1">
                <tr className="border-b border-line-2 text-left legend">
                  <th scope="col" className="py-2 pl-3 pr-2 text-right">{copy('results.grid.col_rank')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.results_page.col.ligand')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.results_page.col.flex')}</th>
                  {columns.map((col: ResultCol) => (
                    <th key={col.id} scope="col" className="py-2 pr-3 text-right align-bottom">
                      <div className="flex flex-col items-end gap-1">
                        <span className="inline-flex items-center gap-1.5">
                          {col.engine !== 'consensus' ? <EngineChip engine={col.engine} /> : null}
                          <span className="font-sans text-xs font-[500] normal-case tracking-normal text-ink-2">{col.label}</span>
                        </span>
                        {/* Unit and direction live in the header (6.3): `kcal/mol, lower is better`. */}
                        <span className="unit normal-case tracking-normal">
                          {[col.unit, col.direction === 'lower_better' ? copy('results.chart.direction_lower') : col.direction === 'higher_better' ? copy('results.chart.direction_higher') : null].filter(Boolean).join(', ')}
                        </span>
                      </div>
                    </th>
                  ))}
                  <th scope="col" className="py-2 pr-3">{copy('ui.results_page.col.flags')}</th>
                </tr>
              </thead>
              <tbody>
                {paddingTop > 0 ? (
                  <tr aria-hidden="true">
                    <td colSpan={totalCols} style={{ height: `${paddingTop}px`, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
                {renderedRows.map((row: NormalizedResultRow) => (
                  <tr key={row.ligand} className={cn('border-b border-line last:border-0', row.ligand === picked && 'row-selected')} data-result-row={row.ligand} data-selected={row.ligand === picked ? 'true' : undefined}>
                    <td className="num py-2 pl-3 pr-2 text-right text-ink-3">
                      {typeof row.rank === 'number' ? formatCount(row.rank) : null}
                    </td>
                    <th scope="row" className="py-2 pr-3 text-left font-[500]">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link to="/screens/$id/results/$ligand" params={{ id, ligand: row.ligand }} className="no-underline hover:underline">
                          {row.ligand}
                        </Link>
                        {row.control ? <Tag tone="strong">{copy('ui.results_page.control', { kind: row.control })}</Tag> : null}
                        {row.stamp === 'rigid_body' ? <RigidStamp /> : null}
                      </div>
                    </th>
                    <td className="py-2 pr-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {row.flexBadgeSummary ? (
                          <FlexBadge summary={row.flexBadgeSummary} showFlags={false} />
                        ) : (
                          <>
                            {row.freeBondsFig ? (
                              <Figure figure={row.freeBondsFig} basis={row.freeBondsFig.basis ?? `flex:${row.ligand}`} kind="count" />
                            ) : null}
                            {row.flexLabel ? <span className="text-xs text-ink-3">{row.flexLabel}</span> : null}
                          </>
                        )}
                      </div>
                    </td>
                    {columns.map((col: ResultCol) => {
                      const cell = row.scores[col.id];
                      const figKind: FigureKind = col.kind === 'ki' ? 'decimal' : ((col.kind ?? 'score') as FigureKind);
                      return (
                        <td key={col.id} className="py-2 pr-3 text-right">
                          {cell ? (
                            <Figure
                              figure={cell}
                              basis={cell.basis ?? `score:${col.id}:${row.ligand}`}
                              kind={figKind}
                              invalid={row.invalid}
                            />
                          ) : null}
                        </td>
                      );
                    })}
                    <td className="py-2 pr-3">
                      <span className="inline-flex flex-wrap gap-1">
                        {row.flags.map((f: string) => (
                          <Tag key={f}>
                            <span className="mono">{f}</span>
                          </Tag>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
                {paddingBottom > 0 ? (
                  <tr aria-hidden="true">
                    <td colSpan={totalCols} style={{ height: `${paddingBottom}px`, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
