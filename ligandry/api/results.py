"""Results of a screen: rows, pages, CSV, summary, charts, one molecule, explain, ranking, presets.

The data layer is `ligandry.results` (figures, `ResultsTable`, summary, aggregates, explain); this module is the
HTTP face of it (API_CONTRACT 8.10 to 8.13). The router has no prefix: `runs.py` includes it under `/api`.

Two shapes share `GET /runs/{id}/results`: without `cursor` or `limit` the original envelope
`{results: Row[], ranking?: Ranked[]}` (unpaged, kept for compatibility); with either, a `Page` of one row per
molecule with a cell per engine.
"""

from __future__ import annotations

import json
import statistics
import threading
from collections import OrderedDict
from typing import Any, Dict, List, Literal, Optional, Tuple, Union

from fastapi import APIRouter, Query
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from .. import consensus
from .. import results as shaped
from ..chem import medchem_profile, sar_neighbors
from ..consensus import Term
from ..poses import pose_id as make_pose_id
from ..timestamps import iso_z
from .errors import ErrorBody, LigandryError, Subject
from .runstate import get_run, redact, store

router = APIRouter(tags=["results"])
METHODS = ("minmax", "rank", "rrf")
MAX_LIMIT = 1000
DEFAULT_LIMIT = 200


# ---- response models (API_CONTRACT 8.10 to 8.13) -------------------------------------------------------------
# The models check what the routes answer and document it for the generated client. Every route that answers with a
# model also says `response_model_exclude_unset=True`: a key the code did not write is not invented (a figure that
# has no `unit` has no `unit`), so the answers are exactly the documents `ligandry.results` builds. Nested documents
# that vary by engine stay plain mappings; every model allows extra keys, so a field added later is not dropped.
Direction = Literal["lower_better", "higher_better"]
FigureState = Literal["value", "zero", "estimated", "missing", "not_applicable", "nonfinite", "pending", "failed"]
Control = Literal["binder", "nonbinder"]
Invalid = Literal["ENGINE_DISAGREES", "FROZEN_MOVED", "POSE_OUTSIDE_BOX"]


class Figure(BaseModel):
    """One number with its state (UX_SPEC 8.12): a blank is never ambiguous. `basis` says where the number comes from."""
    model_config = ConfigDict(extra="allow")
    state: FigureState
    basis: str
    value: Optional[Union[int, float]] = None
    unit: Optional[str] = None
    direction: Optional[Direction] = None
    reason: Optional[str] = None
    raw: Optional[str] = None
    code: Optional[str] = None
    uncertainty: Optional[Dict[str, Any]] = Field(None, description="`{low, high}` and what it is the spread of")
    evidence: Optional[str] = None


class PoseSummary(BaseModel):
    model_config = ConfigDict(extra="allow")
    best_pose_id: Optional[str] = None
    n_poses: Optional[int] = None
    engine_top_pose_id: Optional[str] = None
    in_box: Optional[bool] = None
    format: Optional[str] = None


class ResultRow(BaseModel):
    """One (molecule, engine) result. `pose_path` is deprecated and carries no server path; use `poses_url`."""
    model_config = ConfigDict(extra="allow")
    run_id: str
    ligand: str
    engine: str
    status: Literal["done", "failed", "skipped"]
    score: Optional[float] = None
    direction: Optional[Direction] = None
    extras: Dict[str, Any] = Field(default_factory=dict)
    pose_path: Optional[str] = None
    error: Optional[str] = None
    updated: Optional[float] = None
    updated_at: Optional[str] = None
    score_figure: Figure
    extras_figures: Dict[str, Figure] = Field(default_factory=dict)
    code: Optional[str] = None
    raw: Optional[str] = None
    flex: Optional[Dict[str, Any]] = None
    notices: List[Dict[str, Any]] = Field(default_factory=list)
    invalid: Optional[Invalid] = None
    pose: Optional[PoseSummary] = None
    poses_url: Optional[str] = None
    seeds: Optional[List[Any]] = None
    replicate: Optional[int] = None
    control: Optional[Control] = None
    stop_reason: Optional[str] = None


class RankedLigand(BaseModel):
    """One entry of `ranking` in the unpaged envelope: the combined score of a recipe, or why it is missing."""
    model_config = ConfigDict(extra="allow")
    ligand: str
    combined_score: Optional[float] = None
    complete: bool
    missing: List[str] = Field(default_factory=list)


class ResultsEnvelope(BaseModel):
    """`GET /api/runs/{id}/results` without `cursor` or `limit`: every result row, unpaged (kept for compatibility)."""
    model_config = ConfigDict(extra="allow")
    results: List[ResultRow]
    ranking: Optional[List[RankedLigand]] = None


class EngineCell(BaseModel):
    """What one engine said about one molecule, inside a paged row."""
    model_config = ConfigDict(extra="allow")
    status: str
    score: Figure
    extras: Dict[str, Figure] = Field(default_factory=dict)
    ligand_efficiency: Optional[Figure] = None
    lle: Optional[Figure] = None
    code: Optional[str] = None
    message: Optional[str] = None
    notices: List[str] = Field(default_factory=list)
    seeds: Optional[List[Any]] = None
    best_pose_id: Optional[str] = None
    in_box: Optional[bool] = None
    spread: Optional[Dict[str, Any]] = None
    invalid: Optional[Invalid] = None
    receptor_mode: Optional[str] = None
    cofactors_excluded: Optional[bool] = None
    excluded_cofactors: Optional[List[str]] = None
    waters_excluded: Optional[bool] = None
    na_tz: Optional[Dict[str, Any]] = Field(None, description="AutoDock4Zn NA-TZ reading of an AutoDock-GPU result whose maps carry TZ pseudo-atoms: "
                                                              "`top` (the top pose's nearest NA atom to a TZ and whether it is within `capture_A`), "
                                                              "`pool` and `pool_near` (poses, and those with an NA atom within `near_A`), `retyped`")


class LigandResultRow(BaseModel):
    """One molecule with one cell per engine (`view=by_ligand`)."""
    model_config = ConfigDict(extra="allow")
    ligand: str
    rank: Optional[int] = None
    combined: Optional[Figure] = None
    complete: Optional[bool] = None
    thumbnail_url: Optional[str] = None
    control: Optional[Control] = None
    is_hit: Optional[bool] = Field(None, description="a hit under the summary's default hit rule (the whole list, whatever its length; false while hit calls are withheld)")
    flags: List[str] = Field(default_factory=list)
    flex: Optional[Dict[str, Any]] = None
    smiles: Optional[str] = None
    heavy_atoms: Optional[int] = None
    formal_charge: Optional[int] = None
    protonation: Optional[Dict[str, Any]] = None
    ligand_efficiency: Optional[Figure] = None
    lle: Optional[Figure] = None
    chemotype: Optional[Dict[str, Any]] = None
    status: str
    problems: int = 0
    engines: Dict[str, EngineCell] = Field(default_factory=dict)


class ResultScoreColumn(BaseModel):
    id: str
    engine: str
    label: str
    unit: Optional[str] = None
    direction: Optional[Direction] = None
    description: Optional[str] = None
    primary: bool


