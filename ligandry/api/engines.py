"""Engines (UX_SPEC 4.4, 7.1, 11.2; API_CONTRACT 4.16 to 4.20): the `EngineDoc` of `describe()`, the annotated schemas,
decoded health, real self-tests and the limits probe as jobs. Every response has a model; every failure is the one error
object. The consensus recipes (`GET /api/consensus/presets`) are served by `ligandry/api/results.py`, which the contract
names as their owner (8.13); they used to be served here too, and the first router included won.

Routes:
    GET  /api/engines                      every engine's document, in the card order of 4.4 (`?refresh=1` re-probes health)
    GET  /api/engines/{id}                 one document
    GET  /api/engines/{id}/schema          JSON schema with `x-ligandry` on every property and on the root (10.7)
    GET  /api/engines/{id}/health          start-up probe with the decoded cause and the cudart probe; recorded
    POST /api/engines/{id}/selftest        202 JobRef: a real docking of the test molecule (about a second), recorded
    POST /api/engines/{id}/probe-limits    202 JobRef: N and N+1 torsions and atoms against the installed build

No server path leaves this module: the engine's log lines and the limits notes have the home, prefix and data
folders replaced before they are returned (11.1 rule 3).
"""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field

from ..engines import REGISTRY
from ..engines import describe as _describe
from ..engines.base import limits_from_plan, unknown_limits
from ..engines.describe import ORDER, STATES
from ..engines.health import diagnose
from ..engines.selftest import run_selftest
from ..installer import Prefix
from ..messages import load as _catalogue
from ..messages import notice as _notice
from ..paths import get_data, get_home
from ..system import detect
from . import answers, capabilities, jobs
from .errors import Fix, LigandryError, Subject
from .jobs import JobRef

router = APIRouter(prefix="/api", tags=["engines"])
capabilities.enable("limits_probe")

Evidence = Literal["measured_here", "your_history", "engine_docs", "estimate", "unverified"]
Severity = Literal["info", "heads_up", "decision", "blocker", "failure", "invalid"]
Direction = Literal["lower_better", "higher_better"]
LimitSource = Literal["probe", "headers", "table", "engine_docs", "unknown"]
HealthCode = Literal["E_LIB_MISSING", "E_GLIBC_TOO_OLD", "E_WRONG_ARCH", "E_DRIVER_TOO_OLD", "E_EXEC_FORMAT", "E_NOT_INSTALLED",
                     "E_PROBE_TIMEOUT"]


# ---- shared models (API_CONTRACT 2) ------------------------------------------------------------------------------------
class Range(BaseModel):
    low: float
    high: float


class FixOut(BaseModel):
    """`Fix` (API_CONTRACT 1.2); the catalogue's entries may carry the runtime details of their kind."""
    model_config = ConfigDict(extra="allow")
    id: str
    label: str
    kind: Literal["apply", "navigate", "command", "link", "recheck", "install", "retry"]


class NoticeOut(BaseModel):
    """The one notice object (API_CONTRACT 2.3): `code` is the stable id, `id` the instance id (`code` alone, or
    `code:subject` when the notice names its subject)."""
    id: str
    code: str
    severity: Severity
    title: str
    cause: Optional[str] = None
    effect: Optional[str] = None
    raw: Optional[str] = None
    subject: Optional[Subject] = None
    fixes: List[FixOut] = Field(default_factory=list)
    evidence: Optional[Evidence] = None
    persistent: bool = False
    group: Optional[str] = None


class LimitsOut(BaseModel):
    """`Limits` (API_CONTRACT 2.5): read from the installed engine, never typed into the interface."""
    max_torsions: Optional[int] = None
    max_atoms: Optional[int] = None
    max_atom_types: Optional[int] = None
    max_grid_points: Optional[int] = None
    max_edge_A: Optional[Dict[str, float]] = None
    source: LimitSource
    engine_version: Optional[str] = None
    checked_at: Optional[str] = None
    evidence: Evidence


