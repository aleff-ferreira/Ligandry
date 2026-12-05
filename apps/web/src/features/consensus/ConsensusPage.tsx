// CONSENSUS (UX_SPEC 6.6, route /screens/$id/consensus): consensus ranking recipes with visible formulas, compatibility
// disclosure (AC-CONSENSUS-03), custom term weights and normalisation method, and Ctrl+Enter save. Owner: W7, M4.
// @copy-domains: engines
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, asAppError, consensusPresetsQuery, keys, rankingQuery, unwrap, type RankingIn } from '../../shared/api';
import { EngineAgreement, hasEngineAgreement, resultAggregatesQuery } from '../../shared/charts';
import { engineName } from '../../shared/chem';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { RunStateNotice, ScreenRoute, useWatchedRun } from '../../shared/run-state';
import { useBreadcrumb, usePageShortcut } from '../../shared/shell';
import { Banner, Button, ErrorPanel, SegmentedControl, Skeleton, Slider, Tag, cn, useToast } from '../../shared/ui';

type NormMethod = "minmax" | "rank" | "rrf";

interface TermItem {
  id: string;
  label: string;
  direction: "lower_better" | "higher_better";
  weight: number;
}

interface PreviewRow {
  ligand: string;
  rank: number | null;
  combined: number | null;
  pareto: boolean;
  rankDiff: number;
}

/**
 * The route component. The page keeps the recipe, method and weights being tried and the molecule picked in the chart, so it is
 * keyed by the screen: the command palette's "find screen" moves /screens/A/consensus to /screens/B/consensus without remounting
 * the route, and B starts from its own view (F205).
 */
export function ConsensusPage() {
  return <ScreenRoute>{(id) => <Consensus key={id} id={id} />}</ScreenRoute>;
}