class PageOfLigandResultRow(BaseModel):
    """`Page<LigandResultRow>` (API_CONTRACT 1.4): `unfiltered` and `hidden` say what the filters and `include_failed` took out."""
    model_config = ConfigDict(extra="allow")
    rows: List[LigandResultRow]
    columns: List[ResultScoreColumn] = Field(default_factory=list)
    next_cursor: Optional[str] = None
    total: int
    total_is_estimate: bool = False
    unfiltered: Optional[int] = None
    hidden: Optional[int] = None
    applied: Dict[str, str]
    ranking: Optional[Dict[str, Any]] = Field(None, description="present when the rows are ranked by a recipe: `{source: 'weights' | 'preset' | 'saved', method, terms}`; "
                                                                "`rank` is then the position in it (null for a molecule that lacks a term) and `combined` its score")


class Comparable(BaseModel):
    """What the finished results of the screen share (`text`) and where they differ (`not_comparable`), read from their own records; a flag is
    false only where the data show a difference."""
    model_config = ConfigDict(extra="allow")
    protein: bool
    box: bool
    flexibility: bool
    engine_versions: bool
    seeds: bool
    text: List[str]
    not_comparable: List[str] = Field(default_factory=list)


class HitGateDoc(BaseModel):
    model_config = ConfigDict(extra="allow")
    gated: bool = False
    reason_code: Optional[str] = None
    reason: Optional[str] = None
    auc: Optional[float] = None
    auc_threshold: float = 0.5
    raw_hits: int = 0
    raw_hit_names: List[str] = Field(default_factory=list)
    raw_hit_names_truncated: bool = Field(False, description="`raw_hit_names` is a preview: `raw_hits` is the count")
    failed_controls: List[str] = Field(default_factory=list)
    failed_control_codes: Dict[str, str] = Field(default_factory=dict, description="control -> the code its engine gave for the failure (for example `ADG-DLG-TRUNCATED`)")


class SummaryFound(BaseModel):
    """The 'what we found' sentence with the rule that produced it; no threshold lives in the page (AC-RESULTS-03)."""
    model_config = ConfigDict(extra="allow")
    text: str
    hits: int
    rule: Dict[str, Any]
    hit_names: List[str] = Field(default_factory=list, description="a preview: the first hits, at most 200; `hits` is the count")
    hit_names_truncated: bool = Field(False, description="`hit_names` lists fewer molecules than `hits` counts; whether one molecule is a hit is `is_hit` of its row or its page")
    hit_gated: bool = False
    hit_gate: Optional[HitGateDoc] = None
    comparable: Comparable


class HowSure(BaseModel):
    model_config = ConfigDict(extra="allow")
    text: str
    replicates: int
    suggestion: Optional[Dict[str, Any]] = None


class EngineSummary(BaseModel):
    model_config = ConfigDict(extra="allow")
    docked: int
    best: Figure
    median: Figure
    worst: Figure
    receptor_mode: Optional[str] = None
    cofactors_excluded: Optional[bool] = None
    excluded_cofactors: Optional[List[str]] = None
    waters_excluded: Optional[bool] = None


class NaTzSummary(BaseModel):
    """The AutoDock4Zn NA-TZ check of a run (ligandry/natz.py), present only when the run's maps carry TZ pseudo-atoms and a result was measured.

    `top_captured` counts the top-ranked poses with an atom typed NA within `capture_A` of a TZ (the artefact's signature: it settles 0.2 to
    0.4 A from the pseudo-atom), `pool_near` counts the poses of the whole pool (`pool_poses`) with one within `near_A`. Both are counts of what was
    measured, with `text` as the sentence for a page or a report."""
    model_config = ConfigDict(extra="allow")
    measured: int = Field(description="results (molecule, engine) whose poses were measured")
    with_na: int = Field(description="of those, the molecules with at least one atom typed NA")
    top_captured: int
    captured: List[str] = Field(default_factory=list, description="the first 50 molecules whose top pose is captured")
    pool_poses: int
    pool_near: int
    retyped_molecules: int = Field(description="molecules docked with a retype of NA atoms to N (your choice, written in the plan)")
    capture_A: float
    near_A: float
    text: str


class ResultsSummary(BaseModel):
    """`GET /api/runs/{id}/results/summary`: the found-card. The legacy flat keys (`rule`, `hits`, `hit_names`, `engine`,
    `direction`, `unit`, `seeds`) stay beside the contract's `found`, `control`, `how_sure`, `counts` and `per_engine`."""
    model_config = ConfigDict(extra="allow")
    found: SummaryFound
    control: Optional[Dict[str, Any]] = None
    how_sure: HowSure
    counts: Dict[str, Any]
    per_engine: Dict[str, EngineSummary]
    na_tz: Optional[NaTzSummary] = None
    cofactor_warnings: Optional[List[Dict[str, Any]]] = None
    enrichment: Optional[Dict[str, Any]] = None
    diversity: Optional[Dict[str, Any]] = None
    rule: Optional[Dict[str, Any]] = None
    hits: Optional[int] = None
    hit_names: Optional[List[str]] = None
    hit_names_truncated: Optional[bool] = None
    not_comparable: Optional[List[str]] = Field(None, description="where the results of the screen differ (the same list as `found.comparable.not_comparable`)")
    hit_gated: Optional[bool] = None
    hit_gate: Optional[HitGateDoc] = None
    engine: Optional[str] = None
    direction: Optional[Direction] = None
    unit: Optional[str] = None
    seeds: Optional[Dict[str, Any]] = None


class Lane(BaseModel):
    """One engine's distribution of scores: `counts[i]` molecules between `edges[i]` and `edges[i + 1]`."""
    model_config = ConfigDict(extra="forbid")
    edges: List[float]
    counts: List[int]
    n: int
    unit: Optional[str] = None
    direction: Optional[Direction] = None
    control: Optional[float] = Field(None, description="the control compound's score on this engine, when the screen has one")
    control_band: Optional[Dict[str, float]] = Field(None, description="`{low, high}` of the control's spread; null until replicates exist")


class Slope(BaseModel):
    value: float
    basis: str = Field(description="where the number comes from (L3)")


class SizeLane(BaseModel):
    """Score against free bonds for one engine; above `row_cap` points the scatter is `bins2d` and `points` is null."""
    model_config = ConfigDict(extra="forbid")
    n: int
    points: Optional[List[Tuple[float, float]]] = Field(None, description="[free bonds, score] per molecule")
    names: Optional[List[str]] = Field(None, description="the molecule of each point, in the same order")
    bins2d: Optional[Dict[str, Any]] = None
    slope_per_bond: Optional[Slope] = Field(None, description="AutoDock's torsional coefficient, drawn only for its own score")


class AgreementPair(BaseModel):
    """Two engines' ranks of the molecules both scored."""
    model_config = ConfigDict(extra="forbid")
    x: str
    y: str
    n: int
    spearman: Optional[float] = None
    rank_points: Optional[List[Tuple[float, float]]] = None
    names: Optional[List[str]] = Field(None, description="the molecule of each point, in the same order")
    bins2d: Optional[Dict[str, Any]] = None


class RankMatrix(BaseModel):
    """Full symmetric matrices in the order of `engines`: the diagonal is 1 and the engine's own count."""
    model_config = ConfigDict(extra="forbid")
    engines: List[str]
    spearman: List[List[Optional[float]]]
    n: List[List[int]]