class QualityBandsOut(BaseModel):
    caution_torsions: int
    unreliable_torsions: int
    source: str
    evidence: Evidence


# ---- the engine document (API_CONTRACT 4.16) ----------------------------------------------------------------------------
class EngineHealthOut(BaseModel):
    """`EngineHealth` (API_CONTRACT 4.18): the legacy four fields plus the decoded cause and the CUDA probe."""
    ok: bool
    message: str
    missing_libs: List[str]
    version: Optional[str] = None
    code: Optional[HealthCode] = None
    decoded: Optional[Dict[str, Optional[str]]] = None
    cuda: Optional[Dict[str, Any]] = None
    fixes: List[FixOut] = Field(default_factory=list)
    raw: Optional[str] = None
    checked_at: str
    seconds: float


class Decoded(BaseModel):
    code: str
    library: Optional[str] = None
    need: Optional[str] = None
    have: Optional[str] = None


class SmokeTestOut(BaseModel):
    """`SmokeTest` (API_CONTRACT 4.7): the last real self-test of this engine on this computer."""
    id: str
    title: str
    status: Literal["ok", "failed", "not_run"]
    seconds: Optional[float] = None
    detail: str
    limits: Optional[LimitsOut] = None
    decoded: Optional[Decoded] = None
    log_tail: List[str] = Field(default_factory=list)
    at: Optional[str] = None
    gpu: Optional[str] = None


class Blocked(BaseModel):
    code: str
    reason: str


class Treatment(BaseModel):
    treatment: str
    sentence: str


class ProteinTreatment(Treatment):
    treatment: Literal["rigid", "rigid_unless_flexres", "predicted", "moves", "not_used"]


class MoleculeTreatment(Treatment):
    treatment: Literal["free_bonds_from_file", "own_perception_or_file", "generated", "smiles_text"]


class CardCopy(BaseModel):
    """The final copy of the engine card (UX_SPEC 4.4)."""
    what: str
    protein: str
    molecule: str
    score: str
    reads: str


class ScoreDef(BaseModel):
    key: str
    label: str
    unit: str
    direction: Direction
    description: str
    typical: Optional[Range] = None
    uncertainty_note: Optional[str] = None


class ScoreBlock(BaseModel):
    primary: ScoreDef
    extras: List[ScoreDef]


class DeviceRef(BaseModel):
    id: str
    index_for_engine: Optional[int] = None


class Timing(BaseModel):
    per_ligand_s: Optional[Range] = None
    evidence: Evidence
    basis: Optional[str] = None
    measured_at: Optional[str] = None


class BucketOut(BaseModel):
    max_free_bonds: Optional[int] = None
    values: Dict[str, Any]
    warn: Optional[str] = None
    evidence: Evidence


class PresetOut(BaseModel):
    """`PresetDoc` (API_CONTRACT 4.16): a named list of values the person can read and change."""
    id: Literal["fast_triage", "balanced", "max_accuracy"]
    title: str
    values: Dict[str, Any]
    by_free_bonds: Optional[List[BucketOut]] = None
    per_ligand_s: Optional[Range] = None
    evidence: Evidence
    basis: Optional[str] = None
    accuracy_note: Optional[str] = None


class PoseOut(BaseModel):
    format: Literal["pdbqt", "sdf", "pdb", "none"]
    collected: bool
    frame: Literal["receptor", "prediction"]
    note: Optional[str] = None


class Citation(BaseModel):
    text: str
    bibtex: str
    url: str


