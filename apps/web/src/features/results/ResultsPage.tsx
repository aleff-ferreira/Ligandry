// RESULTS (UX_SPEC 6.3, route /screens/$id/results): virtualised result grid (AC-RESULTS-02), URL-synced search/filter/sort
// with active filter chip (AC-RESULTS-04), ScoreHistogram with table twin (AC-RESULTS-06), all eight Figure states (HT01),
// FlexBadge, RigidStamp, and struck-through invalid scores (AC-RESULTS-05). Owner: W8, milestone M1.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { asAppError, capNote, resultSummaryQuery, resultsQuery, type Figure as FigureDoc } from '../../shared/api';
import { EnrichmentCurve, ScatterChart, ScoreLandscape, resultAggregatesQuery, seriesFromStarts, type EnrichmentData, type LandscapeSeries, type ScatterPoint } from '../../shared/charts';
import { FlexBadge, type FlexSummary } from '../../shared/chem';
import { additionalUnit, controlKindWord, decodeFilters, decodeSearch, encodeFilters, encodeSearch, formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { RunStateNotice, ScreenRoute, useWatchedRun } from '../../shared/run-state';
import { useBreadcrumb, usePageShortcut, useRunBanner, useSearchFocus } from '../../shared/shell';
import { flagLabel } from './flagLabel';
import { flexSummaryOf, type RawFlex } from './flexSummary';
import { NA_TZ_CAPTURE_FLAG, NaTzCaptureFlag, type NaTzStat } from './NaTzFlag';
import { searchBudgetSummary, searchOutcomesOf, type SearchOutcome } from './searchBudget';
import { useDebouncedValue } from './useDebouncedValue';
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
  type FigureProps,
} from "../../shared/ui";

/** A scatter of fewer dots than this says nothing a table does not. */
const MIN_SCATTER_POINTS = 3;

/** How long the search box is still before the server is asked (UX_SPEC 6.3). */
const SEARCH_DEBOUNCE_MS = 150;

interface ResultCol {
  id: string;
  label: string;
  engine: string;
  unit?: string | null;
  description?: string | null;
  direction?: "lower_better" | "higher_better" | null;
  kind?: string;
  primary?: boolean;
}

interface ChemotypeInfo {
  cluster_id: number;
  cluster_size: number;
  is_rep: boolean;
  representative: string;
  similarity_to_rep?: number;
  protomer_count?: number;
  skeleton_count?: number;
  is_protomer_group?: boolean;
}

interface ProtonationMeta {
  parent?: string | null;
  label?: string | null;
  probability?: number | null;
  ph?: number | null;
}

interface RawRowInput {
  rank?: number | null;
  ligand: string;
  status?: string;
  complete?: boolean | null;
  problems?: number;
  control?: "binder" | "nonbinder" | "non_binder" | null;
  /** A hit under the screen's hit rule, whatever the length of the list (the summary's `hit_names` is a preview of 200). */
  is_hit?: boolean | null;
  stamp?: string | null;
  invalid?: "ENGINE_DISAGREES" | "FROZEN_MOVED" | "POSE_OUTSIDE_BOX" | null;
  heavy_atoms?: number | null;
  formal_charge?: number | null;
  protonation?: ProtonationMeta | null;
  ligand_efficiency?: FigureDoc | null;
  lle?: FigureDoc | null;
  chemotype?: ChemotypeInfo | null;
  flex?: RawFlex | null;
  scores?: Record<string, FigureDoc | undefined>;
  engines?: Record<
    string,
    {
      score: FigureDoc;
      ligand_efficiency?: FigureDoc | null;
      lle?: FigureDoc | null;
      invalid?: "ENGINE_DISAGREES" | "FROZEN_MOVED" | "POSE_OUTSIDE_BOX" | null;
      status?: string;
      /** "CODE:ligand" strings; the server's heads-ups about how this search ended (searchBudget.ts). */
      notices?: unknown;
      /** The AutoDock4Zn NA-TZ reading of this result's poses, when its maps carry TZ pseudo-atoms (NaTzFlag.tsx). */
      na_tz?: NaTzStat | null;
    }
  >;
  flags?: string[];
}

interface NormalizedResultRow {
  rank: number | null;
  ligand: string;
  status: string;
  control: string | null;
  /** What the row says about being a hit; null when it says nothing (an older server): the summary's names stand in. */
  isHit: boolean | null;
  stamp: string | null;
  invalid: "ENGINE_DISAGREES" | "FROZEN_MOVED" | "POSE_OUTSIDE_BOX" | null;
  heavyAtoms: number | null;
  formalCharge: number | null;
  protonation: ProtonationMeta | null;
  ligandEfficiency: FigureDoc | null;
  lle: FigureDoc | null;
  chemotype: ChemotypeInfo | null;
  flexBadgeSummary: FlexSummary | null;
  freeBondsFig?: FigureDoc;
  flexLabel?: string;
  scores: Record<string, FigureDoc | undefined>;
  flags: string[];
  /** Which finished searches the engine's evaluation limit ended (searchBudget.ts). */
  searches: SearchOutcome[];
  /** The NA-TZ reading of the engine cell whose top pose is captured, else of the first cell that has one. */
  naTz: NaTzStat | null;
}

const ResultsUrlSchema = z.object({
  q: z.string().default(""),
  status: z.enum(["all", "done", "problems"]).default("all"),
  diverse: z.enum(["all", "reps"]).default("all"),
  sort: z.enum(["rank", "le", "name"]).default("rank"),
  filter: z.string().default(""),
});