class Overlap(BaseModel):
    """The top-N lists of the engines: molecules in EXACTLY one combination of them (`a&b`: engine ids sorted, joined with `&`)."""
    model_config = ConfigDict(extra="forbid")
    n: int = Field(description="the N of the top-N lists")
    sets: Dict[str, int]
    members: Dict[str, List[str]]


class Aggregates(BaseModel):
    """`GET /api/runs/{id}/results/aggregates`: bins, agreement and overlap computed on the server (UX_SPEC 6.3, API_CONTRACT 8.10).
    A section that `charts=` did not name is absent; `profile` is reserved (`{}`) and `stability` holds multi-seed replicate statistics keyed by engine ID when available (`null` otherwise)."""
    model_config = ConfigDict(extra="forbid")
    engines: List[str]
    n: int
    top_n: int
    row_cap: int
    distribution: Optional[Dict[str, Lane]] = None
    size: Optional[Dict[str, SizeLane]] = None
    agreement: Optional[List[AgreementPair]] = None
    matrix: Optional[RankMatrix] = None
    overlap: Optional[Overlap] = None
    profile: Optional[Dict[str, Dict[str, Optional[float]]]] = None
    stability: Optional[Dict[str, Any]] = None


class RankPosition(BaseModel):
    model_config = ConfigDict(extra="allow")
    position: int
    of: int
    top_pct: float


class LigandDetail(BaseModel):
    """`GET /api/runs/{id}/results/{ligand}`: the molecule page's data, every engine's cell and where it all came from."""
    model_config = ConfigDict(extra="allow")
    ligand: str
    smiles: Optional[str] = None
    heavy_atoms: Optional[int] = None
    formal_charge: Optional[int] = None
    protonation: Optional[Dict[str, Any]] = None
    ligand_efficiency: Optional[Figure] = None
    lle: Optional[Figure] = None
    chemotype: Optional[Dict[str, Any]] = None
    medchem: Optional[Dict[str, Any]] = None
    sar_neighbors: List[Dict[str, Any]] = Field(default_factory=list)
    rank: Optional[RankPosition] = None
    control: Optional[Control] = None
    flags: List[str] = Field(default_factory=list)
    flex: Optional[Dict[str, Any]] = None
    status: str
    problems: int = 0
    engines: Dict[str, Dict[str, Any]]
    provenance: Dict[str, Any]
    urls: Dict[str, str]


class ExplainDoc(BaseModel):
    """The five-part provenance of one figure (UX_SPEC 6.4): what it is, how it was made, how sure, what to compare it with."""
    model_config = ConfigDict(extra="allow")
    field: str
    figure: Figure
    what: str
    how: str
    how_sure: str
    compare_with: str
    source: str


class TermAvailable(BaseModel):
    model_config = ConfigDict(extra="allow")
    source: str
    label: str
    engine: str
    unit: Optional[str] = None
    direction: Optional[Direction] = None


class SavedRanking(BaseModel):
    model_config = ConfigDict(extra="allow")
    terms: List[Dict[str, Any]]
    method: Literal["minmax", "rank", "rrf"]
    saved_at: Optional[str] = None


class NormalisedColumns(BaseModel):
    model_config = ConfigDict(extra="allow")
    ligands: List[str]
    columns: Dict[str, List[Optional[float]]]
    pareto: Optional[List[str]] = None


class RankingRow(BaseModel):
    model_config = ConfigDict(extra="allow")
    ligand: str
    combined: Optional[float] = None
    complete: bool
    rank: Optional[int] = None
    pareto: Optional[bool] = None


class Fingerprints(BaseModel):
    model_config = ConfigDict(extra="allow")
    groups: int
    text: Optional[str] = None


class RankingDoc(BaseModel):
    """A saved consensus ranking with what the browser's preview multiplies (`normalised`) and what exports use (`ranking`)."""
    model_config = ConfigDict(extra="allow")
    saved: Optional[SavedRanking] = None
    terms_available: List[TermAvailable]
    normalised: NormalisedColumns
    ranking: List[RankingRow]
    fingerprints: Fingerprints


class PresetTerm(BaseModel):
    model_config = ConfigDict(extra="allow")
    source: str
    weight: float
    direction: Direction
    label: str
    unit: Optional[str] = None


class ConsensusPreset(BaseModel):
    """A named recipe with its formula in words; `dbsa_legacy` is `compatibility` with its warning (`DB-SCORE-DIR`)."""
    model_config = ConfigDict(extra="allow")
    id: str
    legacy_id: Optional[str] = None
    title: str
    formula: str
    terms: List[PresetTerm]
    method: Literal["minmax", "rank", "rrf"]
    compatibility: bool = False
    warning: Optional[str] = None
    engines: List[str] = Field(default_factory=list)


class ConsensusPresetsDoc(BaseModel):
    model_config = ConfigDict(extra="allow")
    presets: List[ConsensusPreset]


class CsvResponse(Response):
    media_type = "text/csv"


class XlsxResponse(Response):
    media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


_ERROR_TEXT = {404: "No such screen, or no such molecule in it.", 422: "Validation: `error.fields` names the fields."}


def _errors(*statuses: int) -> Dict[int, Dict[str, Any]]:
    """`responses` entries for the refusals of a route, with the one error object (API_CONTRACT 1.2)."""
    return {status: {"model": ErrorBody, "description": _ERROR_TEXT.get(status, "Refused.")} for status in statuses}


def _json_errors(*statuses: int) -> Dict[int, Dict[str, Any]]:
    """The same for a route whose own answer is not JSON: the error is still JSON, whatever the route's media type."""
    return {status: {"description": _ERROR_TEXT.get(status, "Refused."),
                     "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorBody"}}}} for status in statuses}

_CACHE_LOCK = threading.Lock()
_CACHE: "OrderedDict[str, Tuple[tuple, shaped.ResultsTable]]" = OrderedDict()      # least recently used first
CACHE_MAX_TABLES = 4              # shaped tables kept: the screens being looked at, not every screen the server ever opened
CACHE_MAX_ROWS = 80_000           # ... and in all (a table is 3 to 5 kB a row), so a few huge screens cannot fill a long-running server


# ---- shared helpers ----------------------------------------------------------------------------
def _iso(ts: Optional[float]) -> Optional[str]:
    return iso_z(ts) if ts else None                                  # the contract's Timestamp: UTC, milliseconds, Z


def _invalid(code: str, title: str, cause: Optional[str] = None) -> LigandryError:
    return LigandryError(422, code, title, cause=cause)


def _protonation_label(sel_row: Dict[str, Any]) -> str:
    if sel_row.get("supplied"):
        return "supplied"
    changes = sel_row.get("changes") or []
    if changes:
        parts = []
        for c in changes:
            site = c.get("site") or f"{c.get('element', '')}{c.get('atom', '')}"
            if c.get("after_h", 0) < c.get("before_h", 0):
                parts.append(f"{site} (-H)")
            elif c.get("after_h", 0) > c.get("before_h", 0):
                parts.append(f"{site} (+H)")
            else:
                parts.append(site)
        return ", ".join(parts)
    return str(sel_row.get("name") or "state")