class EngineDoc(BaseModel):
    """`EngineDoc` (API_CONTRACT 4.16): what the Engines step and the Engines page render about one engine."""
    id: str
    name: str
    component: str
    capabilities: List[str]
    installed: bool
    message: str
    version: Optional[str] = None
    state: Literal["ready", "check_again", "needs_repair", "needs_rebuild", "not_installed", "not_available",
                   "update_available", "installing"]
    health: EngineHealthOut
    selftest: Optional[SmokeTestOut] = None
    selftest_stale: bool
    usable: bool = Field(description="The engine can be selected for a screen. Input and plan checks still apply.")
    has_selftest: bool = Field(description="A diagnostic self-test exists for this engine.")
    verified: bool = Field(description="Whether the catalogue has a reference benchmark. Independent of installation health, self-tests and run history.")
    blocked: Optional[Blocked] = None
    runtime_model: Literal["per_ligand", "batch"]
    ligand_formats: List[str]
    receptor_format: Optional[str] = None
    reads_file: Literal["pdbqt", "sdf", "smiles", "pdb"]
    reads_file_rule: str
    needs_box: Literal["required", "box_or_reference", "optional_hint", "none"]
    protein: ProteinTreatment
    molecule: MoleculeTreatment
    card: CardCopy
    score: ScoreBlock
    limits: LimitsOut
    quality_bands: Optional[QualityBandsOut] = None
    torsional_term_kcal_per_bond: Optional[float] = None
    device_index_base: Optional[Literal[0, 1]] = None
    device_kind: Literal["index", "count", "none"]
    devices: List[DeviceRef]
    timing: Timing
    presets: List[PresetOut]
    pose: PoseOut
    notices: List[NoticeOut]
    citation: Citation
    licence: str
    schema_url: str


# ---- the schema (API_CONTRACT 4.17) ------------------------------------------------------------------------------------
class CostHint(BaseModel):
    kind: Literal["time", "disk", "vram", "accuracy"]
    text: str
    evidence: Evidence


class XLigandryProperty(BaseModel):
    """`XLigandryProperty` (4.17) plus `presets` (UX_SPEC 10.7) and the option labels of a choice control."""
    label: str
    help: str
    unit: Optional[str] = None
    level: Literal["basic", "advanced", "managed", "expert"]
    group: str
    recommended: Optional[Range] = None
    engine_default: Any = None
    requires: List[str] = Field(default_factory=list)
    visible_if: Optional[str] = None
    warnings: List[str] = Field(default_factory=list)
    cost_hint: Optional[CostHint] = None
    honoured: bool
    index_base: Optional[Literal[0, 1]] = None
    kind: Literal["file", "device", "seed", "number", "choice", "switch", "text", "residues"]
    presets: Dict[str, Any] = Field(default_factory=dict)
    option_labels: Optional[Dict[str, str]] = None
    decision: Optional[str] = None


class PropertyOut(BaseModel):
    model_config = ConfigDict(extra="allow", populate_by_name=True)
    type: str
    x_ligandry: XLigandryProperty = Field(alias="x-ligandry")


class GroupOut(BaseModel):
    id: str
    title: str
    order: int


class RuleOut(BaseModel):
    id: str
    severity: Severity
    fields: List[str]
    text: str
    fix: Optional[FixOut] = None


class XLigandryRoot(BaseModel):
    presets: List[PresetOut]
    groups: List[GroupOut]
    rules: List[RuleOut]
    managed: List[str]


class SchemaOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    type: str
    properties: Dict[str, PropertyOut]
    required: List[str] = Field(default_factory=list)
    x_ligandry: XLigandryRoot = Field(alias="x-ligandry")


# ---- self-test and probe (API_CONTRACT 4.19, 4.20) ----------------------------------------------------------------------
class SelfTestIn(BaseModel):
    probe_limits: Optional[bool] = Field(None, description="also probe the N and N+1 ceilings (AutoDock-GPU); default yes")
    device: Optional[str] = Field(None, description="a device id from the host facts (`gpu-0`); the engine's own index base is applied")


class ProbeLimitsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---- helpers ------------------------------------------------------------------------------------------------------
def _engine(engine_id: str):
    engine = REGISTRY.get(engine_id)
    if engine is None:
        raise LigandryError(404, "E_NOT_FOUND", "That engine does not exist.",            # the API's own 404 code (1.2)
                            cause=f"No engine has the id '{engine_id}'. The engines are {', '.join(REGISTRY)}.",
                            effect="Nothing was changed.", subject=Subject(kind="engine", id=engine_id))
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


