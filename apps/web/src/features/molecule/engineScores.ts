// What the molecule page says about each engine's result (UX_SPEC 6.4 Scores; API_CONTRACT 8.11): the score and the extras the engine
// reported, how its search ended, the notices raised for this molecule, and the AutoDock4Zn NA-TZ reading. Everything here is read from
// the cell the server sends in `engines[id]`; nothing is guessed from an engine id except which catalogue words name a quantity.
// @copy-domains: results engines flex   (the words of a quantity are `engines.<engine>.score.<key>.*`, a notice's are `engines.<code>.*`)
import type { Notice } from "../../shared/api";
import { engineName } from "../../shared/chem";
import { formatDecimal } from "../../shared/lib";
import { copy, copyCode, hasCopy, type Params } from "../../shared/messages";
import type { FigureKind, FigureProps } from "../../shared/ui";
import type { FigureLike, PoseNaTz } from "./poseList";

/** A figure as the server sends it for a score: `invalid` marks one Ligandry declared not valid (the figure's `reason` says why). */
export type ScoreFigure = FigureLike & { invalid?: boolean | string | null };

export interface StopDoc {
  reason?: string | null;
  text?: string | null;
  evals_performed?: number | null;
  evals_set?: number | null;
  generations_used?: number | null;
  generations_max?: number | null;
  basis?: string | null;
}

/** The AutoDock4Zn NA-TZ reading of an engine's result (API_CONTRACT 5.9a): which poses of the search hold an NA atom next to a TZ pseudo-atom. */
export interface NaTzDoc {
  tz_atoms?: number;
  pool?: number;
  pool_near?: number;
  pool_captured?: number;
  na_atoms?: number;
  top_run?: number | null;
  top?: PoseNaTz | null;
  retyped?: number[];
  capture_A?: number;
  near_A?: number;
}

/** One `engines[id]` cell of the molecule document, as far as the page reads it. Every field may be absent. */
export interface EngineCell {
  status?: string;
  score?: ScoreFigure;
  extras?: Record<string, ScoreFigure>;
  error?: string | null;
  code?: string | null;
  message?: string | null;
  /** The ids of the notices raised for this molecule and engine (`<code>:<molecule>`); their words are in the run's notices. */
  notices?: unknown;
  flex?: { valid?: boolean | null; free_bonds?: number | null; penalty_per_free_bond?: number | null; engine_confirmed?: { value?: number | null } | null } | null;
  stop?: StopDoc | null;
  /** The contract (8.11) puts the code here; the server marks the score figure instead, so both are read. */
  invalid?: string | null;
  na_tz?: NaTzDoc | null;
}

/** The engines' short names in the catalogue (`engines.adg.score.score.label`). */
const SHORT: Record<string, string> = { "autodock-gpu": "adg", gnina: "gn", "vina-gpu": "vg", boltz2: "b2", dynamicbind: "db" };

/** The stop reasons that mean a limit, not the engine's own convergence test, ended the search (the server's `NOT_CONVERGED_REASONS`). */
const NOT_CONVERGED = ["evaluation_cap", "generation_cap"];

/** The code of the notice and of the row flag for a top pose held by a TZ pseudo-atom (API_CONTRACT 5.9a). */
export const NA_TZ_CAPTURE = "ADG-NA-TZ-CAPTURE";