def _ligand_info(run: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    """name -> {smiles, ...} for the molecules the run was started with, when it kept them."""
    cfg = run.get("config") or {}
    out: Dict[str, Dict[str, Any]] = {}
    lib_id = cfg.get("library_id")
    if isinstance(lib_id, str) and lib_id:
        try:
            from . import libraries
            lib_dir = libraries._dir(lib_id)
            prot_map: Dict[str, Dict[str, Any]] = {}
            prot_path = lib_dir / "protonation.json"
            if prot_path.is_file():
                try:
                    receipt = json.loads(prot_path.read_text(encoding="utf-8"))
                    if receipt.get("kind") == "protonation":
                        parent_name = receipt.get("parent_name") or receipt.get("parent")
                        ph_val = receipt.get("ph")
                        for sel_row in receipt.get("selected") or []:
                            if sel_row.get("name"):
                                prot_map[sel_row["name"]] = {
                                    "parent": parent_name,
                                    "label": _protonation_label(sel_row),
                                    "probability": sel_row.get("probability"),
                                    "ph": ph_val,
                                    "charge": sel_row.get("charge"),
                                }
                except Exception:
                    pass
            cols = ("name", "smiles", "tags", "role", "heavy_atoms", "mw", "logp", "charge")
            for name, smiles, raw_tags, role, heavy_atoms, mw, logp, charge in libraries._store(lib_dir).iter_columns(cols):
                if name:
                    tags = json.loads(raw_tags) if isinstance(raw_tags, str) else list(raw_tags or [])
                    entry: Dict[str, Any] = {
                        "smiles": smiles,
                        "tags": tags,
                        "role": role,
                        "control": role == "control_binder",
                    }
                    if heavy_atoms is not None:
                        entry["heavy_atoms"] = int(heavy_atoms)
                    if mw is not None:
                        entry["mw"] = float(mw)
                    if logp is not None:
                        entry["logp"] = float(logp)
                    if charge is not None:
                        entry["formal_charge"] = int(charge)
                    if name in prot_map:
                        prot_info = dict(prot_map[name])
                        if entry.get("formal_charge") is None and prot_info.get("charge") is not None:
                            entry["formal_charge"] = int(prot_info["charge"])
                        prot_info.pop("charge", None)
                        entry["protonation"] = prot_info
                    out[name] = entry
        except Exception:
            pass
    for l in cfg.get("ligands", []):
        if isinstance(l, dict) and l.get("name"):
            merged = dict(out.get(l["name"], {}))
            merged.update({k: v for k, v in l.items() if k != "name"})
            out[l["name"]] = merged
    return out


def table_for(run_id: str) -> shaped.ResultsTable:
    """The shaped table of a run, rebuilt only when what it is made of changed: its results (count, newest update and their sum, so that
    a result replaced within the same clock second still counts), its notices, its status and the run's own update stamp (meta, roles).

    The tables are shared by every request, so nothing may change one (`ResultsTable.with_recipe` copies), and only the
    `CACHE_MAX_TABLES` most recently used (`CACHE_MAX_ROWS` rows in all) are kept."""
    run = get_run(run_id)
    st = store()
    version = st.results_version(run_id) + (run["status"], run.get("updated"), st.notices_version(run_id))
    with _CACHE_LOCK:
        hit = _CACHE.get(run_id)
        if hit and hit[0] == version:
            _CACHE.move_to_end(run_id)
            return hit[1]
    table = shaped.ResultsTable(run, st.results(run_id), st.notices(run_id), _ligand_info(run))
    with _CACHE_LOCK:
        _CACHE[run_id] = (version, table)
        _CACHE.move_to_end(run_id)
        while len(_CACHE) > CACHE_MAX_TABLES or (len(_CACHE) > 1 and sum(len(t.rows) for _, t in _CACHE.values()) > CACHE_MAX_ROWS):
            _CACHE.popitem(last=False)
    return table


def _preset_terms(preset: str) -> List[Term]:
    terms = consensus.recipe_terms(preset)
    if terms is None:
        raise _invalid("E_PRESET", f"Unknown preset '{preset}'. Available: {', '.join(consensus.PRESETS)}")
    return terms


def _check_method(method: str) -> None:
    if method not in METHODS:
        raise _invalid("E_METHOD", "method must be 'minmax', 'rank', or 'rrf'", cause=f"Got '{method}'.")


def _direction_of(source: str, table: shaped.ResultsTable) -> Optional[str]:
    """The direction the server itself knows for a source `<engine>.<field>`: what the engine's results of this screen say of its score
    (else its catalogue entry), the adapters' extras (`cnn_affinity` is higher-is-better, `ki_uM` lower), the efficiencies; None when
    nothing says (a count such as `n_poses` is neither)."""
    engine, _, field = source.partition(".")
    if field == "score":
        for row in table.rows:
            cell = row["engines"].get(engine)
            if cell and cell.get("direction"):
                return cell["direction"]
        return table.metrics.get(engine, {}).get("direction") or shaped.score_metadata(engine, table.run).get("direction")
    if field in ("ligand_efficiency", "lle"):
        return "higher_better"
    return (shaped.EXTRA_META.get(field) or {}).get("direction")


def _term(source: Any, weight: Any, direction: Any, table: shaped.ResultsTable) -> Term:
    """One term of a recipe. A direction that is not given is the server's own knowledge of the source: a term never silently
    reads lower-is-better, which would invert CNNaffinity, pKd and every probability. A source the server cannot place needs one."""
    if not isinstance(source, str) or not source:
        raise TypeError("source")
    if direction is None:
        direction = _direction_of(source, table)
        if direction is None:
            raise _invalid("E_WEIGHTS", f"The direction of '{source}' is not known.",
                           cause="Say whether lower or higher is better with direction: 'lower_better' or 'higher_better'.")
    if direction not in ("lower_better", "higher_better"):
        raise _invalid("E_WEIGHTS", f"'{direction}' is not a direction.", cause="direction is 'lower_better' or 'higher_better'.")
    return Term(source, float(weight), direction == "higher_better")


def _parse_weights(text: str, table: shaped.ResultsTable) -> List[Term]:
    try:
        doc = json.loads(text)
        terms = [_term(t["source"], t["weight"], t.get("direction"), table) for t in (doc["terms"] if isinstance(doc, dict) else doc)]
    except (ValueError, KeyError, TypeError):
        raise _invalid("E_WEIGHTS", "weights must be JSON: [{source, weight, direction}, ...]")
    _check_terms(terms)
    return terms


def _check_terms(terms: List[Term]) -> None:
    if not terms:
        raise _invalid("E_WEIGHTS", "A ranking needs at least one term.")
    if any(t.weight < 0 for t in terms):
        raise _invalid("E_WEIGHTS", "Weights cannot be negative.")
    if not any(t.weight > 0 for t in terms):
        raise _invalid("E_WEIGHTS", "At least one weight must be above zero.")


def _ranking_in_force(run: Dict[str, Any], table: shaped.ResultsTable, preset: Optional[str], method: Optional[str],
                      weights: Optional[str]) -> Optional[Tuple[List[Term], str, str]]:
    """(terms, method, source) of the ranking a request is made under, or None for the engines' own ranking.

    What the request names wins, `weights` before `preset`. The method is the one the request names; else, for a preset, the one its recipe
    declares (`GET /consensus/presets`: `rrf` for `cofold_induced_fit` and `tri_paradigm`); else `minmax`. A request that names neither is
    ranked by the recipe saved for the screen (`POST /ranking`, API_CONTRACT 8.13), with the method it was saved with: saving is what
    makes a recipe the ranking of its screen, so the table, the CSV, the export and the report all follow it (UX_SPEC 6.6: the server
    recomputes, so exports match exactly)."""
    if method is not None:
        _check_method(method)
    if weights:
        return _parse_weights(weights, table), method or "minmax", "weights"
    if preset:
        return _preset_terms(preset), method or consensus.recipe_method(preset), "preset"
    saved = store().get_ranking(run["id"])
    if saved and saved.get("terms"):
        return _terms_of(saved), method or saved.get("method") or "minmax", "saved"
    return None


def ranked_table_for(run_id: str, preset: Optional[str] = None, method: Optional[str] = None,
                     weights: Optional[str] = None) -> shaped.ResultsTable:
    """The shaped table under the ranking in force (`_ranking_in_force`): a copy whose ranks are the recipe's (`ResultsTable.with_recipe`),
    or the cached table itself when the screen is ranked by its engines alone."""
    table = table_for(run_id)
    rank = _ranking_in_force(get_run(run_id), table, preset, method, weights)
    return table.with_recipe(*rank) if rank else table


def _decorate(row: Dict[str, Any]) -> Dict[str, Any]:
    """A stored result row plus the figure-shaped fields of the contract (the originals stay as they were)."""
    meta = row.get("meta") or {}
    cell = shaped._cell(row, row["engine"], [])
    out = {k: v for k, v in row.items() if k not in ("meta", "key", "batch")}
    out["pose_path"] = redact(out.get("pose_path"))           # deprecated: a placeholder, never the server's folder (11.1 rule 3)
    run_id, ligand = row["run_id"], row["ligand"]
    best = cell["pose_id"]
    n_poses = (row.get("extras") or {}).get("n_poses")
    out.update({"updated_at": _iso(row.get("updated")), "score_figure": cell["score"],
                "extras_figures": cell["extras"], "code": row.get("code"), "raw": row.get("raw") or meta.get("raw"),
                "stop_reason": (meta.get("stop") or {}).get("text") if isinstance(meta.get("stop"), dict) else meta.get("stop"),
                "seeds": meta.get("seeds"), "flex": row.get("flex") or None, "notices": [],
                "invalid": "ENGINE_DISAGREES" if (row.get("flex") or {}).get("valid") is False else None,
                "pose": ({"best_pose_id": best, "n_poses": int(n_poses) if n_poses else None, "engine_top_pose_id": best, "in_box": None,
                          "format": {"autodock-gpu": "pdbqt", "gnina": "sdf", "vina-gpu": "pdbqt", "boltz2": "pdb", "dynamicbind": "sdf"}.get(row["engine"])}
                         if cell["has_pose"] else None),
                "poses_url": f"/api/runs/{run_id}/results/{ligand}/poses" if cell["has_pose"] else None,
                "replicate": None, "control": None,
                "receptor_mode": cell.get("receptor_mode"),
                "cofactors_excluded": cell.get("cofactors_excluded"),
                "excluded_cofactors": cell.get("excluded_cofactors"),
                "waters_excluded": cell.get("waters_excluded")})
    return out


def _page_row(row: Dict[str, Any], ranked: Dict[str, Dict[str, Any]], hits: frozenset = frozenset()) -> Dict[str, Any]:
    entry = ranked.get(row["ligand"])
    engines: Dict[str, Dict[str, Any]] = {}
    for e, c in row["engines"].items():
        cell_out: Dict[str, Any] = {
            "status": c["status"], "score": c["score"], "extras": c["extras"], "code": c["code"],
            "message": c["error"], "notices": c["notices"], "seeds": c["seeds"],
            "best_pose_id": c["pose_id"], "in_box": None, "spread": None, "invalid": None,
        }
        if c.get("receptor_mode") is not None:
            cell_out["receptor_mode"] = c["receptor_mode"]
        if c.get("cofactors_excluded") is not None:
            cell_out["cofactors_excluded"] = c["cofactors_excluded"]
        if c.get("excluded_cofactors") is not None:
            cell_out["excluded_cofactors"] = c["excluded_cofactors"]
        if c.get("waters_excluded") is not None:
            cell_out["waters_excluded"] = c["waters_excluded"]
        if c.get("ligand_efficiency") is not None:
            cell_out["ligand_efficiency"] = c["ligand_efficiency"]
        if c.get("lle") is not None:
            cell_out["lle"] = c["lle"]
        if c.get("na_tz") is not None:
            cell_out["na_tz"] = c["na_tz"]                        # why ADG-NA-TZ-CAPTURE is on the row, without a request per molecule
        engines[e] = cell_out
    out: Dict[str, Any] = {
        "ligand": row["ligand"], "rank": row["rank"],
        "combined": shaped.figure(entry["combined_score"], "consensus") if entry and entry["combined_score"] is not None
        else (None if not entry else shaped.missing("a term of this ranking is missing", basis="consensus")),
        "complete": entry["complete"] if entry else None, "control": row["control"],
        "is_hit": row["ligand"] in hits,
        "flags": row["flags"], "flex": row["flex"] or None, "smiles": row.get("smiles"), "status": row["status"],
        "problems": row["problems"], "thumbnail_url": None,
        "engines": engines,
    }
    for k in ("heavy_atoms", "formal_charge", "protonation", "ligand_efficiency", "lle", "chemotype"):
        if row.get(k) is not None:
            out[k] = row[k]
    return out


# ---- GET /runs/{id}/results --------------------------------------------------------------------
@router.get("/runs/{run_id}/results", response_model=Union[ResultsEnvelope, PageOfLigandResultRow],
            response_model_exclude_unset=True, responses=_errors(404, 422))
def results(run_id: str, preset: Optional[str] = None, method: Optional[str] = Query(None, description="`minmax`, `rank` or `rrf`: how a ranking normalises its terms (default `minmax`, or the method the screen's saved ranking was saved with)"),
            weights: Optional[str] = None, cursor: Optional[str] = None, limit: Optional[int] = Query(None, ge=1, le=MAX_LIMIT),
            sort: Optional[str] = None, filter: List[str] = Query(default_factory=list), q: Optional[str] = None,
            engine: Optional[str] = None, include_failed: int = 1) -> Dict[str, Any]:
    """Every result row (without `cursor` and `limit`) or a page of one row per molecule. A ranking applies to both: the one the request
    names (`weights`, `preset`), else the one saved for the screen (`POST /ranking`), else the engines' own order."""
    get_run(run_id)
    if method is not None:
        _check_method(method)
    st = store()
    if cursor is None and limit is None:
        rows = [_decorate(r) for r in st.results(run_id, engine=engine)
                if include_failed or r["status"] == "done"]
        out: Dict[str, Any] = {"results": rows}
        if weights or preset or st.get_ranking(run_id):                 # the shaped table is built only for a ranking to combine
            ranked = ranked_table_for(run_id, preset, method, weights)
            if ranked.recipe is not None:                               # the envelope's entries say which molecules are on the Pareto front
                out["ranking"] = consensus.combine(ranked.score_table(derived=True), ranked.recipe_terms(), ranked.recipe["method"])
        return out
    table = ranked_table_for(run_id, preset, method, weights)
    clauses = shaped.split_filters(filter)
    try:
        page = table.page(sort, clauses, q, cursor, limit or DEFAULT_LIMIT, include_failed=bool(include_failed))
    except ValueError as exc:
        code = "E_CURSOR" if "cursor" in str(exc) else "E_FILTER"
        raise _invalid(code, str(exc))
    hits = table.hit_set()
    rows = [_page_row(r, table.combined, hits) for r in page["rows"]]
    columns = [ResultScoreColumn(id=engine_id, engine=engine_id, label=metric.get("label", engine_id),
                                 unit=metric.get("unit"), direction=metric.get("direction"),
                                 description=metric.get("what"), primary=engine_id == table.main_engine)
               for engine_id, metric in table.metrics.items()]
    out = {"rows": rows, "columns": columns, "next_cursor": page["next_cursor"], "total": page["total"],
           "total_is_estimate": page["total_is_estimate"], "unfiltered": page["unfiltered"], "hidden": page["hidden"],
           "applied": {"sort": sort or "", "filter": ";".join(clauses), "q": q or ""}}
    if table.recipe is not None:
        out["ranking"] = {k: table.recipe[k] for k in ("source", "method", "terms")}
    return out


# ---- GET /runs/{id}/results.csv ----------------------------------------------------------------
def _export_view(run: Dict[str, Any], run_id: str, preset: Optional[str], method: Optional[str], weights: Optional[str],
                 filter: List[str], q: Optional[str], sort: Optional[str]) -> Tuple[shaped.ResultsTable, Optional[List[Term]], str, Optional[List[str]]]:
    """What the CSV and the workbook are made of: the table under the ranking in force, that ranking's terms and method (None and
    `minmax` when the engines rank alone), and the molecules of the filtered, sorted view (None for all of them)."""
    if method is not None:
        _check_method(method)
    table = table_for(run_id)
    rank = _ranking_in_force(run, table, preset, method, weights)
    terms, how = (rank[0], rank[1]) if rank else (None, "minmax")
    if rank:
        table = table.with_recipe(*rank)
    names = None
    clauses = shaped.split_filters(filter)
    if clauses or q or sort:
        try:
            rows = table.sort(table.filter(table.rows, clauses, q), sort)
        except ValueError as exc:
            raise _invalid("E_FILTER", str(exc))
        names = [r["ligand"] for r in rows]
    return table, terms, how, names


@router.get("/runs/{run_id}/results.csv", response_class=CsvResponse,
            responses={200: {"description": "The table as CSV, one row per molecule, with `Content-Disposition: attachment`.",
                             "content": {"text/csv": {"schema": {"type": "string"}}}}, **_json_errors(404, 422)})
def results_csv(run_id: str, preset: Optional[str] = None, method: Optional[str] = None, weights: Optional[str] = None,
                header: int = Query(0, ge=0, le=1, description="1: `#` comment lines with the Sentence and provenance first"),
                bom: bool = Query(False, description="Prepend UTF-8 BOM for Excel compatibility"),
                filter: List[str] = Query(default_factory=list), q: Optional[str] = None, sort: Optional[str] = None) -> Response:
    """The results as CSV (API_CONTRACT 8.10): the existing columns first, then `status`, `error`, `code`, `state`, the
    flexibility columns, `torsional_term_kcal`, `seed`, `stop_reason`, `control_role`, `formal_charge`, protonation,
    receptor/water/validity metadata and `record_hash`. The paging filters export exactly what is shown. Under a ranking
    (the request's `preset` or `weights`, else the one saved for the screen) the columns are `ligand,combined_score,complete,<terms>`."""
    run = get_run(run_id)
    table, terms, how, names = _export_view(run, run_id, preset, method, weights, filter, q, sort)
    text = shaped.csv_text(run, table, table.score_table(derived=bool(terms)), terms, how, names=names, header_comments=bool(header), bom=bool(bom))
    return Response(text, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="ligandry_{run_id}.csv"'})


@router.get("/runs/{run_id}/results.xlsx", response_class=XlsxResponse,
            responses={200: {"description": "Multi-sheet Excel workbook (`Results` and `Units & Metadata`).",
                             "content": {"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {"schema": {"type": "string", "format": "binary"}}}},
                       **_json_errors(404, 422)})
def results_xlsx(run_id: str, preset: Optional[str] = None, method: Optional[str] = None, weights: Optional[str] = None,
                 filter: List[str] = Query(default_factory=list), q: Optional[str] = None, sort: Optional[str] = None) -> Response:
    """Publication Excel workbook (`Results` with units in headers + `Units & Metadata` sheet), ranked like the CSV."""
    from ..xlsx import results_xlsx_bytes
    run = get_run(run_id)
    table, terms, how, names = _export_view(run, run_id, preset, method, weights, filter, q, sort)
    payload = results_xlsx_bytes(run, table, table.score_table(derived=bool(terms)), terms, how, names=names)
    return Response(payload,
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="ligandry_{run_id}.xlsx"'})


# ---- summary and charts ------------------------------------------------------------------------
@router.get("/runs/{run_id}/results/summary", response_model=ResultsSummary, response_model_exclude_unset=True,
            responses=_errors(404, 422))
def results_summary(run_id: str, hit_rule: Optional[str] = Query(None, description="kind[:arg], e.g. top_n:10"),
                    control: Optional[str] = None) -> Dict[str, Any]:
    table = table_for(run_id)
    try:
        out = shaped.summary(table, rule=hit_rule, control=control)
    except (ValueError, TypeError) as exc:
        raise _invalid("E_HIT_RULE", str(exc))
    rule = out.get("rule") or {}
    engine = out.get("engine")
    unit = table.metrics.get(engine or "", {}).get("unit")
    direction = out.get("direction")
    per_engine = {}
    cofactor_warnings: List[Dict[str, Any]] = []
    from ..poses import engine_receptor_provenance
    run_engines_meta = (table.run.get("meta") or {}).get("engines") or {}
    for e in table.engines:
        values = sorted(c["score_value"] for r in table.rows for eid, c in r["engines"].items()
                        if eid == e and c.get("score_value") is not None and (c.get("flex") or {}).get("valid", True))
        sample_cell = next((r["engines"].get(e) for r in table.rows if r["engines"].get(e)), None)
        if sample_cell and sample_cell.get("receptor_mode"):
            rec_prov = {
                "receptor_mode": sample_cell.get("receptor_mode"),
                "cofactors_excluded": bool(sample_cell.get("cofactors_excluded", False)),
                "excluded_cofactors": list(sample_cell.get("excluded_cofactors") or []),
                "waters_excluded": bool(sample_cell.get("waters_excluded", False)),
            }
        else:
            eng_meta = run_engines_meta.get(e) or {}
            rec_prov = engine_receptor_provenance(
                e,
                result={"meta": eng_meta} if isinstance(eng_meta.get("excluded_cofactors"), list) else None,
                receptor_text=table.receptor_text,
            )
        if values:
            best, worst = (values[0], values[-1]) if table.metrics.get(e, {}).get("direction", "lower_better") == "lower_better" else (values[-1], values[0])
            per_engine[e] = {"docked": len(values), "best": shaped.figure(best, "results", unit=table.metrics.get(e, {}).get("unit")),
                             "median": shaped.figure(statistics.median(values), "results", unit=table.metrics.get(e, {}).get("unit")),
                             "worst": shaped.figure(worst, "results", unit=table.metrics.get(e, {}).get("unit")),
                             **rec_prov}
        else:
            per_engine[e] = {"docked": 0, "best": shaped.missing("no score from this engine yet"), "median": shaped.missing("no score from this engine yet"),
                             "worst": shaped.missing("no score from this engine yet"),
                             **rec_prov}
        if rec_prov["cofactors_excluded"] or rec_prov["waters_excluded"] or rec_prov["receptor_mode"] not in ("holo", "not_used"):   # an engine that never reads the protein strips nothing from it
            cofactor_warnings.append({"engine": e, **rec_prov})
    n = out.get("hits", 0)
    hit_gated = bool(out.get("hit_gated", False))
    hit_gate = out.get("hit_gate")
    if hit_gated:
        raw_n = (hit_gate or {}).get("raw_hits", 0)
        reason = (hit_gate or {}).get("reason") or "Control validation failed."
        text = f"0 validated hits ({raw_n} candidate{'s' if raw_n != 1 else ''} withheld). {reason}"
    else:
        text = (f"{n} of {out['counts']['scored']} molecules {'is' if n == 1 else 'are'} {rule.get('text', 'hits')}."
                if rule.get("applicable", True) else rule.get("text", ""))
    out["found"] = {"text": text, "hits": n, "rule": rule, "hit_names": out.get("hit_names", []),
                    "hit_names_truncated": bool(out.get("hit_names_truncated", False)),
                    "hit_gated": hit_gated, "hit_gate": hit_gate,
                    "comparable": shaped.comparability(table)}        # read from the results, never asserted
    out["not_comparable"] = out["found"]["comparable"]["not_comparable"]
    out["per_engine"] = per_engine
    out["cofactor_warnings"] = cofactor_warnings
    out["unit"], out["direction"] = unit, direction
    return out


@router.get("/runs/{run_id}/results/aggregates", response_model=Aggregates, response_model_exclude_unset=True,
            responses=_errors(404, 422))
def results_aggregates(run_id: str, top_n: int = Query(20, ge=1, le=1000), bins: int = Query(30, ge=2, le=200),
                       charts: Optional[str] = Query(None, description="comma-separated sections: " + ", ".join(shaped.AGGREGATE_SECTIONS))) -> Dict[str, Any]:
    named = [c.strip() for c in charts.split(",") if c.strip()] if charts else []
    unknown = [c for c in named if c not in shaped.AGGREGATE_SECTIONS]
    if unknown:
        raise _invalid("E_CHARTS", "That chart is not one of the sections of the aggregates.",
                       cause="Unknown: " + ", ".join(unknown) + ". Known: " + ", ".join(shaped.AGGREGATE_SECTIONS) + ".")
    return shaped.aggregates(table_for(run_id), top_n=top_n, bins=bins, charts=named or None)


# ---- one molecule ------------------------------------------------------------------------------
def _row_or_404(run_id: str, ligand: str, ranked: bool = False) -> Tuple[shaped.ResultsTable, Dict[str, Any]]:
    """The table (under the screen's ranking when `ranked`) and the row of a molecule, or 404."""
    table = ranked_table_for(run_id) if ranked else table_for(run_id)
    row = next((r for r in table.rows if r["ligand"] == ligand), None)
    if row is None:                               # never answer with another molecule (HT22)
        raise LigandryError(404, "E_NOT_FOUND", "That molecule is not in this screen.",
                            cause=f"No molecule is named '{ligand}' in run {run_id}.", effect="Nothing was changed.",
                            subject=Subject(kind="ligand", id=ligand))
    return table, row


@router.get("/runs/{run_id}/results/{ligand}", response_model=LigandDetail, response_model_exclude_unset=True,
            responses=_errors(404))
def result_detail(run_id: str, ligand: str) -> Dict[str, Any]:
    table, row = _row_or_404(run_id, ligand, ranked=True)             # the rank here is the one the table shows
    run = table.run
    base = f"/api/runs/{run_id}/results/{ligand}"
    scored = len(table.ranked_names)
    rank = ({"position": row["rank"], "of": scored, "top_pct": round(100.0 * row["rank"] / scored, 2)}
            if row["rank"] else None)
    meta = run.get("meta") or {}
    sum_doc = shaped.summary(table.base or table)
    out: Dict[str, Any] = {
        "ligand": ligand, "smiles": row.get("smiles"), "rank": rank, "control": row["control"],
        "hit_gated": bool(sum_doc.get("hit_gated", False)),
        "hit_gate": sum_doc.get("hit_gate"),
        "is_hit": ligand in table.hit_set(),                         # the whole list: the summary's `hit_names` is only a preview
        "flags": row["flags"], "flex": row["flex"] or None, "status": row["status"], "problems": row["problems"],
        "engines": row["engines"],
        "provenance": {"versions": meta.get("versions", {}), "seeds": meta.get("seeds", {}), "box": meta.get("box"),
                       "plan_id": run.get("plan_id")},
        "urls": {"poses": f"{base}/poses", "flex": f"{base}/flex", "energy": f"{base}/energy",
                 "contacts": f"{base}/contacts", "log": f"/api/runs/{run_id}/log"},
    }
    for k in ("heavy_atoms", "formal_charge", "protonation", "ligand_efficiency", "lle", "chemotype"):
        if row.get(k) is not None:
            out[k] = row[k]
    mc = medchem_profile(row.get("smiles"))
    if mc is not None:
        out["medchem"] = {
            **mc,
            "qed_figure": shaped.figure(
                mc["qed_estimate"],
                "derived:smiles_qed",
                unit=None,
                direction="higher_better",
                evidence="estimate",
            ),
        }
        main_eng = table.main_engine
        main_meta = table.metrics.get(main_eng or "", {})
        unit = main_meta.get("unit")
        direction = main_meta.get("direction", "lower_better")
        target_cell = row["engines"].get(main_eng or "") if main_eng else None
        target_valid = (target_cell.get("flex") or {}).get("valid", True) if target_cell else False
        target_score = target_cell.get("score_value") if (target_cell and target_valid) else None
        candidates = []
        for cand_row in table.rows:
            c_cell = cand_row["engines"].get(main_eng or "") if main_eng else None
            c_valid = (c_cell.get("flex") or {}).get("valid", True) if c_cell else False
            c_score = c_cell.get("score_value") if (c_cell and c_valid) else None
            candidates.append({
                "ligand": cand_row["ligand"],
                "smiles": cand_row.get("smiles"),
                "rank": cand_row.get("rank"),
                "score": c_score,
            })
        raw_neighbors = sar_neighbors(
            ligand,
            row.get("smiles"),
            target_score,
            candidates,
            unit=unit,
            direction=direction,
        )
        shaped_neighbors = []
        for nb in raw_neighbors:
            nb_out = dict(nb)
            nb_out["engine"] = main_eng
            nb_out["score_figure"] = (
                shaped.figure(nb["score"], f"results:{main_eng}", unit=unit, direction=direction)
                if nb.get("score") is not None
                else shaped.missing("not scored yet", basis="results")
            )
            nb_out["delta_figure"] = (
                shaped.figure(nb["delta_score"], f"derived:sar_delta:{main_eng}", unit=unit, direction=direction)
                if nb.get("delta_score") is not None
                else None
            )
            shaped_neighbors.append(nb_out)
        out["sar_neighbors"] = shaped_neighbors
    return out


@router.get("/runs/{run_id}/results/{ligand}/explain", response_model=ExplainDoc, response_model_exclude_unset=True,
            responses=_errors(404, 422))
def result_explain(run_id: str, ligand: str, field: str = Query(..., description="<engine>.<key>, e.g. autodock-gpu.score")
                   ) -> Dict[str, Any]:
    table, row = _row_or_404(run_id, ligand)
    engine, _, key = field.partition(".")
    cell = row["engines"].get(engine)
    if cell is None or not key:
        raise _invalid("E_FIELD", f"Unknown field '{field}'.",
                       cause=f"Use <engine>.<key> with one of: {', '.join(table.engines)}.")
    out = shaped.explain(key, cell, engine, row, table.run)
    out["field"] = field
    if key == "score":
        fig = cell["score"]
    elif key in ("ligand_efficiency", "lle"):
        fig = cell.get(key)
    else:
        fig = cell["extras"].get(key)
    out["figure"] = fig if fig is not None else shaped.missing(f"{engine} did not report {key}")
    return out


# ---- ranking -----------------------------------------------------------------------------------
class TermIn(BaseModel):
    source: str
    weight: float
    direction: Optional[str] = Field(None, pattern="^(lower_better|higher_better)$",
                                     description="omitted: the direction the server knows for the source (422 `E_WEIGHTS` when it knows none)")


class RankingIn(BaseModel):
    terms: List[TermIn] = Field(min_length=1)
    method: str = "minmax"


def _terms_of(spec: Dict[str, Any]) -> List[Term]:
    return [Term(t["source"], float(t["weight"]), t.get("direction") == "higher_better") for t in spec.get("terms", [])]


EFFICIENCY_UNITS = {"ligand_efficiency": "kcal/(mol·atom)", "lle": "pKd − logP"}      # the derived columns a recipe may name (LE and LLE)


def _ranking_doc(run_id: str) -> Dict[str, Any]:
    st = store()
    run = st.get_run(run_id)
    saved = st.get_ranking(run_id)
    shaped_table = table_for(run_id)
    table = shaped_table.score_table(derived=True)
    available: Dict[str, Dict[str, Any]] = {}
    for r in st.results(run_id):
        if r["status"] != "done":
            continue
        for key in ["score"] + sorted(r["extras"]):
            source = f"{r['engine']}.{key}"
            meta = (shaped.score_metadata(r["engine"], run, r) if key == "score" else shaped.EXTRA_META.get(key, {}))
            available.setdefault(source, {"source": source, "label": source, "engine": r["engine"],
                                          "unit": meta.get("unit"),
                                          "direction": r.get("direction") if key == "score" and r.get("direction")
                                          else meta.get("direction")})
    for row in shaped_table.rows:                          # the efficiencies are derived by the table, not stored: a recipe can still rank on them
        for engine, cell in row["engines"].items():
            for key, unit in EFFICIENCY_UNITS.items():
                if isinstance(cell.get(key), dict) and cell[key].get("value") is not None:
                    available.setdefault(f"{engine}.{key}", {"source": f"{engine}.{key}", "label": f"{engine}.{key}", "engine": engine,
                                                             "unit": unit, "direction": "higher_better"})
    terms = _terms_of(saved) if saved else []
    method = (saved or {}).get("method", "minmax")
    normalised = consensus.normalised_columns(table, terms, method) if terms else {"ligands": [], "columns": {}, "pareto": []}
    ranked = consensus.combine(table, terms, method) if terms else []
    rank_of = {r["ligand"]: i for i, r in enumerate((r for r in ranked if r["complete"]), 1)}
    return {"saved": ({"terms": saved["terms"], "method": method, "saved_at": _iso(saved.get("updated"))} if saved else None),
            "terms_available": sorted(available.values(), key=lambda t: t["source"]),
            "normalised": {"ligands": normalised["ligands"], "columns": normalised["columns"], "pareto": normalised.get("pareto", [])},
            "ranking": [{"ligand": r["ligand"], "combined": r["combined_score"], "complete": r["complete"],
                         "rank": rank_of.get(r["ligand"]), "pareto": bool(r.get("pareto", False))} for r in ranked],
            "fingerprints": _fingerprints(run_id)}


def _fingerprints(run_id: str) -> Dict[str, Any]:
    """Molecules whose flexibility fingerprint differs (options hash, or rigid against flexible) are grouped: their
    scores answer different questions (UX_SPEC 5.10, 6.6)."""
    groups: Dict[str, int] = {}
    for r in store().results(run_id):
        flex = r.get("flex") or {}
        key = f"{flex.get('mode', 'flexible')}:{(flex.get('options_hash') or '')[:8]}:{'rigid' if flex.get('free_bonds') == 0 else 'moving'}"
        groups[key] = groups.get(key, 0) + 1
    n = len(groups)
    return {"groups": n, "text": None if n <= 1 else f"{n} flexibility fingerprints in this screen: ranks are grouped by them, never mixed."}


@router.get("/runs/{run_id}/ranking", response_model=RankingDoc, response_model_exclude_unset=True, responses=_errors(404))
def get_ranking(run_id: str) -> Dict[str, Any]:
    get_run(run_id)
    return _ranking_doc(run_id)


@router.post("/runs/{run_id}/ranking", response_model=RankingDoc, response_model_exclude_unset=True,
             responses=_errors(404, 422))
def save_ranking(run_id: str, body: RankingIn) -> Dict[str, Any]:
    """Save a recipe as the ranking of the screen: from now on the table, the CSV and workbook, the export and the report are ranked by it
    (a request that names its own `preset` or `weights` still gets that one). A term without a `direction` takes the server's own
    knowledge of its source and is stored with it (422 `E_WEIGHTS` when the server cannot place the source)."""
    get_run(run_id)
    _check_method(body.method)
    table = table_for(run_id)
    terms = [_term(t.source, t.weight, t.direction, table) for t in body.terms]
    _check_terms(terms)
    store().set_ranking(run_id, {"terms": [{"source": t.source, "weight": t.weight,
                                            "direction": "higher_better" if t.higher_better else "lower_better"} for t in terms],
                                 "method": body.method})
    return _ranking_doc(run_id)


@router.get("/consensus/presets", response_model=ConsensusPresetsDoc, response_model_exclude_unset=True)
def presets() -> Dict[str, Any]:
    """Named recipes with URL-safe ids and visible formulas (API_CONTRACT 8.13); `dbsa_legacy` is `compatibility` with
    its warning (`DB-SCORE-DIR`)."""
    out = []
    for item in consensus.describe_presets():
        item.setdefault("title", item.get("name") or item["id"])
        item.setdefault("warning", item.get("compatibility_notice"))
        out.append(item)
    return {"presets": out}