def _fixes(items: List[Dict[str, Any]]) -> List[Fix]:
    return [Fix(**{k: v for k, v in f.items() if k in Fix.model_fields}) for f in items]


def _require_installed(engine) -> None:
    status = engine.detect(get_home())
    if status.installed:
        return
    n = _notice("NOT_INSTALLED", "blocker", subject={"kind": "engine", "id": engine.id}, engine=engine.name,
                reason=status.message or "component not installed", fixes={"install_engine": {"component": engine.component}})
    raise LigandryError(409, "NOT_INSTALLED", n["title"], cause=n["cause"], effect=n["effect"], fixes=_fixes(n["fixes"]),
                        subject=Subject(kind="engine", id=engine.id))


def _require_unlocked() -> None:
    """409 E_LOCKED while an install is writing the prefix (a stale lock with a dead pid does not count)."""
    lock = Prefix(get_home()).read_lock()
    if lock is None or lock.stale:
        return
    n = _notice("E_LOCKED", "blocker", subject={"kind": "install", "id": lock.install_id}, time=lock.started_at,
                origin=lock.face)
    raise LigandryError(409, "E_LOCKED", n["title"], cause=n["cause"], effect=n["effect"], fixes=_fixes(n["fixes"]),
                        subject=Subject(kind="install", id=lock.install_id))


# ---- routes -------------------------------------------------------------------------------------------------------
@router.get("/engines", response_model=List[EngineDoc])
def engines(refresh: bool = Query(False, description="1: probe each installed engine's start-up again")) -> List[Dict[str, Any]]:
    """Every engine's document, AutoDock-GPU first (the fixed card order of 4.4)."""
    prefix, data, system = get_home(), get_data(), detect()
    order = [e for e in ORDER if e in REGISTRY] + [e for e in REGISTRY if e not in ORDER]
    return [redact(REGISTRY[e].describe(prefix, system, data, refresh=refresh)) for e in order]


@router.get("/engines/{engine_id}", response_model=EngineDoc, responses=answers.errors(404))
def engine_doc(engine_id: str, refresh: bool = Query(False)) -> Dict[str, Any]:
    return redact(_engine(engine_id).describe(get_home(), detect(), get_data(), refresh=refresh))


@router.get("/engines/{engine_id}/schema", response_model=SchemaOut, response_model_by_alias=True, responses=answers.errors(404))
def engine_schema(engine_id: str) -> Dict[str, Any]:
    """The parameter schema with a complete `x-ligandry` block per property and on the root; the form is generated from it."""
    return _engine(engine_id).schema()


@router.get("/engines/{engine_id}/health", response_model=EngineHealthOut, responses=answers.errors(404))
def engine_health(engine_id: str) -> Dict[str, Any]:
    """Starts the installed binary and decodes what it printed; CUDA engines also get the driver asked (a few seconds).
    The result is recorded with the engine, so the card can say `Needs repair` without probing again."""
    health = diagnose(_engine(engine_id), get_home(), record=True, data_dir=get_data())
    return redact(health.public())


def _selftest_job(engine, probe_limits: Optional[bool], device: Optional[str], prefix: Path, data: Path):
    cat = _catalogue()
    want_limits = engine.id == "autodock-gpu" if probe_limits is None else bool(probe_limits)

    def run(ctx: jobs.JobContext):
        ctx.progress("selftest", label=cat.text("engines.selftest.title", engine=engine.name))
        doc = run_selftest(engine.id, prefix, probe_limits=want_limits, device=device, data_dir=data, log=lambda line: ctx.log(line))
        smoke = _describe.smoke_test(engine, doc)
        ctx.emit("selftest.result", engine=engine.id, smoke_test=redact(smoke), limits=redact(smoke.get("limits")) if smoke else None)
        return Subject(kind="engine", id=engine.id)

    return run