function Consensus({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  // A screen that is still running changes the ranking: the page follows it and says so (F203).
  const { run, pollMs } = useWatchedRun(id);
  const presets = useQuery(consensusPresetsQuery());
  const ranking = useQuery({ ...rankingQuery(id), retry: false, refetchInterval: pollMs });
  // Whether the engines agree is the question under every consensus: the server's correlation, scatter and overlap.
  const aggregates = useQuery({ ...resultAggregatesQuery(id), refetchInterval: pollMs });
  const [picked, setPicked] = useState<string | null>(null);
  // A screen docked with one engine has nothing to combine (UX_SPEC 6.6, "one engine only"): the page says so and offers no ranking to apply (N030).
  const screenEngines = Array.isArray(run.data?.engines) ? run.data.engines.map((engine) => engine.id) : null;
  const oneEngine = screenEngines !== null && screenEngines.length === 1;

  const [selectedId, setSelectedId] = useState("rank-mean");
  const [method, setMethod] = useState<NormMethod>("rank");
  const [weights, setWeights] = useState<Record<string, number>>({});

  useBreadcrumb([
    { label: copy("ui.screens.title"), href: "/screens" },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy("ui.consensus_page.title") },
  ]);

  const list = presets.data?.presets ?? [];
  const normalPresets = useMemo(
    () => list.filter((p) => !p.compatibility),
    [list],
  );
  const compatPresets = useMemo(
    () => list.filter((p) => p.compatibility),
    [list],
  );
  const active =
    list.find((p) => p.id === selectedId) ?? normalPresets[0] ?? list[0];

  const activeTerms: TermItem[] = useMemo(
    () =>
      (active?.terms ?? []).map((t) => ({
        id: (t as { id?: string }).id ?? t.source,
        label: t.label,
        direction: t.direction,
        weight: t.weight,
      })),
    [active],
  );

  useEffect(() => {
    if (!active) return;
    setMethod(active.method);
    setWeights(
      Object.fromEntries(
        active.terms.map((t) => [
          (t as { id?: string }).id ?? t.source,
          Math.round(t.weight * 50) || 50,
        ]),
      ),
    );
  }, [active]);

  const saveRanking = useMutation({
    mutationFn: async () => {
      const body: RankingIn = {
        method,
        terms: activeTerms.map((t) => ({
          source: t.id,
          direction: t.direction,
          weight: (weights[t.id] ?? 50) / 50,
        })),
      };
      return unwrap(
        await api.POST("/api/runs/{id}/ranking", {
          params: { path: { id } },
          body,
        }),
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.ranking(id) });
      toast(copy("results.consensus.saved"));
    },
  });

  const totalWeight = activeTerms.reduce(
    (acc, t) => acc + (weights[t.id] ?? 0),
    0,
  );
  const onSave = useCallback(() => {
    if (totalWeight > 0 && !oneEngine && !saveRanking.isPending) saveRanking.mutate();
  }, [totalWeight, oneEngine, saveRanking]);

  // The preview re-weights the server's normalised columns. Those exist for the terms and the method of the SAVED ranking only
  // (consensus.normalised_columns: a different method normalises differently, a different set of terms leaves a different set of
  // molecules complete), so the sum is the server's only while the recipe's terms and the method are the saved ones. Otherwise
  // the page shows the saved ranking and says it is the saved one, never as a preview of what is selected (F211).
  const preview: { kind: "live" | "saved" | "none"; rows: PreviewRow[] } = useMemo(() => {
    const doc = ranking.data as
      | (typeof ranking.data & { saved?: { method?: string } | null; normalised?: { method?: string } | null })
      | undefined;
    const savedRows = doc?.ranking ?? [];
    const savedRankMap = new Map<string, number>();
    for (const r of savedRows) {
      if (typeof r.rank === "number") savedRankMap.set(r.ligand, r.rank);
    }
    const norm = doc?.normalised;
    const normLigands = norm?.ligands ?? [];
    const normCols = norm?.columns ?? {};
    const savedMethod = doc?.saved?.method ?? norm?.method;
    const exact =
      normLigands.length > 0 &&
      activeTerms.length > 0 &&
      activeTerms.length === Object.keys(normCols).length &&
      activeTerms.every((t) => Array.isArray(normCols[t.id])) &&
      (!savedMethod || savedMethod === method);
    const positiveTerms = activeTerms.filter((t) => (weights[t.id] ?? 0) > 0);
    if (exact && positiveTerms.length > 0) {
      const weightSum =
        positiveTerms.reduce((acc, t) => acc + (weights[t.id] ?? 0), 0) || 1;
      const paretoFront = new Set<string>(norm?.pareto ?? []);
      if (paretoFront.size === 0) {
        for (let i = 0; i < normLigands.length; i++) {
          let dominated = false;
          for (let j = 0; j < normLigands.length; j++) {
            if (i === j) continue;
            const allAtLeast = positiveTerms.every(
              (t) => (normCols[t.id]?.[j] ?? 0) >= (normCols[t.id]?.[i] ?? 0),
            );
            const anyStrictlyBetter = positiveTerms.some(
              (t) => (normCols[t.id]?.[j] ?? 0) > (normCols[t.id]?.[i] ?? 0),
            );
            if (allAtLeast && anyStrictlyBetter) {
              dominated = true;
              break;
            }
          }
          if (!dominated && normLigands[i]) paretoFront.add(normLigands[i]!);
        }
      }
      const computed = normLigands.map((ligand, idx) => {
        const combinedVal =
          positiveTerms.reduce(
            (acc, t) =>
              acc + (weights[t.id] ?? 0) * (normCols[t.id]?.[idx] ?? 0),
            0,
          ) / weightSum;
        return {
          ligand,
          combined: combinedVal,
          pareto: paretoFront.has(ligand),
        };
      });
      // The server's tie-break: the better score first, then the name in code-point order (consensus.combine sorts (-score, name)).
      computed.sort((a, b) => b.combined - a.combined || (a.ligand < b.ligand ? -1 : a.ligand > b.ligand ? 1 : 0));
      return {
        kind: "live",
        rows: computed.map((item, idx) => {
          const liveRank = idx + 1;
          const prevRank = savedRankMap.get(item.ligand);
          return {
            ligand: item.ligand,
            rank: liveRank,
            combined: item.combined,
            pareto: item.pareto,
            rankDiff: typeof prevRank === "number" ? prevRank - liveRank : 0,
          };
        }),
      };
    }
    const rows = savedRows.map((r) => ({
      ligand: r.ligand,
      rank: typeof r.rank === "number" ? r.rank : null,
      combined: typeof r.combined === "number" ? r.combined : null,
      pareto: Boolean(r.pareto),
      rankDiff: 0,
    }));
    return { kind: rows.length > 0 ? "saved" : "none", rows };
  }, [ranking.data, activeTerms, weights, method]);
  const previewRows = preview.rows;

  const saveShortcut = useMemo(
    () =>
      oneEngine
        ? null
        : {
            id: "consensus.save",
            keys: "ctrl+enter",
            description: "ui.keys.consensus_save",
            scope: "ui.keys.scope.everywhere",
            allowInTextField: true,
            handler: () => onSave(),
          },
    [onSave, oneEngine],
  );
  usePageShortcut(saveShortcut);

  const renderPresetCard = (p: (typeof list)[number]) => {
    const isSelected = active?.id === p.id;
    const title = (p as { name?: string }).name ?? p.title;
    return (
      <button
        key={p.id}
        type="button"
        onClick={() => setSelectedId(p.id)}
        aria-pressed={isSelected}
        className={`rounded-3 border p-4 text-left ${isSelected ? "border-ink bg-surface-2" : "border-line-2 bg-surface-1 hover:bg-hover"}`}
        data-preset={p.id}
      >
        <p className="font-[600] text-ink">{title}</p>
        <p className="mt-1 text-xs text-ink-2">{p.formula}</p>
      </button>
    );
  };

  return (
    <div
      className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6"
      data-consensus-page={id}
    >
      <span className="sr-only">CONSENSUS</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-title">{copy('ui.consensus_page.title')}</h1>
        <Link to="/screens/$id/results" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_results')}</Button>
        </Link>
      </div>

      <p className="text-sm text-ink-2">{copy("results.consensus.honesty")}</p>

      <RunStateNotice id={id} run={run.data} />

      {oneEngine ? (
        <section className="space-y-3 panel p-5" data-consensus-one-engine="">
          <h2 className="text-base font-[600] text-ink">{copy("results.consensus.one_engine_title")}</h2>
          <p className="text-sm text-ink-2">{copy("results.consensus.one_engine_body", { engine: engineName(screenEngines?.[0] ?? "") })}</p>
          {ranking.data?.saved ? (
            <p className="text-sm text-ink-2" data-consensus-one-engine-saved="">
              {copy("results.consensus.one_engine_saved")}
            </p>
          ) : null}
          <Link to="/screens/$id/record" params={{ id }} className="no-underline">
            <Button size="sm">{copy("results.consensus.one_engine_record")}</Button>
          </Link>
        </section>
      ) : presets.isPending ? (
        <Skeleton lines={4} label={copy("ui.state.loading")} />
      ) : presets.error || !presets.data ? (
        <ErrorPanel
          error={asAppError(presets.error)}
          actions={
            <Button
              variant="primary"
              size="sm"
              onClick={() => void presets.refetch()}
            >
              {copy("ui.action.try_again")}
            </Button>
          }
        />
      ) : (
        <>
          {normalPresets.length > 0 ? (
            <section className="space-y-3">
              <h2 className="text-sm font-[600] text-ink">
                {copy("results.consensus.standard")}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {normalPresets.map(renderPresetCard)}
              </div>
            </section>
          ) : null}

          {compatPresets.length > 0 ? (
            <details className="panel p-4" open={normalPresets.length === 0}>
              <summary className="cursor-pointer text-sm font-[600] text-ink">
                {copy("results.consensus.compatibility_title")}{" "}
                <Tag>{formatCount(compatPresets.length)}</Tag>
              </summary>
              <p className="mt-2 text-xs text-ink-3">
                {copy("results.consensus.compatibility_note")}
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {compatPresets.map(renderPresetCard)}
              </div>
            </details>
          ) : null}

          {active ? (
            <section className="space-y-4 panel p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-[600] text-ink">
                  {(active as { name?: string }).name ?? active.title}
                </h2>
                <Tag>{copy("ui.consensus_page.method", { method })}</Tag>
              </div>
              <p className="text-sm text-ink-2">
                {copy("ui.consensus_page.formula", { formula: active.formula })}
              </p>
              {active.warning ? (
                <Banner
                  kind="heads_up"
                  title={copyCode(
                    "engines",
                    active.warning,
                    "title",
                    undefined,
                    active.warning,
                  )}
                >
                  {copyCode("engines", active.warning, "effect", undefined, "")}
                </Banner>
              ) : null}

              <SegmentedControl
                label={copy("results.consensus.method_label")}
                value={method}
                onChange={(v) => setMethod(v as NormMethod)}
                options={[
                  {
                    value: "minmax",
                    label: copy("results.consensus.method_minmax"),
                  },
                  {
                    value: "rank",
                    label: copy("results.consensus.method_rank"),
                  },
                  { value: "rrf", label: copy("results.consensus.method_rrf") },
                ]}
              />

              <div className="space-y-3 pt-1">
                <h3 className="legend">{copy('results.consensus.custom_weights')}</h3>
                {activeTerms.map((t) => (
                  <div
                    key={t.id}
                    className="space-y-1 border-b border-line pb-3 last:border-0 last:pb-0"
                  >
                    <Slider
                      label={`${t.label} (${t.id})`}
                      value={weights[t.id] ?? 50}
                      min={0}
                      max={100}
                      step={5}
                      onChange={(val) =>
                        setWeights((prev) => ({ ...prev, [t.id]: val }))
                      }
                    />
                  </div>
                ))}
                <ul className="sr-only">
                  {activeTerms.map((t) => (
                    <li key={t.id}>
                      {t.label}: {formatDecimal((weights[t.id] ?? 50) / 50, 1)}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <Button
                  variant="primary"
                  onClick={onSave}
                  loading={saveRanking.isPending}
                  disabledReason={
                    totalWeight === 0
                      ? copy("results.E_WEIGHTS.cause")
                      : undefined
                  }
                >
                  {copy("results.consensus.save")}
                </Button>
              </div>
              {saveRanking.error ? (
                <ErrorPanel error={asAppError(saveRanking.error)} />
              ) : null}
            </section>
          ) : null}

          {aggregates.data && hasEngineAgreement(aggregates.data) ? (
            <EngineAgreement doc={aggregates.data} selectedLigand={picked} onSelectLigand={setPicked} />
          ) : null}

          {previewRows.length > 0 ? (
            <section className="space-y-2 panel p-5" data-consensus-preview={preview.kind}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-[600] text-ink">{copy('ui.results_page.title')}</h2>
                <Tag>{preview.kind === 'live' ? copy('results.consensus.live_preview') : copy('results.consensus.saved_preview')}</Tag>
              </div>
              {preview.kind === 'saved' ? <p className="text-xs text-ink-3" data-consensus-saved-note="">{copy('results.consensus.preview_saved_note')}</p> : null}
              <ul className="space-y-1 text-sm">
                {previewRows.slice(0, 10).map((r) => (
                  <li
                    key={r.ligand}
                    className={cn('flex items-center justify-between border-b border-line py-1 last:border-0', r.ligand === picked && 'row-selected px-2')}
                    data-selected={r.ligand === picked ? 'true' : undefined}
                    data-ranking-row={r.ligand}
                  >
                    <span className="flex items-center gap-2">
                      <span className="mono text-ink">{r.ligand}</span>
                      {r.pareto ? <Tag tone="strong">{copy('results.consensus.pareto_badge')}</Tag> : null}
                    </span>
                    <span className="num flex items-center gap-2 text-ink-2">
                      {r.rankDiff > 0 ? (
                        <Tag tone="strong">{copy('results.consensus.delta_up', { delta: formatCount(r.rankDiff) })}</Tag>
                      ) : r.rankDiff < 0 ? (
                        <Tag tone="neutral">{copy('results.consensus.delta_down', { delta: formatCount(Math.abs(r.rankDiff)) })}</Tag>
                      ) : null}
                      <span>
                        {typeof r.rank === 'number' ? `#${formatCount(r.rank)}` : null}{' '}
                        {typeof r.combined === 'number' ? `(${formatDecimal(r.combined, 2)})` : null}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : ranking.data ? (
            <section className="panel p-5" data-consensus-not-saved="">
              <p className="text-sm text-ink-2">{copy('results.consensus.not_saved')}</p>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