function readInitialUrlState() {
  if (typeof window === "undefined") {
    return {
      q: "",
      status: "all" as const,
      diverse: "all" as const,
      sort: "rank" as const,
      scoreMin: null as number | null,
      scoreMax: null as number | null,
      ignoredCount: 0,
    };
  }
  const sp = new URLSearchParams(window.location.search);
  const raw: Record<string, unknown> = {};
  sp.forEach((v, k) => {
    raw[k] = v;
  });
  const decoded = decodeSearch(ResultsUrlSchema, raw);
  const parsedFilters = decodeFilters(decoded.value.filter);
  const scoreRange = parsedFilters.filters.find(
    (f) => "min" in f && f.field === "score",
  );
  return {
    q: decoded.value.q,
    status: decoded.value.status,
    diverse: decoded.value.diverse,
    sort: decoded.value.sort,
    scoreMin: scoreRange && "min" in scoreRange ? scoreRange.min : null,
    scoreMax: scoreRange && "min" in scoreRange ? scoreRange.max : null,
    ignoredCount: decoded.ignored.length + parsedFilters.ignored,
  };
}

function formatCharge(q: number): string {
  if (q > 0) return `+${q}`;
  if (q < 0) return `−${Math.abs(q)}`;
  return "0";
}

function normalizeRow(raw: RawRowInput): NormalizedResultRow {
  const scores: Record<string, FigureDoc | undefined> = raw.scores
    ? { ...raw.scores }
    : {};
  let derivedInvalid = raw.invalid ?? null;
  let derivedStatus = raw.status ?? "done";
  let firstEngineLe: FigureDoc | null = null;
  let firstEngineLle: FigureDoc | null = null;
  if (raw.engines) {
    for (const [engId, cell] of Object.entries(raw.engines)) {
      if (!raw.scores) scores[engId] = cell.score;
      if (!firstEngineLe && cell.ligand_efficiency)
        firstEngineLe = cell.ligand_efficiency;
      if (!firstEngineLle && cell.lle) firstEngineLle = cell.lle;
      if (!derivedInvalid && cell.invalid) derivedInvalid = cell.invalid;
      if (cell.status === "failed" && !raw.scores) derivedStatus = "failed";
    }
  } else if (
    !raw.status &&
    typeof raw.problems === "number" &&
    raw.problems > 0
  ) {
    derivedStatus = "failed";
  }

  // One reader for every spelling of the flex document (see flexSummary.ts): the real server's `free_bonds` is a plain number.
  const flexBadgeSummary: FlexSummary | null = flexSummaryOf(raw.flex, raw.flags);

  return {
    rank: raw.rank ?? null,
    ligand: raw.ligand,
    status: derivedStatus,
    control: raw.control ?? null,
    isHit: typeof raw.is_hit === "boolean" ? raw.is_hit : null,
    stamp: raw.stamp ?? null,
    invalid: derivedInvalid,
    heavyAtoms: typeof raw.heavy_atoms === "number" ? raw.heavy_atoms : null,
    formalCharge: typeof raw.formal_charge === "number" ? raw.formal_charge : null,
    protonation: raw.protonation ?? null,
    ligandEfficiency: raw.ligand_efficiency ?? firstEngineLe,
    lle: raw.lle ?? firstEngineLle,
    chemotype: raw.chemotype ?? null,
    flexBadgeSummary,
    freeBondsFig:
      typeof raw.flex?.free_bonds === "object" && raw.flex.free_bonds !== null
        ? (raw.flex.free_bonds as FigureDoc)
        : undefined,
    flexLabel: raw.flex?.label,
    scores,
    flags: raw.flags ?? [],
    searches: searchOutcomesOf(raw.engines),
    naTz: naTzOf(raw.engines),
  };
}

function naTzOf(engines: RawRowInput["engines"]): NaTzStat | null {
  let found: NaTzStat | null = null;
  for (const cell of Object.values(engines ?? {})) {
    const stat = cell.na_tz;
    if (stat && (found === null || (stat.top?.captured && !found.top?.captured))) found = stat;
  }
  return found;
}

/**
 * The route component. The page keeps its search, filters, picked row and cursor, so it is keyed by the screen: the command
 * palette's "find screen" moves /screens/A/results to /screens/B/results without remounting the route, and B starts from its own
 * view (F205).
 */
export function ResultsPage() {
  return <ScreenRoute>{(id) => <Results key={id} id={id} />}</ScreenRoute>;
}