/** The extras worth a card of their own, per engine, in reading order. The rest of an engine's extras are in its provenance. */
const HEADLINE_EXTRAS: Record<string, readonly string[]> = {
  "autodock-gpu": ["ki_uM"],
  gnina: ["cnn_affinity", "cnn_score", "cnn_vs", "cnn_variance"],
  boltz2: ["binder_probability", "affinity_value", "confidence_score"],
  dynamicbind: ["lddt"],
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The code a score was declared not valid for, or null. The cell's own `invalid` wins, then the score figure's mark, then the audit's verdict. */
export function invalidOf(cell: EngineCell | undefined, figure: ScoreFigure | null | undefined = cell?.score): string | null {
  if (typeof cell?.invalid === "string" && cell.invalid) return cell.invalid;
  const mark = figure?.invalid;
  if (typeof mark === "string" && mark) return mark;
  if (mark === true) return /^([A-Z][A-Z_]+):/.exec(figure?.reason ?? "")?.[1] ?? "ENGINE_DISAGREES";
  if (cell?.flex?.valid === false) return "ENGINE_DISAGREES";
  return null;
}

export interface ScoreCard {
  id: string;
  engine: string | null;
  /** `score` for the engine's own score, else the key of the extra (`ki_uM`, `cnn_affinity`). */
  key: string;
  label: string;
  hint: string;
  figure: ScoreFigure;
  kind?: FigureKind;
  isKi?: boolean;
  invalid: string | null;
  /** What the provenance popover asks the server to explain (`<engine>.<key>`); null for a card whose five parts the document carries. */
  explainField: string | null;
  provenance?: FigureProps["provenance"];
}

/** Which quantity an engine's primary score is, when the engine can be asked for several (Boltz-2's depends on what the screen asked it for). */
function primaryQuantity(engine: string, cell: EngineCell): string {
  if (engine !== "boltz2") return "score";
  const unit = cell.score?.unit ?? "";
  if (unit === "probability") return "binder_probability";
  if (unit === "confidence") return "confidence_score";
  if (unit.startsWith("log10")) return "affinity_value";
  return "score";
}

function wordsOf(engine: string, key: string): { label: string; hint: string } | null {
  const short = SHORT[engine];
  if (!short || !hasCopy(`engines.${short}.score.${key}.label`)) return null;
  return { label: copyCode("engines", `${short}.score.${key}`, "label"), hint: copyCode("engines", `${short}.score.${key}`, "definition") };
}

function primaryWords(engine: string, cell: EngineCell): { label: string; hint: string } {
  if (engine === "autodock-gpu") {
    return { label: copy("results.molecule.score.adg_dg.label"), hint: copy("results.molecule.score.adg_dg.hint") };
  }
  const named = wordsOf(engine, primaryQuantity(engine, cell));
  if (named) return named;
  const lower = cell.score?.direction !== "higher_better";
  return {
    label: copy("results.molecule.score.engine_score", { engine: engineName(engine) }),
    hint: lower ? copy("results.molecule.score.generic_lower") : copy("results.molecule.score.generic_higher"),
  };
}

/** A figure whose unit is a range (`0 to 1`) says it in the hint; the number beside it is not followed by those words. */
const withoutRangeUnit = (figure: ScoreFigure): ScoreFigure => (figure.unit === "0 to 1" ? { ...figure, unit: null } : figure);

function extraCard(engine: string, key: string, figure: ScoreFigure, invalid: string | null): ScoreCard | null {
  const base = { id: `${engine}:${key}`, engine, key, invalid, explainField: `${engine}.${key}` };
  switch (key) {
    case "ki_uM":
      return {
        ...base,
        label: copy("results.molecule.score.adg_ki.label"),
        hint: copy("results.molecule.score.adg_ki.hint"),
        figure,
        kind: "ki",
        isKi: true,
      };
    case "cnn_affinity":
      return {
        ...base,
        label: copy("results.molecule.score.gn_cnnaffinity.label"),
        hint: copy("results.molecule.score.gn_cnnaffinity.hint"),
        figure,
        kind: "affinity",
      };
    case "cnn_score":
      return {
        ...base,
        label: copy("results.molecule.score.gn_cnnscore.label"),
        hint: copy("results.molecule.score.gn_cnnscore.hint"),
        figure: withoutRangeUnit(figure),
        kind: "probability",
      };
    default: {
      const words = wordsOf(engine, key);
      if (!words) return null;
      const probability = key === "binder_probability" || key === "confidence_score" || key === "lddt";
      return { ...base, ...words, figure: probability ? withoutRangeUnit(figure) : figure, kind: probability ? "probability" : key === "affinity_value" ? "affinity" : undefined };
    }
  }
}

/** The cards of one engine: its own score first, then the extras that matter, each with the words the catalogue has for that quantity. */
export function scoreCards(engine: string, cell: EngineCell): ScoreCard[] {
  const cards: ScoreCard[] = [];
  const invalid = invalidOf(cell, cell.score);
  if (cell.score) {
    const kind: FigureKind | undefined = engine === "boltz2" || engine === "dynamicbind" ? "affinity" : undefined;
    const probability = engine === "boltz2" && primaryQuantity(engine, cell) !== "affinity_value";
    cards.push({
      id: `${engine}:score`,
      engine,
      key: "score",
      ...primaryWords(engine, cell),
      figure: probability ? withoutRangeUnit(cell.score) : cell.score,
      kind: probability ? "probability" : kind,
      invalid,
      explainField: `${engine}.score`,
    });
  }
  const primary = primaryQuantity(engine, cell);
  for (const key of HEADLINE_EXTRAS[engine] ?? []) {
    const figure = cell.extras?.[key];
    if (!figure || key === primary) continue;
    const card = extraCard(engine, key, figure, invalid);
    if (card) cards.push(card);
  }
  return cards;
}

/** The columns of the first design of the molecule document (`scores`, keyed by column id): the fake API and older fixtures still send them. */
const LEGACY_COLUMNS: Record<string, { engine: string; words: string; kind?: FigureKind; isKi?: boolean }> = {
  "adg.dg": { engine: "autodock-gpu", words: "adg_dg" },
  autodock_dg: { engine: "autodock-gpu", words: "adg_dg" },
  "gn.cnnaffinity": { engine: "gnina", words: "gn_cnnaffinity" },
  "gn.cnnscore": { engine: "gnina", words: "gn_cnnscore" },
  "adg.ki": { engine: "autodock-gpu", words: "adg_ki", kind: "ki", isKi: true },
};

/** One card per column of a document that carries the `scores` map; the real server sends `engines` instead (see scoreCards). */
export function legacyScoreCards(
  scores: Record<string, ScoreFigure>,
  explain: Record<string, FigureProps["provenance"]> | undefined,
  invalid: string | null,
): ScoreCard[] {
  return Object.entries(scores).map(([column, figure]): ScoreCard => {
    const known = LEGACY_COLUMNS[column.toLowerCase()];
    const base = { id: `legacy:${column}`, key: column, figure, invalid, explainField: null, provenance: explain?.[column] };
    if (known) {
      return {
        ...base,
        engine: known.engine,
        label: copyCode("results", `molecule.score.${known.words}`, "label"),
        hint: copyCode("results", `molecule.score.${known.words}`, "hint"),
        kind: known.kind,
        isKi: known.isKi,
      };
    }
    return {
      ...base,
      engine: null,
      label: column,
      hint: figure.direction === "higher_better" ? copy("results.molecule.score.generic_higher") : copy("results.molecule.score.generic_lower"),
    };
  });
}

export interface SearchFacts {
  /** The engine's own words for why the search ended, exactly as the server read them (HT11: never rewritten). */
  stopText: string | null;
  notConverged: boolean;
  topCluster: { size: number; of: number | null } | null;
  clusters: number | null;
  runEnergies: { low: number; high: number } | null;
  evals: { done: number; limit: number | null } | null;
}

/** How an AutoDock-GPU search ended and how much of it agreed; null for an engine that reports none of it. */
export function searchFacts(cell: EngineCell): SearchFacts | null {
  const extra = (key: string): number | null => {
    const value = cell.extras?.[key]?.value;
    return finite(value) ? value : null;
  };
  const stop = cell.stop ?? null;
  const stopText = typeof stop?.text === "string" && stop.text ? stop.text : null;
  const size = extra("top_cluster_size");
  // The energies of the runs, as the extras carry them, else as the score's own range (the server words it `run energies (same seed)`).
  const spread = cell.score?.uncertainty ?? null;
  const low = extra("run_energy_min") ?? (spread && finite(spread.low) ? spread.low : null);
  const high = extra("run_energy_max") ?? (spread && finite(spread.high) ? spread.high : null);
  const done = (stop && finite(stop.evals_performed) ? stop.evals_performed : null) ?? extra("evals_performed");
  const limit = (stop && finite(stop.evals_set) ? stop.evals_set : null) ?? extra("evals_set");
  const facts: SearchFacts = {
    stopText,
    notConverged: NOT_CONVERGED.includes(stop?.reason ?? ""),
    topCluster: size === null ? null : { size, of: extra("n_poses") },
    clusters: extra("n_clusters"),
    runEnergies: low !== null && high !== null ? { low, high } : null,
    evals: done === null ? null : { done, limit },
  };
  return facts.stopText || facts.topCluster || facts.clusters !== null || facts.runEnergies || facts.evals ? facts : null;
}

export type NaTzView =
  | { state: "captured" | "close"; distance: number; atom: number | null; capture: number; reach: number; near: number; pool: number }
  | { state: "none"; capture: number; reach: number; near: number; pool: number };

/** The NA-TZ reading of the top pose in words' parts; null when the server measured none (not an AutoDock4Zn run) or left out a number the words need. */
export function naTzView(cell: EngineCell): NaTzView | null {
  const doc = cell.na_tz;
  const top = doc?.top;
  if (!doc || !top || !finite(doc.capture_A) || !finite(doc.near_A) || !finite(doc.pool)) return null;
  const common = { capture: doc.capture_A, reach: doc.near_A, near: finite(doc.pool_near) ? doc.pool_near : 0, pool: doc.pool };
  if (top.captured && finite(top.min_distance_A)) return { state: "captured", distance: top.min_distance_A, atom: top.atom ?? null, ...common };
  if (top.n_na > 0 && finite(top.min_distance_A)) return { state: "close", distance: top.min_distance_A, atom: top.atom ?? null, ...common };
  return { state: "none", ...common };
}

const SEVERITY: Record<string, Notice["severity"]> = { ENGINE_DISAGREES: "invalid", FROZEN_MOVED: "invalid", "GN-RANK": "info" };

/** The catalogue's words for a notice the run document no longer carries (it lists the last 200 only), with the numbers this cell has. */
function fallbackNotice(id: string, cell: EngineCell, ligand: string): Notice {
  const code = id.split(":")[0] ?? id;
  const top = cell.na_tz?.top;
  const away = top?.min_distance_A;
  const params: Params = {
    reason: cell.stop?.text ?? undefined,
    distance: finite(away) ? formatDecimal(away, 2) : undefined,
    atom: top?.atom ?? undefined,
    near: cell.na_tz?.pool_near,
    pool: cell.na_tz?.pool,
    reach: cell.na_tz?.near_A,
    a: cell.flex?.engine_confirmed?.value ?? undefined,
    b: cell.flex?.free_bonds ?? undefined,
  };
  const domain = hasCopy(`engines.${code}.title`) ? "engines" : hasCopy(`flex.${code}.title`) ? "flex" : null;
  const field = (name: string): string | null => (domain && hasCopy(`${domain}.${code}.${name}`) ? copyCode(domain, code, name, params) : null);
  return {
    id,
    code,
    severity: SEVERITY[code] ?? "heads_up",
    title: field("title") ?? code,
    cause: field("cause") ?? (domain === "flex" ? field("text") : null),
    effect: field("effect"),
    raw: null,
    evidence: null,
    fixes: [],
    group: code,
    persistent: true,
    subject: { kind: "ligand", id: ligand },
  };
}

/**
 * The notices of one engine's result, each as the run raised it, or in the catalogue's words when the run no longer lists it. A top pose held
 * by a TZ pseudo-atom always carries its notice: a run measured after the fact (an older one, read on the fly) never raised it.
 */
export function engineNotices(cell: EngineCell, runNotices: readonly Notice[] | undefined, ligand: string): Notice[] {
  const ids = Array.isArray(cell.notices) ? cell.notices.filter((id): id is string => typeof id === "string") : [];
  const notices = ids.map((id) => runNotices?.find((n) => n.id === id) ?? fallbackNotice(id, cell, ligand));
  if (naTzView(cell)?.state === "captured" && !notices.some((n) => n.code === NA_TZ_CAPTURE)) {
    notices.push(fallbackNotice(`${NA_TZ_CAPTURE}:${ligand}`, cell, ligand));
  }
  return notices;
}
