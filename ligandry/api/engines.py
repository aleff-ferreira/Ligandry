"""Engines (UX_SPEC 11.2): the cards of `describe()`, the annotated schemas, decoded health, real self-tests, the
limits probe, and the consensus recipes. Every response has a model; every failure is the one error object.

Routes:
    GET  /api/engines                      every engine's card, in the card order of 4.4
    GET  /api/engines/{id}                 one card
    GET  /api/engines/{id}/schema          JSON schema with `x-ligandry` annotations (10.7)
    GET  /api/engines/{id}/health          start-up probe with the decoded cause and the cudart probe
    POST /api/engines/{id}/selftest        a real docking (a few seconds), recorded; AutoDock-GPU also probes limits
    POST /api/engines/{id}/probe-limits    N and N+1 torsions and atoms against the installed build
    GET  /api/consensus/presets            recipes with their formula, direction per term and URL-safe ids

No server path leaves this module: the engine's log lines and the limits notes have the home, prefix and data
folders replaced before they are returned (11.1 rule 3).
"""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from ..engines import REGISTRY
from ..engines import presets as _presets
from ..engines.describe import ORDER, STATES
from ..engines.health import diagnose
from ..engines.selftest import run_selftest
from ..messages import load as _catalogue
from ..paths import get_data, get_home
from ..system import detect
from . import capabilities
from .errors import LigandryError, Subject

router = APIRouter(prefix="/api", tags=["engines"])
capabilities.enable("limits_probe")

Evidence = Literal["measured_here", "your_history", "engine_docs", "estimate", "unverified"]
Severity = Literal["info", "heads_up", "decision", "blocker", "failure", "invalid"]


# ---- models -------------------------------------------------------------------------------------------------------
class FixOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    label: str
    kind: Literal["apply", "navigate", "command", "link", "recheck"]


class NoticeOut(BaseModel):
    """The one error / notice object (11.1 rule 2): `code` and `id` are the same stable id."""
    model_config = ConfigDict(extra="allow")
    id: str
    code: str
    severity: Severity
    title: str
    cause: Optional[str] = None
    effect: Optional[str] = None
    fixes: List[FixOut] = Field(default_factory=list)
    raw: Optional[str] = None
    subject: Optional[Dict[str, str]] = None
    evidence: Optional[Evidence] = None
    persistent: bool = False


class CardCopy(BaseModel):
    what: str
    protein: str
    molecule: str
    ids: Dict[str, str]
    reads_file_note: Optional[str] = None


class ReadsFile(BaseModel):
    default: str
    basis: Literal["engine", "estimated"]
    reason: str
    options: List[str]


class Needs(BaseModel):
    box: bool
    box_or_reference: bool
    smiles: bool
    pdbqt: bool


class ScoreOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    label: str
    unit: str
    direction: Literal["lower_better", "higher_better"]
    definition: str
    primary: bool


class LimitsOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    max_torsions: int
    max_atoms: int
    max_atom_types: int
    source: Literal["probe", "headers", "table"]
    engine_version: str
    checked_at: str
    verified: bool
    evidence: Evidence
    max_grid_points: Optional[int] = None
    atom_types_source: Optional[str] = None
    notes: List[str] = Field(default_factory=list)


class ConstraintOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    source: str
    evidence: Evidence
    basis: str


class QualityBand(BaseModel):
    id: str
    min_free_bonds: int
    max_free_bonds: Optional[int] = None
    warning: Optional[str] = None


class QualityBands(BaseModel):
    caution_above: int
    unreliable_from: int
    bands: List[QualityBand]
    evidence: Evidence
    basis: str


class Seconds(BaseModel):
    value: Optional[float] = None
    evidence: Evidence
    basis: str


class BucketOut(BaseModel):
    min_free_bonds: int
    max_free_bonds: Optional[int] = None
    label: str
    values: Dict[str, Any]
    warnings: List[str]
    evidence: Evidence


class PresetOut(BaseModel):
    id: str
    name: str
    values: Dict[str, Any]
    seconds_per_molecule: Seconds
    buckets: List[BucketOut]
    notes: List[str]
    recommended: bool


class SpeedRange(BaseModel):
    low: float
    high: float


class MeasuredHere(BaseModel):
    seconds: float
    at: Optional[str] = None
    basis: str


class SpeedOut(BaseModel):
    seconds_per_molecule: Optional[SpeedRange] = None
    evidence: Evidence
    basis: str
    measured_here: Optional[MeasuredHere] = None


class DevicesOut(BaseModel):
    param: Optional[str] = None
    index_base: Optional[int] = None
    note: str


class HonourOut(BaseModel):
    status: Literal["honoured", "changed", "not_applicable"]
    text: str
    evidence: Evidence
    basis: str


class Availability(BaseModel):
    status: Literal["available", "blocked"]
    notice: Optional[NoticeOut] = None