@router.post("/engines/{engine_id}/selftest", response_model=JobRef, status_code=202,
             responses=answers.errors(404, 409, s409="`NOT_INSTALLED` (the engine is not installed; `fixes` installs it) or `E_LOCKED` (an installation is writing the prefix)"))
def engine_selftest(engine_id: str, body: Optional[SelfTestIn] = None) -> JobRef:
    """A real docking of the bundled test molecule against the receptor fragment with the installed binary (about a
    second), recorded with the engine; AutoDock-GPU also probes its limits. 202 with the job; the result is the
    engine document's `selftest` (and `limits`)."""
    engine = _engine(engine_id)
    _require_installed(engine)
    _require_unlocked()
    body = body or SelfTestIn()
    job = jobs.start("engine.selftest", _selftest_job(engine, body.probe_limits, body.device, get_home(), get_data()),
                     title=_catalogue().text("engines.selftest.title", engine=engine.name), cancellable=False)
    return jobs.ref_of(job)


def _probe_job(engine, prefix: Path, data: Path):
    cat = _catalogue()

    def run(ctx: jobs.JobContext):
        ctx.progress("probe", label=cat.text("engines.selftest.probe_title", engine=engine.name))
        smoke = _describe.smoke_test(engine, _describe.recorded_selftest(engine, prefix, data)) or _describe.not_run_smoke_test(engine)
        if engine.id != "autodock-gpu":
            limits = engine.limits(prefix, data)
            n = _notice("X-NO-LIMITS-PROBE", "info", subject={"kind": "engine", "id": engine.id}, engine=engine.name)
            ctx.emit("notice", notice=redact(n), id=n["id"], code=n["code"], severity=n["severity"], title=n["title"])
            ctx.emit("selftest.result", engine=engine.id, smoke_test=redact(smoke), limits=redact(limits))
            return Subject(kind="engine", id=engine.id)
        from ..plan import limits as plan_limits

        (data / "tmp").mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="probe-limits-", dir=str(data / "tmp")) as tmp:
            found = plan_limits.engine_limits(prefix, data, engine.id, probe=True, workdir=Path(tmp))
        limits = limits_from_plan(found.to_dict()) if found is not None else unknown_limits()
        if found is None or found.source != "probe":
            reason = cat.text("engines.limits.not_installed", engine=engine.name) if found is None else "; ".join(
                n for n in found.notes if n.startswith("probe failed")) or cat.text("engines.limits.probe_no_verdict")
            err = _notice("E_LIMITS_PROBE_FAILED", "failure", subject={"kind": "engine", "id": engine.id}, engine=engine.name,
                          reason=redact(reason))
            ctx.emit("notice", notice=redact(err), id=err["id"], code=err["code"], severity=err["severity"], title=err["title"])
        ctx.emit("selftest.result", engine=engine.id, smoke_test=redact(smoke), limits=redact(limits))
        return Subject(kind="engine", id=engine.id)

    return run


@router.post("/engines/{engine_id}/probe-limits", response_model=JobRef, status_code=202,
             responses=answers.errors(404, 409, s409="`NOT_INSTALLED` (the engine is not installed; `fixes` installs it) or `E_LOCKED` (an installation is writing the prefix)"))
def engine_probe_limits(engine_id: str, body: Optional[ProbeLimitsIn] = None) -> JobRef:
    """Probe the installed build's torsion and atom ceilings (N and N+1) and store them with the engine. 202 with the
    job; the result is the engine document's `limits` (`source: 'probe'`). An engine without a probe finishes with
    `source: 'unknown'` and a notice, never a guessed number."""
    engine = _engine(engine_id)
    _require_installed(engine)
    _require_unlocked()
    job = jobs.start("engine.probe_limits", _probe_job(engine, get_home(), get_data()),
                     title=_catalogue().text("engines.selftest.probe_title", engine=engine.name), cancellable=False)
    return jobs.ref_of(job)


__all__ = ["router", "EngineDoc", "EngineHealthOut", "SchemaOut", "SmokeTestOut", "LimitsOut", "NoticeOut", "STATES"]