function Results({ id }: { id: string }) {
  const navigate = useNavigate();
  const initial = useMemo(() => readInitialUrlState(), []);
  const [q, setQ] = useState(initial.q);
  const [statusFilter, setStatusFilter] = useState<"all" | "done" | "problems">(
    initial.status,
  );
  const [diverseMode, setDiverseMode] = useState<"all" | "reps">(
    initial.diverse,
  );
  const [sortBy, setSortBy] = useState<"rank" | "le" | "name">(initial.sort);
  const [scoreRange, setScoreRange] = useState<{
    min: number | null;
    max: number | null;
  }>({
    min: initial.scoreMin,
    max: initial.scoreMax,
  });
  const [picked, setPicked] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  useEffect(() => {
    if (typeof window === "undefined") return;
    const filterStr =
      scoreRange.min !== null || scoreRange.max !== null
        ? encodeFilters([
            { field: "score", min: scoreRange.min, max: scoreRange.max },
          ])
        : "";
    const encoded = encodeSearch(ResultsUrlSchema, {
      q: q.trim(),
      status: statusFilter,
      diverse: diverseMode,
      sort: sortBy,
      filter: filterStr,
    });
    const keysWithoutV = Object.keys(encoded).filter((k) => k !== "v");
    const nextSearch =
      keysWithoutV.length > 0
        ? `?${new URLSearchParams(encoded).toString()}`
        : "";
    if (window.location.search !== nextSearch) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${nextSearch}`,
      );
    }
  }, [q, statusFilter, diverseMode, sortBy, scoreRange]);

  // While the screen runs, the page follows it (5 s); it says so, and says what a stopped or interrupted one holds (F203).
  const { run, pollMs } = useWatchedRun(id);
  const summary = useQuery({ ...resultSummaryQuery(id), refetchInterval: pollMs });
  // The search is the server's (name, SMILES or tag; the table below does not filter it again). It asks when the typing stops, and
  // the table stays on screen while it does (F213, UX_SPEC 6.3: 150 ms debounce).
  const serverQ = useDebouncedValue(q.trim(), SEARCH_DEBOUNCE_MS);
  const results = useQuery({
    ...resultsQuery(id, { q: serverQ || undefined }),
    refetchInterval: pollMs,
    placeholderData: keepPreviousData,
  });

  useBreadcrumb([
    { label: copy("ui.screens.title"), href: "/screens" },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy("ui.results_page.title") },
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
          stamp: run.data.banner.stamp === "rigid_body" ? "rigid_body" : null,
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

  const normalizedRows = useMemo(
    () => (rawData?.rows ?? []).map(normalizeRow),
    [rawData?.rows],
  );

  const columns: ResultCol[] = useMemo(() => {
    if (rawData?.columns && rawData.columns.length > 0) {
      return rawData.columns.filter((c) => c.id !== "rank");
    }
    const engineScores = new Map<string, FigureDoc | undefined>();
    for (const r of normalizedRows) {
      for (const [key, figure] of Object.entries(r.scores)) {
        if (!engineScores.get(key)?.unit) engineScores.set(key, figure);
      }
    }
    return [...engineScores].map(([engId, figure], idx) => ({
      id: engId,
      label: engId,
      engine: engId,
      unit: figure?.unit,
      direction: figure?.direction ?? undefined,
      primary: idx === 0,
    }));
  }, [rawData?.columns, normalizedRows]);

  const primaryCol = useMemo(
    () => columns.find((c) => c.primary) ?? columns[0] ?? null,
    [columns],
  );
  const hasChemotypes = useMemo(
    () => normalizedRows.some((r) => r.chemotype !== null),
    [normalizedRows],
  );
  const budgetSummary = useMemo(
    () => searchBudgetSummary(normalizedRows),
    [normalizedRows],
  );
  const hasLigandEfficiency = useMemo(
    () =>
      normalizedRows.some((r) => typeof r.ligandEfficiency?.value === "number"),
    [normalizedRows],
  );
  const hasChargedProtomers = useMemo(
    () =>
      normalizedRows.some(
        (r) => typeof r.formalCharge === "number" && r.formalCharge !== 0,
      ),
    [normalizedRows],
  );
  const hasAnyLle = useMemo(
    () => normalizedRows.some((r) => typeof r.lle?.value === "number"),
    [normalizedRows],
  );
  const hiddenByDiversity = useMemo(
    () =>
      diverseMode === "reps" && hasChemotypes
        ? normalizedRows.filter((r) => r.chemotype?.is_rep === false).length
        : 0,
    [diverseMode, hasChemotypes, normalizedRows],
  );

  const visibleRows = useMemo(() => {
    const filtered = normalizedRows.filter((row) => {
      if (
        statusFilter === "done" &&
        (row.status !== "done" || row.invalid !== null)
      )
        return false;
      if (
        statusFilter === "problems" &&
        row.status === "done" &&
        row.flags.length === 0 &&
        row.invalid === null
      )
        return false;
      if (
        diverseMode === "reps" &&
        hasChemotypes &&
        row.chemotype?.is_rep === false
      )
        return false;
      if ((scoreRange.min !== null || scoreRange.max !== null) && primaryCol) {
        const val = row.scores[primaryCol.id]?.value;
        if (typeof val !== "number" || !Number.isFinite(val)) return false;
        if (scoreRange.min !== null && val < scoreRange.min) return false;
        if (scoreRange.max !== null && val > scoreRange.max) return false;
      }
      return true;
    });
    if (sortBy === "name") {
      return [...filtered].sort((a, b) => a.ligand.localeCompare(b.ligand));
    }
    if (sortBy === "le") {
      return [...filtered].sort((a, b) => {
        const av =
          a.invalid === null && typeof a.ligandEfficiency?.value === "number"
            ? a.ligandEfficiency.value
            : null;
        const bv =
          b.invalid === null && typeof b.ligandEfficiency?.value === "number"
            ? b.ligandEfficiency.value
            : null;
        if (av === null && bv === null) return a.ligand.localeCompare(b.ligand);
        if (av === null) return 1;
        if (bv === null) return -1;
        if (bv !== av) return bv - av;
        return a.ligand.localeCompare(b.ligand);
      });
    }
    return filtered;
  }, [
    normalizedRows,
    statusFilter,
    diverseMode,
    hasChemotypes,
    scoreRange,
    primaryCol,
    sortBy,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [q, statusFilter, diverseMode, sortBy, scoreRange.min, scoreRange.max]);

  const totalCount = rawData?.total ?? normalizedRows.length;
  const cappedRows = capNote(results.data, "controls");

  const summaryDoc = summary.data as
    | {
        text?: string;
        hit_gated?: boolean;
        hit_names?: string[];
        hit_gate?: {
          gated?: boolean;
          reason_code?: string | null;
          reason?: string | null;
          auc?: number | null;
          auc_threshold?: number | null;
          raw_hits?: number;
          raw_hit_names?: string[];
          failed_controls?: string[];
        } | null;
        found?: {
          text?: string;
          hits?: number;
          hit_names?: string[];
          hit_gated?: boolean;
          hit_gate?: {
            gated?: boolean;
            reason_code?: string | null;
            reason?: string | null;
            auc?: number | null;
            auc_threshold?: number | null;
            raw_hits?: number;
            raw_hit_names?: string[];
            failed_controls?: string[];
          } | null;
          rule?: { kind?: string; small_set?: boolean; effective_fraction?: number; text?: string };
          comparable?: { text?: string[] };
        };
        comparable?: string[];
        not_comparable?: string[];
        histogram?: { bins: number[]; counts: number[] };
        enrichment?: EnrichmentData | null;
        diversity?: { clusters?: number; clustered?: number } | null;
        /** The AutoDock4Zn NA-TZ check of the run, present only when its maps carry TZ pseudo-atoms and a result was measured. */
        na_tz?: { top_captured?: number; retyped_molecules?: number; text?: string } | null;
        per_engine?: Record<string, {
          receptor_mode?: string | null;
          cofactors_excluded?: boolean | null;
          excluded_cofactors?: string[] | null;
          waters_excluded?: boolean | null;
        }>;
        cofactor_warnings?: Array<{
          engine: string;
          receptor_mode?: string | null;
          cofactors_excluded?: boolean | null;
          excluded_cofactors?: string[] | null;
          waters_excluded?: boolean | null;
        }> | null;
      }
    | undefined;
  const cofactorWarnings = useMemo(() => {
    const out: Array<{ engine: string; cofactors: string[]; waters: boolean; excluded: boolean; receptorMode: string | null }> = [];
    const seen = new Set<string>();
    for (const w of summaryDoc?.cofactor_warnings ?? []) {
      if (!w?.engine || seen.has(w.engine)) continue;
      if (w.cofactors_excluded || w.waters_excluded || (w.receptor_mode && w.receptor_mode !== "holo")) {
        seen.add(w.engine);
        out.push({
          engine: w.engine,
          cofactors: Array.isArray(w.excluded_cofactors) ? w.excluded_cofactors : [],
          waters: Boolean(w.waters_excluded),
          excluded: Boolean(w.cofactors_excluded || w.waters_excluded),
          receptorMode: w.receptor_mode ?? null,
        });
      }
    }
    for (const [eng, cell] of Object.entries(summaryDoc?.per_engine ?? {})) {
      if (seen.has(eng)) continue;
      if (cell?.cofactors_excluded || cell?.waters_excluded || (cell?.receptor_mode && cell.receptor_mode !== "holo")) {
        seen.add(eng);
        out.push({
          engine: eng,
          cofactors: Array.isArray(cell.excluded_cofactors) ? cell.excluded_cofactors : [],
          waters: Boolean(cell.waters_excluded),
          excluded: Boolean(cell.cofactors_excluded || cell.waters_excluded),
          receptorMode: cell.receptor_mode ?? null,
        });
      }
    }
    return out;
  }, [summaryDoc?.cofactor_warnings, summaryDoc?.per_engine]);
  const summaryText = summaryDoc?.text ?? summaryDoc?.found?.text;
  const hitGate = summaryDoc?.found?.hit_gate ?? summaryDoc?.hit_gate ?? null;
  const isHitGated = Boolean(
    summaryDoc?.found?.hit_gated ?? summaryDoc?.hit_gated ?? hitGate?.gated,
  );
  const validatedHitSet = useMemo(() => {
    if (isHitGated) return new Set<string>();
    const names = summaryDoc?.found?.hit_names ?? summaryDoc?.hit_names ?? [];
    return new Set<string>(names);
  }, [isHitGated, summaryDoc]);
  const rawEnrichRoc = summaryDoc?.enrichment?.roc_auc as unknown;
  const hitGateAucFig: FigureProps["figure"] | null =
    typeof hitGate?.auc === "number"
      ? {
          state: "value",
          value: hitGate.auc,
          unit: "0 to 1",
          direction: "higher_better",
          basis: "enrichment",
        }
      : rawEnrichRoc && typeof rawEnrichRoc === "object" && "state" in rawEnrichRoc
        ? (rawEnrichRoc as FigureProps["figure"])
        : null;
  const comparableList: string[] =
    summaryDoc?.comparable ?? summaryDoc?.found?.comparable?.text ?? [];
  const notComparableList: string[] = summaryDoc?.not_comparable ?? [];

  const histogramData = useMemo(() => {
    if (summaryDoc?.histogram && summaryDoc.histogram.bins.length > 0) {
      return summaryDoc.histogram;
    }
    if (!primaryCol) return null;
    const numericScores = normalizedRows
      .filter((r) => r.invalid === null)
      .map((r) => r.scores[primaryCol.id]?.value)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (numericScores.length === 0) return null;
    const lo = Math.min(...numericScores);
    const hi = Math.max(...numericScores);
    const binTotal = 6;
    const width = hi > lo ? (hi - lo) / binTotal : 1;
    const bins = Array.from({ length: binTotal }, (_, i) => lo + i * width);
    const counts = Array.from({ length: binTotal }, () => 0);
    for (const s of numericScores) {
      const idx = Math.min(
        binTotal - 1,
        Math.max(0, Math.floor((s - lo) / width)),
      );
      counts[idx] = (counts[idx] ?? 0) + 1;
    }
    return { bins, counts };
  }, [summaryDoc?.histogram, primaryCol, normalizedRows]);

  const controlScore = useMemo(() => {
    if (!primaryCol) return null;
    const ctrlRow = normalizedRows.find((r) => r.control === "binder");
    const v = ctrlRow?.scores[primaryCol.id]?.value;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  }, [normalizedRows, primaryCol]);

  // The chart numbers of the whole run (server-computed bins, one lane per engine). A server without them leaves the one
  // lane the summary's histogram gives, exactly as before.
  const aggregates = useQuery({ ...resultAggregatesQuery(id), refetchInterval: pollMs });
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
      { engine: primaryCol?.engine ?? '', scoreName: primaryCol?.label, unit: primaryCol?.unit ?? '', direction: primaryCol?.direction ?? 'lower_better', control: controlScore },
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

  const hasActiveFilter = Boolean(
    q.trim() ||
    statusFilter !== 'all' ||
    (diverseMode !== 'all' && hasChemotypes) ||
    scoreRange.min !== null ||
    scoreRange.max !== null,
  );
  const clearAllFilters = useCallback(() => {
    setQ("");
    setStatusFilter("all");
    setDiverseMode("all");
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

  const nextRowShortcut = useMemo(
    () => ({
      id: "results.next",
      keys: "j",
      description: "ui.keys.results_next",
      scope: "ui.keys.scope.lists",
      handler: () => {
        if (visibleRows.length === 0) return;
        setSelectedIdx((prev) => {
          const next = Math.min(visibleRows.length - 1, prev + 1);
          rowVirtualizer.scrollToIndex(next);
          return next;
        });
      },
    }),
    [visibleRows.length, rowVirtualizer],
  );

  const prevRowShortcut = useMemo(
    () => ({
      id: "results.prev",
      keys: "k",
      description: "ui.keys.results_prev",
      scope: "ui.keys.scope.lists",
      handler: () => {
        if (visibleRows.length === 0) return;
        setSelectedIdx((prev) => {
          const next = Math.max(0, prev - 1);
          rowVirtualizer.scrollToIndex(next);
          return next;
        });
      },
    }),
    [visibleRows.length, rowVirtualizer],
  );

  const openRowShortcut = useMemo(
    () => ({
      id: "results.open",
      keys: "enter",
      description: "ui.keys.results_open",
      scope: "ui.keys.scope.lists",
      handler: () => {
        const target = visibleRows[selectedIdx];
        if (target) {
          void navigate({
            to: "/screens/$id/results/$ligand",
            params: { id, ligand: target.ligand },
          });
        }
      },
    }),
    [visibleRows, selectedIdx, navigate, id],
  );

  usePageShortcut(nextRowShortcut);
  usePageShortcut(prevRowShortcut);
  usePageShortcut(openRowShortcut);

  const vItems = rowVirtualizer.getVirtualItems();
  const renderedRows =
    vItems.length > 0
      ? vItems.map((vi) => visibleRows[vi.index]!)
      : visibleRows.slice(0, 60);
  const paddingTop = vItems.length > 0 ? (vItems[0]?.start ?? 0) : 0;
  const lastVirtual = vItems[vItems.length - 1];
  const paddingBottom =
    vItems.length > 0 && lastVirtual
      ? rowVirtualizer.getTotalSize() - lastVirtual.end
      : 0;
  const totalCols = 5 + columns.length;

  const filterSummaryParts: string[] = [];
  if (q.trim()) filterSummaryParts.push(`"${q.trim()}"`);
  if (statusFilter !== "all") filterSummaryParts.push(statusFilter);
  if (diverseMode !== "all" && hasChemotypes)
    filterSummaryParts.push(copy("results.grid.diversity_reps"));
  if (scoreRange.min !== null || scoreRange.max !== null) {
    const lo =
      scoreRange.min !== null ? formatDecimal(scoreRange.min, 1) : "...";
    const hi =
      scoreRange.max !== null ? formatDecimal(scoreRange.max, 1) : "...";
    filterSummaryParts.push(`${lo}..${hi}`);
  }

  const sortOptions = [
    { value: "rank", label: copy("results.grid.sort_rank") },
    ...(hasLigandEfficiency
      ? [{ value: "le", label: copy("results.grid.sort_le") }]
      : []),
    { value: "name", label: copy("results.grid.sort_name") },
  ];

  return (
    <div
      className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-5 py-6"
      data-results-page={id}
    >
      <span className="sr-only">RESULTS</span>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{copy('ui.results_page.title')}</h1>
          {summaryText ? <p className="mt-1 text-sm text-ink-2">{summaryText}</p> : null}
          {summaryDoc?.found?.rule?.small_set && summaryDoc.found.rule.text ? (
            <p className="mt-0.5 text-xs text-ink-3" data-small-set-rule="">
              {copy("results.grid.small_set_rule", { rule: summaryDoc.found.rule.text })}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            ref={searchRef}
            label={copy("ui.list.search")}
            labelHidden
            placeholder={copy("ui.list.search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            type="search"
          />
          <SegmentedControl
            label={copy("results.grid.filter_status")}
            value={statusFilter}
            onChange={(v) => setStatusFilter(v as "all" | "done" | "problems")}
            options={[
              { value: "all", label: copy("results.grid.status_all") },
              { value: "done", label: copy("results.grid.status_done") },
              {
                value: "problems",
                label: copy("results.grid.status_problems"),
              },
            ]}
          />
          {hasChemotypes ? (
            <SegmentedControl
              label={copy("results.grid.diversity_label")}
              value={diverseMode}
              onChange={(v) => setDiverseMode(v as "all" | "reps")}
              options={[
                { value: "all", label: copy("results.grid.diversity_all") },
                { value: "reps", label: copy("results.grid.diversity_reps") },
              ]}
            />
          ) : null}
          <div className="w-44">
            <Select
              label={copy("results.grid.sort_label")}
              labelHidden
              value={sortBy}
              onChange={(v) => setSortBy(v as "rank" | "le" | "name")}
              options={sortOptions}
            />
          </div>
          <Link
            to="/screens/$id/problems"
            params={{ id }}
            className="no-underline"
          >
            <Button size="sm">{copy("results.summary.open_problems")}</Button>
          </Link>
          <Link
            to="/screens/$id/consensus"
            params={{ id }}
            className="no-underline"
          >
            <Button size="sm">{copy("ui.run.live.open_consensus")}</Button>
          </Link>
          <Link
            to="/screens/$id/export"
            params={{ id }}
            className="no-underline"
          >
            <Button size="sm">{copy("ui.run.live.open_export")}</Button>
          </Link>
          <Link to="/campaigns/new" className="no-underline">
            <Button size="sm">{copy("ui.campaigns_page.new_from_screen")}</Button>
          </Link>
        </div>
      </div>

      <RunStateNotice id={id} run={run.data} />

      {isHitGated ? (
        <div data-testid="hit-gated-banner" data-hit-gated="true">
          <Banner kind="heads_up" title={copy("results.grid.hit_gated_title")}>
            <div className="space-y-1.5">
              {hitGate?.reason ? <p>{hitGate.reason}</p> : null}
              {typeof hitGate?.raw_hits === "number" ? (
                <p>
                  {copy("results.grid.hit_gated_candidates", {
                    raw: formatCount(hitGate.raw_hits),
                  })}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {hitGateAucFig ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span>{copy("results.grid.hit_gated_auc")}:</span>
                    <Figure
                      figure={hitGateAucFig}
                      basis={hitGateAucFig.basis ?? "enrichment"}
                      kind="decimal"
                      decimals={2}
                    />
                  </span>
                ) : null}
                {typeof hitGate?.auc_threshold === "number" ? (
                  <span className="text-ink-3">
                    {copy("results.grid.hit_gated_threshold", {
                      threshold: formatDecimal(hitGate.auc_threshold, 2),
                    })}
                  </span>
                ) : null}
              </div>
            </div>
          </Banner>
        </div>
      ) : null}

      {cofactorWarnings.length > 0 ? (
        <div data-results-cofactor-warning="">
          <Banner kind="heads_up" title={copy("results.summary.cofactor_banner_title")}>
            {copy("results.summary.cofactor_banner_body", {
              summary: cofactorWarnings
                .map((w) => {
                  if (w.excluded) {
                    const list = w.cofactors.length > 0 ? w.cofactors.join(", ") : copy("results.summary.cofactor_waters_word");
                    return copy("results.summary.cofactor_excluded_item", { engine: w.engine, items: list });
                  }
                  return w.receptorMode === "sequence_only"
                    ? copy("results.summary.cofactor_apo_sequence_only", { engine: w.engine })
                    : copy("results.summary.cofactor_apo_protein_only", { engine: w.engine });
                })
                .join("; "),
            })}
          </Banner>
        </div>
      ) : null}

      {summaryDoc?.na_tz?.text ? (
        <div data-na-tz-summary="">
          <Banner kind={(summaryDoc.na_tz.top_captured ?? 0) > 0 ? "heads_up" : "info"} title={summaryDoc.na_tz.text}>
            {(summaryDoc.na_tz.retyped_molecules ?? 0) > 0
              ? copy("results.summary.na_tz_retyped", {
                  count: summaryDoc.na_tz.retyped_molecules,
                  n: formatCount(summaryDoc.na_tz.retyped_molecules ?? 0),
                })
              : null}
          </Banner>
        </div>
      ) : null}

      {initial.ignoredCount > 0 ? (
        <Banner
          kind="info"
          title={copy("results.grid.ignored_url", {
            count: formatCount(initial.ignoredCount),
          })}
        />
      ) : null}

      {budgetSummary.map((entry) => (
        <Banner
          key={entry.engine}
          kind="heads_up"
          title={copy("results.grid.search_budget.title", {
            capped: formatCount(entry.capped),
            total: formatCount(entry.total),
          })}
        >
          <span data-search-budget={entry.engine}>
            {copy("results.grid.search_budget.body")}
          </span>
        </Banner>
      ))}

      {hasChargedProtomers && (hasLigandEfficiency || hasAnyLle) ? (
        <Banner kind="info" title={copy("results.grid.charged_le_banner_title")}>
          <span data-charged-le-banner="">
            {copy("results.grid.charged_le_banner_body")}
          </span>
        </Banner>
      ) : null}

      {hiddenByDiversity > 0 ? (
        <div data-diverse-hidden="">
          <Banner
            kind="info"
            title={copy("results.grid.diverse_hidden_protomers", {
              hidden: formatCount(hiddenByDiversity),
            })}
          />
        </div>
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
          {typeof summaryDoc.diversity?.clusters === "number" &&
          typeof summaryDoc.diversity?.clustered === "number" ? (
            <Tag>
              {copy("results.grid.diversity_summary", {
                clusters: formatCount(summaryDoc.diversity.clusters),
                clustered: formatCount(summaryDoc.diversity.clustered),
              })}
            </Tag>
          ) : null}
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
              ? copy('results.chart.size_summary', { n: formatCount(sizePoints.length), score: primaryCol.label, slope: formatDecimal(slope.value, 2), unit: primaryCol.unit ?? '', basis: slope.basis })
              : copy('results.chart.size_summary_plain', { n: formatCount(sizePoints.length), score: primaryCol.label })
          }
          nameColumn={copy('results.chart.col_molecule')}
          points={sizePoints}
          x={{ label: copy('results.chart.size_x'), integer: true }}
          y={{ label: primaryCol.label, unit: primaryCol.unit ?? '', hint: primaryCol.direction === 'higher_better' ? copy('results.chart.direction_higher') : copy('results.chart.direction_lower') }}
          engine={primaryCol.engine}
          reference={slope !== null ? { slope: slope.value, label: copy('results.chart.size_reference', { slope: formatDecimal(slope.value, 2), unit: primaryCol.unit ?? '' }) } : null}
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

      {summaryDoc?.enrichment ? (
        <EnrichmentCurve enrichment={summaryDoc.enrichment} />
      ) : null}

      <section
        aria-label={copy("results.guide.title")}
        className="rounded-2 border border-line bg-surface-1 px-4 py-3 text-xs"
      >
        <p className="mb-1.5 font-[600] uppercase tracking-[0.02em] text-ink-3">
          {copy("results.guide.title")}
        </p>
        <div className="grid gap-3 text-ink-2 md:grid-cols-3">
          {columns.filter((col) => col.description).map((col) => (
            <p key={col.id}><strong>{col.label}. </strong>{col.description}</p>
          ))}
          {columns.some((col) => !col.description && col.unit === 'kcal/mol') && <p>{copy("results.guide.energy")}</p>}
          {columns.some((col) => engineKey(col.engine) === 'gn') && <p>{copy("results.guide.cnn")}</p>}
          {columns.some((col) => col.kind === 'ki' || engineKey(col.engine) === 'ad') && <p>{copy("results.guide.ki")}</p>}
        </div>
      </section>

      {hasActiveFilter ? (
        <div
          className="flex flex-wrap items-center gap-2 text-xs"
          data-active-filter=""
        >
          <Tag tone="strong">
            {copy("results.grid.active_filters", {
              summary: filterSummaryParts.join(", "),
            })}
          </Tag>
          <Button size="sm" onClick={clearAllFilters}>
            {copy("ui.list.clear_filters")}
          </Button>
        </div>
      ) : null}

      {results.isPending ? (
        <Skeleton lines={6} label={copy("ui.state.loading")} />
      ) : results.error || !results.data ? (
        <ErrorPanel
          error={asAppError(results.error)}
          actions={
            <Button
              variant="primary"
              size="sm"
              onClick={() => void results.refetch()}
            >
              {copy("ui.action.try_again")}
            </Button>
          }
        />
      ) : visibleRows.length === 0 ? (
        <EmptyState
          illustration="no-results"
          sentence={copy("ui.list.no_matches")}
          action={
            <Button variant="primary" onClick={clearAllFilters}>
              {copy("ui.list.clear_filters")}
            </Button>
          }
        />
      ) : (
        <>
          <p className="text-sm text-ink-3">
            {copy("ui.list.showing", {
              shown: formatCount(visibleRows.length),
              total: formatCount(totalCount),
            })}
          </p>
          {/* A screen of more molecules than the page holds: the best are held, and the sort, the filters and the counts here cover only them (F202). */}
          {cappedRows ? (
            <p className="text-sm text-ink-3" data-list-capped="">
              {cappedRows}
            </p>
          ) : null}
          <div
            ref={scrollRef}
            tabIndex={0}
            role="region"
            aria-label={copy('ui.results_page.title')}
            aria-busy={results.isPlaceholderData || undefined}
            className="relative max-h-[68vh] overflow-auto rounded-2 border border-line"
          >
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">
                {copy("ui.results_page.title")}
              </caption>
              <thead className="sticky top-0 z-10 bg-surface-1">
                <tr className="border-b border-line-2 text-left legend">
                  <th
                    scope="col"
                    className="py-2.5 pl-3 pr-2 text-right align-top"
                  >
                    {copy("results.grid.col_rank")}
                  </th>
                  <th scope="col" className="py-2.5 pr-3 align-top">
                    {copy("ui.results_page.col.ligand")}
                  </th>
                  <th scope="col" className="py-2.5 pr-3 text-right align-top">
                    {copy("results.grid.col_charge")}
                  </th>
                  <th scope="col" className="py-2.5 pr-3 align-top">
                    {copy("ui.results_page.col.flex")}
                  </th>
                  {columns.map((col: ResultCol) => {
                    const colDir =
                      col.direction ??
                      (col.kind === "affinity"
                        ? "higher_better"
                        : "lower_better");
                    return (
                      <th
                        key={col.id}
                        scope="col"
                        className="py-2.5 pr-3 text-right align-top"
                      >
                        <div className="inline-flex flex-col items-end gap-0.5 text-right">
                          <span className="inline-flex items-center justify-end gap-1.5">
                            {col.engine !== "consensus" ? (
                              <EngineChip
                                engine={col.engine}
                                className="shrink-0"
                              />
                            ) : null}
                            <span>{col.label}</span>
                            {additionalUnit(col.label, col.unit) ? (
                              <span className="unit normal-case">
                                ({col.unit})
                              </span>
                            ) : null}
                          </span>
                          <span className="text-xs font-[400] normal-case tracking-normal text-ink-3">
                            {colDir === "higher_better"
                              ? `↑ ${copy("results.grid.dir_higher")}`
                              : `↓ ${copy("results.grid.dir_lower")}`}
                          </span>
                        </div>
                      </th>
                    );
                  })}
                  <th scope="col" className="py-2.5 pr-3 align-top">
                    {copy("ui.results_page.col.flags")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {paddingTop > 0 ? (
                  <tr aria-hidden="true">
                    <td
                      colSpan={totalCols}
                      style={{
                        height: `${paddingTop}px`,
                        padding: 0,
                        border: 0,
                      }}
                    />
                  </tr>
                ) : null}
                {renderedRows.map((row: NormalizedResultRow) => {
                  const isCursor = visibleRows[selectedIdx]?.ligand === row.ligand;
                  const isPicked = row.ligand === picked;
                  return (
                    <tr
                      key={row.ligand}
                      onClick={() => {
                        const idx = visibleRows.findIndex(
                          (r) => r.ligand === row.ligand,
                        );
                        if (idx >= 0) setSelectedIdx(idx);
                      }}
                      className={cn('border-b border-line last:border-0 hover:bg-hover', isCursor && 'bg-surface-2', isPicked && 'row-selected')}
                      data-result-row={row.ligand}
                      data-selected={isPicked ? 'true' : undefined}
                      data-cursor={isCursor ? 'true' : undefined}
                    >
                      <td className="num py-2 pl-3 pr-2 text-right text-ink-3">
                        {typeof row.rank === "number"
                          ? formatCount(row.rank)
                          : null}
                      </td>
                      <th
                        scope="row"
                        className="py-2 pr-3 text-left font-[500]"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to="/screens/$id/results/$ligand"
                            params={{ id, ligand: row.ligand }}
                            className="group inline-flex items-center gap-2 no-underline hover:underline"
                          >
                            <span>{row.ligand}</span>
                            {row.status === "done" ? (
                              <span
                                aria-hidden="true"
                                className="rounded-1 border border-line bg-surface-2 px-1.5 py-0.5 text-xs font-[400] text-ink-3 group-hover:border-line-2 group-hover:text-ink"
                              >
                                {copy("results.grid.open_pose")} →
                              </span>
                            ) : null}
                          </Link>
                          {row.control ? (
                            <Tag tone="strong">
                              {copy("ui.results_page.control", {
                                kind: controlKindWord(row.control),
                              })}
                            </Tag>
                          ) : null}
                          {!isHitGated && (row.isHit ?? validatedHitSet.has(row.ligand)) && !row.control ? (
                            <span data-hit-badge="">
                              <Tag tone="strong">{copy("results.grid.hit_badge")}</Tag>
                            </span>
                          ) : null}
                          {row.stamp === "rigid_body" ? <RigidStamp /> : null}
                          {row.protonation?.label ? (
                            <span data-protonation-label="">
                              <Tag>{row.protonation.label}</Tag>
                            </span>
                          ) : null}
                          {row.chemotype &&
                          (row.chemotype.cluster_size > 1 ||
                            diverseMode === "reps") ? (
                            <Tag
                              tone={
                                row.chemotype.is_rep &&
                                row.chemotype.cluster_size > 1
                                  ? "strong"
                                  : "neutral"
                              }
                            >
                              {row.chemotype.is_rep &&
                              row.chemotype.cluster_size > 1
                                ? row.chemotype.is_protomer_group
                                  ? copy("results.grid.chemotype_protomer_rep", {
                                      id: formatCount(row.chemotype.cluster_id),
                                      size: formatCount(
                                        row.chemotype.cluster_size,
                                      ),
                                    })
                                  : copy("results.grid.chemotype_rep", {
                                      id: formatCount(row.chemotype.cluster_id),
                                      size: formatCount(
                                        row.chemotype.cluster_size,
                                      ),
                                    })
                                : copy("results.grid.chemotype_badge", {
                                    id: formatCount(row.chemotype.cluster_id),
                                  })}
                            </Tag>
                          ) : null}
                          {row.invalid === null &&
                          typeof row.ligandEfficiency?.value === "number" ? (
                            <span
                              data-charged-le={
                                typeof row.formalCharge === "number" &&
                                row.formalCharge !== 0
                                  ? "true"
                                  : undefined
                              }
                              title={
                                typeof row.formalCharge === "number" &&
                                row.formalCharge !== 0
                                  ? copy("results.grid.le_charged_caution", {
                                      charge: formatCharge(row.formalCharge),
                                    })
                                  : undefined
                              }
                            >
                              <Tag>
                                {typeof row.formalCharge === "number" &&
                                row.formalCharge !== 0
                                  ? `${copy("results.grid.le_inline")} ${formatDecimal(row.ligandEfficiency.value, 2)} · ${copy("results.grid.le_charged_tag")}`
                                  : `${copy("results.grid.le_inline")} ${formatDecimal(row.ligandEfficiency.value, 2)}`}
                              </Tag>
                            </span>
                          ) : null}
                        </div>
                      </th>
                      <td
                        className="num py-2 pr-3 text-right text-ink-2"
                        data-charge={
                          row.formalCharge !== null
                            ? String(row.formalCharge)
                            : undefined
                        }
                      >
                        {row.formalCharge !== null
                          ? formatCharge(row.formalCharge)
                          : null}
                      </td>
                      <td className="py-2 pr-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {row.flexBadgeSummary ? (
                            <FlexBadge
                              summary={row.flexBadgeSummary}
                              showFlags={false}
                            />
                          ) : (
                            <>
                              {row.freeBondsFig ? (
                                <Figure
                                  figure={row.freeBondsFig}
                                  basis={
                                    row.freeBondsFig.basis ??
                                    `flex:${row.ligand}`
                                  }
                                  kind="count"
                                />
                              ) : null}
                              {row.flexLabel ? (
                                <span className="text-xs text-ink-3">
                                  {row.flexLabel}
                                </span>
                              ) : null}
                            </>
                          )}
                        </div>
                      </td>
                      {columns.map((col: ResultCol) => {
                        const cell = row.scores[col.id];
                        const figKind: FigureKind =
                          col.kind === "ki"
                            ? "ki"
                            : ((col.kind ?? (col.unit === 'kcal/mol' ? 'energy' : 'generic')) as FigureKind);
                        return (
                          <td key={col.id} className="py-2 pr-3 text-right">
                            {cell ? (
                              <Figure
                                figure={cell}
                                basis={
                                  cell.basis ?? `score:${col.id}:${row.ligand}`
                                }
                                kind={figKind}
                                decimals={col.unit === 'confidence' || col.unit === 'probability' ? 3 : undefined}
                                invalid={row.invalid}
                              />
                            ) : null}
                          </td>
                        );
                      })}
                      <td className="py-2 pr-3">
                        <span className="inline-flex flex-wrap gap-1">
                            {row.flags.map((f: string) => {
                              if (f === NA_TZ_CAPTURE_FLAG) return <NaTzCaptureFlag key={f} ligand={row.ligand} stat={row.naTz} />;
                              const label = flagLabel(f);
                              return (
                                <Tag key={f}>
                                  {label ? <span title={f}>{label}</span> : <span className="mono">{f}</span>}
                                </Tag>
                              );
                            })}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {paddingBottom > 0 ? (
                  <tr aria-hidden="true">
                    <td
                      colSpan={totalCols}
                      style={{
                        height: `${paddingBottom}px`,
                        padding: 0,
                        border: 0,
                      }}
                    />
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