class SelfTestSummary(BaseModel):
    ok: bool
    at: Optional[str] = None
    seconds: Optional[float] = None
    sentence: Optional[str] = None
    age_days: Optional[float] = None
    stale: bool
    error: Optional[NoticeOut] = None


class HealthSummary(BaseModel):
    ok: bool
    at: Optional[str] = None
    message: Optional[str] = None
    error: Optional[NoticeOut] = None
    cuda: Optional[Dict[str, Any]] = None


class VersionOut(BaseModel):
    value: Optional[str] = None
    source: Optional[str] = None


class EngineCard(BaseModel):
    """What the Engines step and the Engines page render about one engine (4.4, 7.1)."""
    id: str
    name: str
    short: str
    monogram: str
    component: str
    capabilities: List[str]
    installed: bool
    message: Optional[str] = None
    state: Literal["ready", "check_stale", "needs_repair", "not_installed", "not_available", "unknown"]
    state_reason: Optional[str] = None
    verified: bool = Field(description="false for engines never run on a Ligandry host: the card shows `Not verified`")
    chip: Optional[str] = None
    version: VersionOut
    card: CardCopy
    reads_file: ReadsFile
    needs: Needs
    scores: List[ScoreOut]
    limits: Optional[LimitsOut] = None
    constraints: List[ConstraintOut]
    quality_bands: Optional[QualityBands] = None
    speed: SpeedOut
    presets: List[PresetOut]
    devices: DevicesOut
    honours: Dict[str, HonourOut]
    notices: List[NoticeOut]
    availability: Availability
    selftest: Optional[SelfTestSummary] = None
    health: Optional[HealthSummary] = None


class XLigandry(BaseModel):
    model_config = ConfigDict(extra="allow")
    label: str
    help: str
    unit: Optional[str] = None
    level: Literal["basic", "advanced", "managed"]
    group: str
    recommended: Optional[Dict[str, float]] = None
    engine_default: Any = None
    requires: List[Dict[str, Any]] = Field(default_factory=list)
    visible_if: Optional[Dict[str, Any]] = None
    presets: Dict[str, Any] = Field(default_factory=dict)
    warnings: List[str] = Field(default_factory=list)
    cost_hint: Optional[str] = None
    ignored: bool = False
    option_labels: Optional[Dict[str, str]] = None


class PropertyOut(BaseModel):
    model_config = ConfigDict(extra="allow", populate_by_name=True)
    type: str
    x_ligandry: XLigandry = Field(alias="x-ligandry")


class SchemaOut(BaseModel):
    type: str
    properties: Dict[str, PropertyOut]
    required: List[str] = Field(default_factory=list)


class EngineHealthOut(BaseModel):
    """The legacy four fields, plus the decoded error and the CUDA probe when they exist."""
    ok: bool
    message: str
    missing_libs: List[str]
    version: Optional[str] = None
    error: Optional[NoticeOut] = None
    cuda: Optional[Dict[str, Any]] = None


class SelfTestOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    engine: str
    ok: bool
    started_at: str
    finished_at: str
    seconds: float
    engine_version: Optional[str] = None
    device: Optional[Dict[str, Any]] = None
    sentence: Optional[str] = None
    scope: Optional[Literal["docking", "kernels"]] = None
    error: Optional[NoticeOut] = None
    log_tail: List[str] = Field(default_factory=list)
    docking: Optional[Dict[str, Any]] = None
    gpu_use: Optional[Dict[str, Any]] = None
    limits: Optional[LimitsOut] = None
    limits_error: Optional[NoticeOut] = None


class ProbeLimitsOut(BaseModel):
    ok: bool
    limits: Optional[LimitsOut] = None
    error: Optional[NoticeOut] = None


class TermOut(BaseModel):
    source: str
    label: str
    unit: Optional[str] = None
    weight: float
    direction: Literal["lower_better", "higher_better"]


class ConsensusPresetOut(BaseModel):
    id: str
    name: str
    formula: str
    method: str
    terms: List[TermOut]
    engines: List[str]
    legacy: bool
    legacy_id: Optional[str] = None
    note: Optional[str] = None


# ---- helpers ------------------------------------------------------------------------------------------------------
def _engine(engine_id: str):
    engine = REGISTRY.get(engine_id)
    if engine is None:
        cat = _catalogue()
        raise LigandryError(404, "E_UNKNOWN_ENGINE", cat.text("errors.E_UNKNOWN_ENGINE.title", engine=engine_id),
                            cause=cat.text("errors.E_UNKNOWN_ENGINE.cause", engines=", ".join(REGISTRY)),
                            effect=cat.text("errors.E_UNKNOWN_ENGINE.effect"), subject=Subject(kind="engine", id=engine_id))
    return engine


