// The Scores section of the molecule page (UX_SPEC 6.4): a card per quantity an engine reported, each with its provenance popover; then how
// the engine's search ended (the engine's own words), the AutoDock4Zn NA-TZ reading, and the notices raised for this molecule and engine.
// All of it is read from the engine's cell of the molecule document (see engineScores.ts).
import type { Notice } from "../../shared/api";
import { formatCount, formatDecimal, formatKiBounds, kiToNanomolar } from "../../shared/lib";
import { copy } from "../../shared/messages";
import { NoticeRow } from "../../shared/notices";
import { EngineChip, Figure, Tag } from "../../shared/ui";
import {
  engineNotices,
  naTzView,
  scoreCards,
  searchFacts,
  type EngineCell,
  type ScoreCard,
  type ScoreFigure,
} from "./engineScores";
import { fetchExplain } from "./explain";

/** The two ends of a derived Ki, worded in their own units, or null when the server sent no range (a bare point is never given a range here). */
function kiRange(figure: ScoreFigure): string | null {
  const range = figure.uncertainty;
  if (!range) return null;
  const low = kiToNanomolar(range.low, figure.unit);
  const high = kiToNanomolar(range.high, figure.unit);
  return low === null || high === null ? null : formatKiBounds(low, high);
}

/** One card: the label, the figure with its popover, the Ki range when the server sent one, and what the number means. */
export function ScoreCardView({ card, runId, ligand, showEngine = false }: { card: ScoreCard; runId: string; ligand: string; showEngine?: boolean }) {
  const range = card.isKi ? kiRange(card.figure) : null;
  const field = card.explainField;
  return (
    <div className="flex flex-col justify-between space-y-2 rounded-2 border border-line bg-surface-2 p-3.5" data-score-card={card.id}>
      <dt className="flex items-center gap-2 text-xs font-[600] text-ink">
        {showEngine && card.engine ? <EngineChip engine={card.engine} /> : null}
        <span>{card.label}</span>
      </dt>
      <dd className="space-y-1">
        <div className="text-base font-[600]">
          <Figure
            figure={card.figure}
            basis={card.figure.basis ?? `score:${card.id}:${ligand}`}
            provenance={card.provenance}
            explain={field ? () => fetchExplain(runId, ligand, field) : undefined}
            invalid={card.invalid}
            kind={card.kind}
          />
        </div>
        {range ? (
          <p className="num text-xs text-ink-2" data-ki-range>
            {copy("results.molecule.score.adg_ki.range", { range })}
          </p>
        ) : null}
        <p className="text-xs text-ink-3">{card.hint}</p>
      </dd>
    </div>
  );
}

function SearchBlock({ engine, cell }: { engine: string; cell: EngineCell }) {
  const facts = searchFacts(cell);
  if (!facts) return null;
  return (
    <section className="space-y-1.5 rounded-2 border border-line bg-surface-2 p-3.5 text-sm" data-search-facts={engine}>
      <h4 className="text-xs font-[600] text-ink">{copy("results.molecule.search.title")}</h4>
      {facts.stopText ? (
        <p className="flex flex-wrap items-center gap-2" data-stop-reason={facts.notConverged ? "not_converged" : "ended"}>
          <span className="text-ink-3">{copy("results.molecule.search.stop")}</span>
          <span className="text-ink">{facts.stopText}</span>
          {facts.notConverged ? <Tag tone="strong">{copy("results.molecule.search.not_converged")}</Tag> : null}
        </p>
      ) : null}
      <ul className="num m-0 grid list-none gap-0.5 p-0 text-xs text-ink-2">
        {facts.topCluster ? (
          <li data-search-fact="top_cluster">
            {facts.topCluster.of !== null
              ? copy("results.molecule.search.top_cluster", { size: formatCount(facts.topCluster.size), total: formatCount(facts.topCluster.of) })
              : copy("results.molecule.search.top_cluster_only", { size: formatCount(facts.topCluster.size) })}
          </li>
        ) : null}
        {facts.clusters !== null ? <li data-search-fact="clusters">{copy("results.molecule.search.clusters", { count: facts.clusters, number: formatCount(facts.clusters) })}</li> : null}
        {facts.runEnergies ? (
          <li data-search-fact="run_energies">
            {copy("results.molecule.search.run_energies", { low: formatDecimal(facts.runEnergies.low, 2), high: formatDecimal(facts.runEnergies.high, 2) })}
          </li>
        ) : null}
        {facts.evals ? (
          <li data-search-fact="evals">
            {facts.evals.limit !== null
              ? copy("results.molecule.search.evals", { done: formatCount(facts.evals.done), limit: formatCount(facts.evals.limit) })
              : copy("results.molecule.search.evals_only", { done: formatCount(facts.evals.done) })}
          </li>
        ) : null}
      </ul>
    </section>
  );
}

/** The reading of the AutoDock4Zn NA-TZ check on the top pose, in numbers; the explanation is the notice, raised when the top pose is held. */
function NaTzBlock({ cell }: { cell: EngineCell }) {
  const view = naTzView(cell);
  if (!view) return null;
  const common = { capture: formatDecimal(view.capture, 1), reach: formatDecimal(view.reach, 1) };
  const params = view.state === "none" ? common : { ...common, distance: formatDecimal(view.distance, 2), atom: view.atom ?? "?" };
  return (
    <section className="space-y-1 rounded-2 border border-line bg-surface-2 p-3.5 text-sm" data-na-tz={view.state}>
      <h4 className="text-xs font-[600] text-ink">{copy("results.molecule.na_tz.title")}</h4>
      <p className="text-ink-2">
        {view.state === "captured"
          ? copy("results.molecule.na_tz.captured", params)
          : view.state === "close"
            ? copy("results.molecule.na_tz.close", params)
            : copy("results.molecule.na_tz.none")}
      </p>
      {view.near > 0 ? (
        <p className="num text-xs text-ink-2" data-na-tz-pool="">
          {copy("results.molecule.na_tz.pool", { near: formatCount(view.near), pool: formatCount(view.pool), reach: common.reach })}
        </p>
      ) : null}
    </section>
  );
}

export interface EngineScoresProps {
  runId: string;
  ligand: string;
  engine: string;
  cell: EngineCell;
  /** The notices the run lists (`GET /api/runs/{id}`): the words of the ids in the cell. */
  runNotices: readonly Notice[] | undefined;
}

/** Everything the page says about one engine's result of this molecule. */
export function EngineScores({ runId, ligand, engine, cell, runNotices }: EngineScoresProps) {
  const cards = scoreCards(engine, cell);
  const notices = engineNotices(cell, runNotices, ligand);
  return (
    <div className="space-y-3" data-engine-scores={engine} data-engine-status={cell.status ?? undefined}>
      <h3 className="flex flex-wrap items-center gap-2 text-sm font-[600] text-ink">
        <EngineChip engine={engine} full />
      </h3>
      {cards.length > 0 ? (
        <dl className="grid gap-4 sm:grid-cols-3">
          {cards.map((card) => (
            <ScoreCardView key={card.id} card={card} runId={runId} ligand={ligand} />
          ))}
        </dl>
      ) : null}
      <SearchBlock engine={engine} cell={cell} />
      <NaTzBlock cell={cell} />
      {notices.length > 0 ? (
        <ul className="m-0 grid list-none gap-2 p-0" data-engine-notices={engine}>
          {notices.map((notice) => (
            <NoticeRow key={notice.id} notice={notice} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