def redact(value: Any, folders: Optional[List[Path]] = None) -> Any:
    """Replace the server's folders in every string of a document (log tails, notes) so no path is published."""
    folders = folders if folders is not None else [get_data(), get_home(), Path.home()]
    names = ["<data>", "<prefix>", "~"]
    if isinstance(value, str):
        for folder, name in zip(folders, names):
            value = value.replace(str(folder), name)
        return value
    if isinstance(value, list):
        return [redact(v, folders) for v in value]
    if isinstance(value, dict):
        return {k: redact(v, folders) for k, v in value.items()}
    return value


# ---- routes -------------------------------------------------------------------------------------------------------
@router.get("/engines", response_model=List[EngineCard])
def engines() -> List[Dict[str, Any]]:
    """Every engine's card, AutoDock-GPU first (the fixed card order of 4.4)."""
    prefix, data, system = get_home(), get_data(), detect()
    order = [e for e in ORDER if e in REGISTRY] + [e for e in REGISTRY if e not in ORDER]
    return [redact(REGISTRY[e].describe(prefix, system, data)) for e in order]


@router.get("/engines/{engine_id}", response_model=EngineCard)
def engine_card(engine_id: str) -> Dict[str, Any]:
    return redact(_engine(engine_id).describe(get_home(), detect(), get_data()))


@router.get("/engines/{engine_id}/schema", response_model=SchemaOut)
def engine_schema(engine_id: str) -> Dict[str, Any]:
    """The parameter schema with a complete `x-ligandry` block per property; the form is generated from it."""
    return _engine(engine_id).schema()


@router.get("/engines/{engine_id}/health", response_model=EngineHealthOut, response_model_exclude_unset=True)
def engine_health(engine_id: str) -> EngineHealthOut:
    """Starts the installed binary and decodes what it printed; CUDA engines also get the driver asked (a few seconds)."""
    health = diagnose(_engine(engine_id), get_home(), record=True, data_dir=get_data())
    fields: Dict[str, Any] = {"ok": health.ok, "message": health.message, "missing_libs": health.missing_libs,
                              "version": health.version}
    if health.error is not None:
        fields["error"] = redact(health.error)
    if health.cuda is not None:
        fields["cuda"] = redact(health.cuda)
    return EngineHealthOut(**fields)


@router.post("/engines/{engine_id}/selftest", response_model=SelfTestOut)
def engine_selftest(engine_id: str, probe_limits: bool = True) -> Dict[str, Any]:
    """A real docking of a test molecule on this computer, recorded with the engine (a few seconds; 200 even when it
    fails: the document carries the error object and the engine's last lines)."""
    _engine(engine_id)
    return redact(run_selftest(engine_id, get_home(), probe_limits=probe_limits, data_dir=get_data()))


@router.post("/engines/{engine_id}/probe-limits", response_model=ProbeLimitsOut)
def engine_probe_limits(engine_id: str) -> Dict[str, Any]:
    """Probe the installed build's torsion and atom ceilings (N and N+1) and store them with the engine."""
    from ..plan import limits as plan_limits
    from ..messages import notice

    engine = _engine(engine_id)
    cat = _catalogue()
    if engine_id != "autodock-gpu":
        err = notice("E_LIMITS_PROBE_FAILED", "failure", subject={"kind": "engine", "id": engine_id}, engine=engine.name,
                     reason=cat.text("engines.limits.no_probe", engine=engine.name))
        return {"ok": False, "limits": None, "error": err}
    data = get_data()
    (data / "tmp").mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="probe-limits-", dir=str(data / "tmp")) as tmp:
        found = plan_limits.engine_limits(get_home(), data, engine_id, probe=True, workdir=Path(tmp))
    if found is None or found.source != "probe":
        reason = cat.text("engines.limits.not_installed", engine=engine.name) if found is None else "; ".join(
            n for n in found.notes if n.startswith("probe failed")) or cat.text("engines.limits.probe_no_verdict")
        err = notice("E_LIMITS_PROBE_FAILED", "failure", subject={"kind": "engine", "id": engine_id}, engine=engine.name,
                     reason=reason)
        doc = None if found is None else {**found.to_dict(), "evidence": "engine_docs" if found.source == "headers" else "unverified"}
        return {"ok": False, "limits": redact(doc), "error": err}
    return {"ok": True, "limits": redact({**found.to_dict(), "evidence": "measured_here"}), "error": None}


@router.get("/consensus/presets", response_model=List[ConsensusPresetOut])
def consensus_presets() -> List[Dict[str, Any]]:
    """Named recipes with their formula and the direction of every term; the legacy DBSA recipe is marked `legacy`."""
    cat = _catalogue()
    out = []
    for recipe in _presets.describe_recipes():
        note = recipe.pop("note")
        out.append({**recipe, "note": cat.text(note) if note else None})
    return out
