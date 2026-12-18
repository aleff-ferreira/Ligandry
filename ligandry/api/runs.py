"""Run (screen) lifecycle: start through the plan gate, snapshot, list, control, restart, ledger, log, events, compare, exports.

The snapshot (`GET /api/runs/{id}`) is the truth the interface rebuilds from; the event stream is a hint on top
of it (UX_SPEC 6.1, 10.6). Starting is one door (FX-7): `POST /api/runs {plan_id}` loads the stored Plan, asks
`ligandry.plan.gate.check_startable` whether it is still valid and every Decision is answered, and the legacy body
passes the same kind of gate (today the module's own rigid-body check, until B3's `plan_from_legacy` lands). Stop
keeps the molecules the engine finished (`stop_keeps_partial`), pause is a stored flag, restart is an atomic
check-then-launch from the stored configuration, and a run left `running` by a dead process is reconciled to
`interrupted` when the store opens. Every non-log event is journaled, so a v2 stream replays a finished run after a
server restart (API_CONTRACT 8.9).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Literal, Optional, Tuple, Union

from fastapi import APIRouter, Header, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from .. import settings
from ..engines import REGISTRY, Box, Ligand
from ..engines import params as engine_params
from ..engines import rules as engine_rules
from ..engines.autodock_gpu import count_branches
from ..results import score_metadata, sha256_of
from ..runner import Campaign, EngineRun, host_fingerprint
from ..runstore import worked_seconds
from . import answers, capabilities
from . import jobs as jobs_api
from .errors import ErrorBody, Fix, LigandryError, Subject
from .events import LogStore, frame_v1, frame_v2, iso, parse_position
from .libraries import load_ligands
from . import results as results_api
from .runstate import (LAUNCH_LOCK, active, campaign, closing, data_dir, events_for, forget, get_run, journal_for, log_for,
                       new_events, prefix_dir, public_commands, redact, register, release, run_dir, store)

router = APIRouter(prefix="/api", tags=["runs"])
KEEPALIVE_S = 15.0
POLL_S = 0.1
FINISHING_JOIN_S = 5.0                  # how long a relaunch waits for the thread of a campaign that wrote its terminal status
LOG_BATCH_LINES = 50
LOG_BATCH_SECONDS = 0.5
TERMINAL = ("done", "failed", "stopped")
RESUMABLE = ("interrupted", "stopped", "failed")
TRANSIENT_CODES = {"ENGINE_EXIT", "ENGINE_EXCEPTION", "ENGINE_UNHEALTHY", "ENGINE_NOT_INSTALLED", "ENGINE_FAILED",
                   "ADG-DLG-TRUNCATED", "PREP_FAILED_TRANSIENT", "NOT_ATTEMPTED"}
FUNNEL_KEYS = ("input", "prepared", "prep_failed", "docked", "failed", "skipped", "not_attempted")
# what the stored configuration keeps for the run and the run document does not show (the names of every molecule of a set run are not something the page
# the live screen polls has any use for)
PRIVATE_CONFIG_KEYS = ("_hosted_placement", "overrides", "ligand_dir", "audited_by_plan", "planned_ligand_names")
ENGINE_STATUSES = ("waiting", "running", "done", "stopped", "failed", "skipped", "not_installed", "prep_failed", "unhealthy")
GROUP_TITLES = {
    "PREP_FAILED": "Could not build the molecule", "ADG-REFUSED": "Refused by the engine",
    "ENGINE_EXIT": "The engine exited with an error", "ENGINE_EXCEPTION": "Ligandry could not run the engine",
    "ENGINE_NOT_INSTALLED": "The engine is not installed", "ENGINE_UNHEALTHY": "The engine cannot start",
    "ENGINE_FAILED": "The engine failed", "AUDIT_MISSING": "No flexibility audit for this molecule",
    "SKIPPED_BY_CHOICE": "Skipped by your choice", "SKIPPED": "Skipped", "ADG-DLG-TRUNCATED": "The engine did not finish this molecule",
    "ENGINE_DISAGREES": "The engine moved a different number of free bonds than Ligandry wrote",
    "NOT_ATTEMPTED": "Not attempted: the screen ended first",
}


def _iso(ts: Optional[float]) -> Optional[str]:
    return iso(ts) if ts else None


# ---- request and response models ---------------------------------------------------------------
class LigandIn(BaseModel):
    name: str
    smiles: Optional[str] = None
    sequence: Optional[str] = None
    path: Optional[str] = Field(None, description="legacy: a structure file on the server; use a molecule set instead")


class EngineIn(BaseModel):
    engine_id: str
    params: Dict[str, Any] = Field(default_factory=dict)
    workers: int = Field(1, ge=1, le=64)
    batch_size: Optional[int] = Field(None, ge=1, le=100000,
                                      description="fixed molecules per batch; omitted: sized so a batch lasts a few minutes")
    timeout: Optional[float] = None
    seconds_per_ligand: Optional[float] = Field(None, description="the plan's estimate, used to size batches")
    skip: Dict[str, str] = Field(default_factory=dict, description="molecule name -> reason it is skipped for this engine")
    seeds: List[int] = Field(default_factory=list, description="planned seeds; the first one runs, all are recorded")


class BoxIn(BaseModel):
    center: List[float] = Field(min_length=3, max_length=3)
    size: List[float] = Field(min_length=3, max_length=3)


class RunIn(BaseModel):
    """`{plan_id}` is the door. The other fields are the legacy body (API_CONTRACT 8.1); it passes the same gate."""
    plan_id: Optional[str] = None
    name: Optional[str] = None
    receptor: Optional[str] = Field(None, description="legacy: a .pdb or .pdbqt path on the server")
    target_id: Optional[str] = Field(None, description="a target created through /api/receptors")
    receptor_id: Optional[str] = Field(None, description="the contract's name for `target_id`")
    ligands: List[LigandIn] = Field(default_factory=list)
    library_id: Optional[str] = Field(None, description="a molecule set created through /api/libraries")
    engines: List[EngineIn] = Field(default_factory=list)
    box: Optional[BoxIn] = None
    ph: float = Field(7.4, ge=0, le=14, description="protonation pH for receptors without hydrogens")
    grid_spacing: float = Field(0.375, gt=0.05, le=2.0, description="AutoGrid spacing in angstrom")
    controls: List[str] = Field(default_factory=list, description="names of control molecules")
    decisions: Dict[str, Dict[str, str]] = Field(default_factory=dict,
                                                 description="answered decisions: kind -> molecule name -> option id")
    controls_first: bool = Field(False, description="dock controls before the remaining molecules")
    flexibility: Optional[Dict[str, Any]] = Field(None, description="FlexibilityOptions (partial): the run default")
    seeds: Dict[str, List[int]] = Field(default_factory=dict, description="engine id -> planned seeds")
    tags: List[str] = Field(default_factory=list)
    notes: Optional[str] = None

    @model_validator(mode="after")
    def _one_door(self) -> "RunIn":
        if self.plan_id:
            return self
        if self.receptor_id and not self.target_id:
            self.target_id = self.receptor_id
        if not self.name or not (self.receptor or self.target_id) or not self.engines:
            raise ValueError("give `plan_id`, or the legacy body with `name`, `receptor` or `target_id`, and `engines`")
        if bool(self.ligands) == bool(self.library_id):
            raise ValueError("give either `ligands` or `library_id`")
        return self


class RunCreated(BaseModel):
    """API_CONTRACT 8.1: `{id, plan_id, record_url, events_url}`; `status` and `gate` are the legacy extras."""
    id: str
    plan_id: Optional[str] = None
    record_url: str
    events_url: str
    status: str
    gate: Dict[str, Any]


class EngineLane(BaseModel):
    """One engine of the run document (API_CONTRACT 8.3 `engines[]`); `state` and `progress` are legacy twins."""
    model_config = ConfigDict(extra="allow")
    id: str
    status: str
    expected: int
    done: int = 0
    failed: int = 0
    skipped: int = 0
    pending: int = 0
    batches: Optional[Dict[str, Any]] = None
    rate_per_s: Optional[float] = None
    eta_s: Optional[float] = None
    eta_evidence: Optional[str] = None
    source: str = "plan"
    message: Optional[str] = None
    seeds: List[int] = Field(default_factory=list)
    version: Optional[str] = None
    device: Optional[str] = None
    score_meta: Optional[Dict[str, Any]] = None
    state: str
    progress: Optional[Dict[str, Any]] = None


class Expected(BaseModel):
    ligands: int
    pairs: int
    per_engine: Dict[str, int]


class RunUrls(BaseModel):
    events: str
    results: str
    ledger: str
    log: str
    record: str
    receipts: str
    report: str


class Banner(BaseModel):
    protein: str
    molecules: str
    seed: str
    skipped: Optional[str] = None
    policies: List[str] = Field(default_factory=list)
    plan_short: str = ""
    stamp: Optional[Literal["rigid_body"]] = None
    engine_changes: List[str] = Field(default_factory=list)


class RunOut(BaseModel):
    """The run document of API_CONTRACT 8.3 with the legacy fields kept (`config`, `counts`, `active`, ...)."""
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    status: str
    stage: Optional[str] = None
    current_engine: Optional[str] = None
    paused: bool
    pausing: Optional[Dict[str, Any]] = None
    stopping: bool = False
    interrupted: bool
    reconciled: Optional[Dict[str, Any]] = None
    resumable: bool
    active: bool
    created: Optional[float] = None
    finished: Optional[float] = None
    created_at: Optional[str] = None
    started_at: Optional[str] = None
    finished_at: Optional[str] = Field(None, description="when the screen last ended; null while it runs (a continued screen has no stale finish time)")
    elapsed_s: Optional[float] = Field(None, description="seconds the screen has worked, measured by the server with a monotonic clock: "
                                                         "pauses and the time between sessions are left out; live while it runs")
    updated_at: Optional[str] = None
    plan_id: Optional[str] = None
    plan_hash: Optional[str] = None
    record_hash: Optional[str] = None
    script_unavailable_reason: Optional[str] = None
    draft_id: Optional[str] = None
    is_example: bool = False
    is_trust_check: bool = False
    controls_first: Optional[Dict[str, Any]] = None
    replicate_group: Optional[str] = None
    starred: bool = False
    tags: List[str] = Field(default_factory=list)
    notes: Optional[str] = None
    config: Dict[str, Any] = Field(description="legacy: the stored configuration (paths redacted)")
    counts: Dict[str, int]
    problems: int
    total: Optional[int] = None
    expected: Expected
    engines: List[EngineLane]
    engines_by_id: Dict[str, Dict[str, Any]] = Field(default_factory=dict, description="legacy: the lanes keyed by engine id")
    funnel: Dict[str, int]
    sentence: List[Dict[str, Any]] = Field(default_factory=list)
    sentence_plain: str = ""
    banner: Banner
    flexibility: Optional[Dict[str, Any]] = None
    seeds: Dict[str, Any] = Field(default_factory=dict)
    effective_seeds: Dict[str, List[int]] = Field(default_factory=dict)
    versions: Dict[str, Any] = Field(default_factory=dict)
    host: Optional[Dict[str, Any]] = None
    host_facts: Dict[str, Any] = Field(default_factory=dict, description="legacy: the full detection document")
    device: Optional[Dict[str, Any]] = None
    devices: Dict[str, Any] = Field(default_factory=dict)
    commands: Dict[str, List[str]] = Field(default_factory=dict)
    stopped_batch: Optional[Dict[str, Any]] = None
    gate: Dict[str, Any] = Field(default_factory=dict)
    decisions: Dict[str, Any] = Field(default_factory=dict)
    decisions_open: List[Dict[str, Any]] = Field(default_factory=list)
    notices: List[Dict[str, Any]] = Field(default_factory=list)
    notices_total: int = 0
    last_event_seq: int
    epoch: int
    events_persisted: bool
    record_sealed: bool
    urls: RunUrls
    summary: Optional[str] = None
    capabilities: Dict[str, bool]
    prep: Dict[str, Any] = Field(default_factory=dict)


class RunRow(BaseModel):
    """One row of `GET /api/runs` (API_CONTRACT 8.2)."""
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    status: str
    stage: Optional[str] = None
    paused: bool
    created: Optional[float] = None
    finished: Optional[float] = None
    created_at: Optional[str] = None
    finished_at: Optional[str] = None
    target: Optional[Dict[str, Any]] = None
    molecules: int = 0
    engines: List[str] = Field(default_factory=list)
    duration_s: Optional[float] = None
    flags: int = 0
    record_hash: Optional[str] = None
    is_example: bool = False
    tags: List[str] = Field(default_factory=list)
    starred: bool = False
    plan_id: Optional[str] = None
    counts: Dict[str, int]
    total: Optional[int] = None


class RunList(BaseModel):
    """`Page<RunRow>` (API_CONTRACT 1.4); `runs` is the legacy alias of `rows`."""
    rows: List[RunRow]
    runs: List[RunRow]
    next_cursor: Optional[str] = None
    total: int
    total_is_estimate: bool = False
    applied: Dict[str, str]


class ControlOut(BaseModel):
    """Control answers (API_CONTRACT 8.6): `state` says what the run is doing now; the rest is the snapshot's."""
    ok: bool
    state: Literal["pausing", "paused", "running", "stopping"]
    status: str
    paused: bool
    stage: Optional[str] = None
    message: str
    waiting_for: Optional[str] = None
    eta_s: Optional[float] = None
    discarding: Optional[Dict[str, Any]] = None
    keep_partial: Optional[bool] = None


class StopIn(BaseModel):
    keep_partial: bool = Field(True, description="keep the finished molecules of the batch in progress when the engine can")


class RunPatch(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    notes: Optional[str] = Field(None, max_length=20000)
    tags: Optional[List[str]] = None
    starred: Optional[bool] = None


class DeleteOut(BaseModel):
    """`?preview=1`: `frees_bytes` and `keeps`; otherwise `ok` and `freed_bytes` (API_CONTRACT 8.4)."""
    ok: bool
    id: str
    deleted: bool
    frees_bytes: int
    freed_bytes: int
    keeps: List[str]
    files: int
    bytes: int
    results: int
    message: str


class FixOut(BaseModel):
    id: str
    label: str
    kind: str
    to: Optional[str] = None


class LedgerRow(BaseModel):
    ligand: str
    engine: str
    status: str
    scope: str
    code: Optional[str] = None
    message: str
    raw: Optional[str] = None
    flag: Optional[str] = None
    flags: List[str] = Field(default_factory=list)
    retryable: bool
    decision_id: Optional[str] = None
    action: str


class LedgerGroup(BaseModel):
    code: Optional[str] = None
    title: str
    engine: Optional[str] = None
    count: int
    raw: Optional[str] = None
    action: FixOut
    ligands_url: str
    reason: str
    ligands: List[str]


class LedgerPage(BaseModel):
    rows: List[LedgerRow]
    next_cursor: Optional[str] = None
    total: int
    total_is_estimate: bool = False
    applied: Dict[str, str]


class LedgerOut(BaseModel):
    counts: Dict[str, Any]
    groups: List[LedgerGroup]
    rows: LedgerPage
    total_rows: int


class RetryIn(BaseModel):
    """`items` is a list of `{ligand, engine}`, `{group: <code>}` or `{all_retryable: true}` (API_CONTRACT 8.7);
    `all_failed` and `codes` are the legacy spellings."""
    items: Any = Field(default_factory=list)
    all_failed: bool = False
    codes: List[str] = Field(default_factory=list)
    re_prepare: bool = False


class RetryOut(BaseModel):
    id: str
    retrying: int
    retried: int
    launched: bool
    message: str


class LogLine(BaseModel):
    n: int
    ts: Optional[str] = None
    engine: str
    ligand: Optional[str] = None
    stream: str
    text: str
    offset: int
    line: str


class LogOut(BaseModel):
    lines: List[LogLine]
    offset: int
    next_offset: Optional[int] = None
    total: int
    next: int
    start: int


FollowupAction = Literal["redock_max_accuracy", "repeat_3_seeds", "rescore_gnina_refinement", "check_boltz2",
                         "save_molecule_set", "repeat_seeds", "rescore_gnina", "save_set", "duplicate"]
_FOLLOWUP_ALIASES = {"repeat_seeds": "repeat_3_seeds", "rescore_gnina": "rescore_gnina_refinement", "save_set": "save_molecule_set"}


class Selection(BaseModel):
    kind: Literal["names", "query"] = "names"
    names: List[str] = Field(default_factory=list)
    filter: Optional[str] = None
    q: Optional[str] = None
    top: Optional[int] = Field(None, ge=1)


class FollowupIn(BaseModel):
    action: FollowupAction
    selection: Optional[Selection] = None
    ligands: List[str] = Field(default_factory=list, description="legacy: `selection.names`")
    top: Optional[int] = Field(None, ge=1, description="legacy: take the top N of the main ranking")
    replicates: int = Field(3, ge=1, le=9)
    name: Optional[str] = None


class DuplicateIn(BaseModel):
    name: Optional[str] = None
    changes: List[Dict[str, Any]] = Field(default_factory=list, description="RFC 6902 patches applied to the draft")


class DraftOut(BaseModel):
    draft_id: Optional[str] = Field(None, description="set when the draft store kept the draft")
    stored: bool
    draft: Dict[str, Any]
    library_id: Optional[str] = None
    message: str
    etag: Optional[str] = None


class RunEvent(BaseModel):
    """The envelope of API_CONTRACT 1.6 / 11.2; the payload fields depend on `type`."""
    model_config = ConfigDict(extra="allow")
    seq: int
    epoch: int
    ts: Any
    scope: Literal["run"] = "run"
    v: int = 1
    type: str
    run_id: str


# ---- the gate ------------------------------------------------------------------------------------
def _field(obj: Any, name: str, default: Any = None) -> Any:
    return obj.get(name, default) if isinstance(obj, dict) else getattr(obj, name, default)


def _refused(code: str, title: str, cause: Optional[str], current: Any = None, plan_id: Optional[str] = None) -> LigandryError:
    return LigandryError(409, code, title, severity="decision" if code == "DECISIONS_OPEN" else "blocker", cause=cause,
                         effect="Nothing started.", raw=json.dumps(current, default=str) if current is not None else None,
                         subject=Subject(kind="plan", id=plan_id or code), current=current)


def water_kept(choice: Optional[str]) -> bool:
    """Whether a target's water choice leaves crystal waters in the receptor: `keep` (all) and `selected` (the chosen ones).
    PDB2PQR runs with `--drop-water` when this is false, so every place that turns a choice into the flag asks here."""
    return choice in ("keep", "selected")


def _ligands_of(body: RunIn) -> List[Ligand]:
    if body.library_id:
        return load_ligands(body.library_id)
    return [Ligand(l.name, l.smiles, Path(l.path) if l.path else None, sequence=l.sequence) for l in body.ligands]


def _stored_body(config: Dict[str, Any], run_id: Optional[str] = None) -> RunIn:
    """The legacy body a stored configuration reads as (restart, retry, follow-up).

    A campaign replicate run stores its molecule set AND an inline copy of the molecules (other readers fall back to the
    copy), which the one-door rule of `RunIn` refuses. The set is the source of truth, as it is at the plan door, so the
    copy is left out here. A configuration that is still not a valid body is a 422 with the reason, never a 500."""
    fields = {k: v for k, v in config.items() if k in RunIn.model_fields}
    if fields.get("library_id") and fields.get("ligands"):
        fields.pop("ligands")
    try:
        return RunIn(**fields)
    except ValidationError as exc:
        first = (exc.errors() or [{}])[0]
        where = ".".join(str(part) for part in first.get("loc", ()))
        raise LigandryError(422, "E_RUN_CONFIG_INVALID", "The stored settings of this screen cannot be read, so it cannot start again.",
                            cause=f"{where + ': ' if where else ''}{first.get('msg', 'the settings are not valid')}",
                            effect="Nothing was changed.", subject=Subject(kind="run", id=run_id) if run_id else None,
                            fixes=[Fix(id="duplicate", label="Duplicate with the same choices", kind="navigate",
                                       to=f"/screens/{run_id}/record")] if run_id else []) from exc


def _receptor_from_target(target_id: str) -> Path:
    try:
        from .. import targets
        doc = targets.load(target_id)
        path, _ = targets.cleaned_pdb(doc, prefix_dir())
        return Path(path)
    except ImportError:
        raise LigandryError(422, "E_TARGETS_UNAVAILABLE", "Targets are not available on this server.",
                            cause="The targets package has not landed.", effect="Give `receptor` instead.")
    except Exception as exc:                                     # noqa: BLE001  the target package raises its own errors
        raise LigandryError(getattr(exc, "status", 404), getattr(exc, "code", "E_NOT_FOUND"),
                            getattr(exc, "title", str(exc)), subject=Subject(kind="target", id=target_id))


def _receptor_path(body: RunIn) -> Path:
    if body.target_id:
        return _receptor_from_target(body.target_id)
    path = Path(body.receptor or "")
    if not path.is_file():
        raise LigandryError(422, "E_RECEPTOR_NOT_FOUND", "The receptor file was not found.",
                            cause=f"Nothing exists at {redact(str(path))}.", effect="Nothing started.")
    return path


def legacy_gate(body: RunIn, ligands: List[Ligand]) -> Dict[str, Any]:
    """The built-in gate for the legacy body: a supplied PDBQT with no `BRANCH` line and no Meeko `REMARK SMILES`
    (a converter's rigid output or a rigid molecule: indistinguishable here) needs a recorded choice (I5, I7)."""
    unknown = [e.engine_id for e in body.engines if e.engine_id not in REGISTRY]
    if unknown:
        raise LigandryError(422, "E_ENGINE_UNKNOWN", f"Unknown engine(s): {', '.join(unknown)}.",
                            cause=f"Known engines: {', '.join(REGISTRY)}.", effect="Nothing started.")
    if not ligands:
        raise LigandryError(422, "E_NO_LIGANDS", "The molecule set is empty.", effect="Nothing started.")
    if (body.flexibility or {}).get("mode") == "rigid" and not (body.flexibility or {}).get("ack"):
        raise _refused("RIGID_ACK_REQUIRED", "Docking every molecule as a rigid body needs your acknowledgement.",
                       "`flexibility.mode` is `rigid` and `flexibility.ack` is missing (UX_SPEC 5.4).")
    for entry in body.engines:                      # what the engine itself would stop at (F076, F079): the planner's blockers, for a body that has no plan
        context = engine_rules.Context(params=dict(entry.params), workers=entry.workers, cpu_count=os.cpu_count(),
                                       box_size=body.box.size if body.box else None, online=not settings.work_offline(),
                                       msa_choice=engine_rules.msa_choice_of(entry.params) if entry.engine_id == "boltz2" else None)
        by_rule = engine_rules.blockers(entry.engine_id, context)
        stops = [*engine_params.beyond_the_rules(engine_params.problems(REGISTRY[entry.engine_id], entry.params,
                                                                        entry.seeds or body.seeds.get(entry.engine_id, [])), by_rule), *by_rule]
        if stops:
            raise _refused("PLAN_INVALID", stops[0]["title"], " ".join(f"{s['title']}. {s['cause'] or ''}".strip() for s in stops))
    answered = body.decisions.get("rigid_body_found", {})
    suspects, open_names, skipped = [], [], {}
    for lig in ligands:
        pdbqt = lig.files.get("pdbqt")
        if pdbqt is None or not Path(pdbqt).is_file():
            continue
        text = Path(pdbqt).read_text(errors="ignore")
        if count_branches(Path(pdbqt)) == 0 and "REMARK SMILES" not in text:
            suspects.append(lig.name)
            choice = answered.get(lig.name)
            if choice == "leave_out":
                skipped[lig.name] = "left out by your choice: the supplied file lets no bond move"
            elif choice != "dock_as_supplied":
                open_names.append(lig.name)
    if open_names:
        decision = {"id": "rigid_body_found", "kind": "rigid_body_found", "required": True,
                    "question": "This molecule would be docked as one rigid piece. What should happen?",
                    "options": [{"id": "dock_as_supplied", "label": "Dock it as a rigid body (your choice)",
                                 "consequence": "The score is stamped Rigid body (your choice) everywhere.", "needs_ack": True,
                                 "recommended": False, "patch": [], "policy_answerable": False},
                                {"id": "leave_out", "label": "Leave it out", "consequence": "The molecule is listed as skipped.",
                                 "needs_ack": False, "recommended": False, "patch": [], "policy_answerable": True}],
                    "affects": {"ligands": len(open_names), "engines": [e.engine_id for e in body.engines],
                                "ligand_names": open_names if len(open_names) <= 20 else None},
                    "step": "molecules", "answered_by": None, "ligands": open_names}
        raise _refused("DECISIONS_OPEN", f"{len(open_names)} decision(s) to make first.",
                       "A supplied PDBQT file lets no bond move and carries no SMILES, so a rigid molecule and a "
                       "naturally rigid one look the same. Answer `decisions.rigid_body_found` per molecule.",
                       current={"decisions": [decision]})
    return {"checked": True, "by": "ligandry.api.runs.legacy_gate", "rigid_body_suspects": suspects,
            "skips": skipped, "stamps": {n: "RIGID_BODY_ACK" for n in suspects if answered.get(n) == "dock_as_supplied"}}


def _plan_store():
    try:
        from ..plan import gate as plan_gate
        from ..plan.store import NotFound, PlanStore
    except ImportError:
        return None
    return plan_gate, PlanStore(data_dir()), NotFound


def _control_roles(library_id: str, names: List[str], plan_id: Optional[str] = None,
                   plan: Optional[Dict[str, Any]] = None) -> Dict[str, str]:
    """name -> `control_binder` or `control_nonbinder` for the plan's controls, as the molecule set has them when the run starts.

    The plan lists control names only. A molecule set can be edited later, so the run keeps the roles it was started with:
    a screen never changes what its controls were because someone re-flagged a molecule afterwards. A set whose flags cannot
    be read is not "no roles": it used to answer {} and every control then counted as a binder in the hit gate and the ROC AUC,
    so the start is refused instead."""
    wanted = set(names)
    if not wanted:
        return {}
    try:
        from . import libraries
        rows = list(libraries._store(libraries._dir(library_id)).iter_columns(("name", "role"), where="role IS NOT NULL"))
    except Exception as exc:                                        # noqa: BLE001  whatever the store raises, the flags were not read
        raise _refused("PLAN_STALE", "The control flags of the molecule set cannot be read.",
                       "The molecule set's file could not be opened, so which controls are binders and which are not is unknown.",
                       current={"plan": plan, "diff": _diff_doc(["control flags"])} if plan else {"diff": _diff_doc(["control flags"])},
                       plan_id=plan_id) from exc
    return {name: role for name, role in rows if name in wanted and role in ("control_binder", "control_nonbinder")}


def _record_controls(record: Dict[str, Any], config: Dict[str, Any]) -> Dict[str, Any]:
    """The controls and the roles the screen starts with join its sealed record, so they are in its hash: the hit gate and the
    ROC AUC rest on them, and until now the roles lived only in the run's configuration. A control with no role counts as a
    binder (a list that held binders alone, before roles were kept); the record says which ones that is. A record sealed before
    has no such block and keeps the hash it had; a screen without controls gets none."""
    names = sorted(set(config.get("controls") or []))
    if names:
        roles = {n: r for n, r in sorted((config.get("control_roles") or {}).items()) if n in names}
        record["controls"] = {"names": names, "roles": roles, "no_role_counted_as_binder": [n for n in names if n not in roles],
                              "read_from": "the molecule set when the screen started"}
    return record


def _config_from_plan(plan: Dict[str, Any], private: Dict[str, Any], ledger: List[Dict[str, Any]], body: RunIn) -> Dict[str, Any]:
    """The launchable configuration behind a stored Plan: the receptor file and molecule set it was computed from
    (private facts, never public), every engine's plain effective parameters, planned seeds, the per-engine skips of
    its ledger, the box, the flexibility options and the folder of audited prepared files."""
    from ..plan.planner import params_of
    plan_id = plan["plan_id"]
    left_out = set(private.get("left_out") or [])
    skips: Dict[str, Dict[str, str]] = {}
    for row in ledger:
        for eid, cell in (row.get("engines") or {}).items():
            if (cell or {}).get("status") in ("skipped", "blocked"):
                skips.setdefault(eid, {})[row["name"]] = cell.get("text") or f"{cell.get('status')} in the plan"
    engines_cfg = []
    for e in plan.get("engines", []):
        if not e.get("use", True):
            continue
        if e.get("status") in ("not_installed", "unhealthy"):
            raise LigandryError(409, "ENGINE_UNHEALTHY", f"{e.get('name') or e['id']} cannot run on this computer right now.",
                                cause=e.get("reason") or f"The plan lists it as {e['status']}.", effect="Nothing started.",
                                fixes=[{"id": "repair", "label": "Repair the engine", "kind": "install", "component": e["id"]}],
                                subject=Subject(kind="engine", id=e["id"]))
        params = params_of(plan, e["id"], dict(e.get("params") or {}))          # with what the Plan's answers stand for (Boltz-2's alignment)
        engine = REGISTRY.get(e["id"])
        device = (e.get("device") or {}).get("index_for_engine")
        if device is not None and engine is not None and engine.device_param:
            params.setdefault(engine.device_param, device)
        estimate = ((e.get("estimate") or {}).get("per_ligand_s") or e.get("seconds_per_molecule") or {})
        per_ligand = None
        if isinstance(estimate, dict) and estimate.get("low") is not None and estimate.get("high") is not None:
            per_ligand = (float(estimate["low"]) + float(estimate["high"])) / 2
        seeds = list(e.get("seeds") or ([] if e.get("seed") is None else [e["seed"]]))
        engines_cfg.append({"engine_id": e["id"], "params": params, "workers": e.get("workers") or 1,
                            "batch_size": e.get("batch_size"), "timeout": e.get("timeout_s"), "seconds_per_ligand": per_ligand,
                            "seeds": seeds, "skip": {**{n: "left out by your choice" for n in left_out}, **skips.get(e["id"], {})}})
    if not engines_cfg:
        raise LigandryError(422, "E_VALIDATION", "The plan selects no engine.", effect="Nothing started.")
    receptor = private.get("prepared_receptor_path") or private.get("receptor_path")
    target_id = (plan.get("target") or {}).get("receptor_id") or (plan.get("inputs", {}).get("receptor") or {}).get("id")
    if not receptor and target_id:
        receptor = str(_receptor_from_target(target_id))
    if not receptor or not Path(receptor).is_file():
        raise _refused("PLAN_STALE", "The protein file this plan was computed from is gone.",
                       "Changed since you looked: protein file.", current={"plan": plan, "diff": _diff_doc(["protein file"])}, plan_id=plan_id)
    from ..plan.planner import bands_of, checked_by_plan, conformer_seed_of, remainder_policy_of
    conformer_seed = conformer_seed_of(private.get("seed"), (plan.get("molecules") or {}).get("shape_seed"))     # 0 is a seed, not "unset"
    remainder = remainder_policy_of(plan)                           # what the run does with the molecules the sampled audit did not check (F257)
    bands = {e["id"]: bands_of(e) for e in plan.get("engines", []) if e.get("use", True)}          # the values the Plan shows per band of free bonds
    for entry in engines_cfg:
        entry["remainder_policy"] = remainder
        entry.update(bands.get(entry["engine_id"]) or {})
    keep_waters = bool(private.get("keep_waters", False))
    histidines: Dict[str, str] = dict(private.get("histidines") or {})
    if target_id:
        try:
            from .. import targets
            tdoc = targets.load(target_id)
            tch = tdoc.get("choices") or {}
            if "keep_waters" not in private:                        # the plan's own answer stands; the target's choice only fills a gap
                keep_waters = water_kept(tch.get("waters"))
            kept_chains = set(tch.get("chains") or [])
            kept_his_ids = {hs["id"] for hs in (tdoc.get("analysis") or {}).get("histidines", [])
                            if not (hs.get("chain") and kept_chains and hs["chain"] not in kept_chains)}
            histidines = {k: v for k, v in (tch.get("histidines") or {}).items() if v and k in kept_his_ids}
        except Exception:                                           # noqa: BLE001  target store optional
            pass
    config: Dict[str, Any] = {"plan_id": plan_id, "plan_hash": plan.get("plan_hash"), "name": body.name or plan.get("name"),
                              "receptor": receptor, "target_id": target_id, "engines": engines_cfg,
                              "controls": list((plan.get("molecules") or {}).get("controls") or []),
                              "controls_first": bool(private.get("controls_first", (plan.get("trust_checks") or {}).get("controls_first", False))),
                              "ph": (plan.get("target") or {}).get("ph") or 7.4, "grid_spacing": 0.375, "decisions": body.decisions,
                              "keep_waters": keep_waters, "histidines": histidines,
                              "flexibility": private.get("flexibility"), "overrides": private.get("overrides") or {},
                              "reads_file": private.get("reads_file") or {}, "ligand_dir": private.get("ligand_dir"),
                              "retype": {str(name): [int(s) for s in serials] for name, serials in (private.get("retype") or {}).items()},
                              "retype_rule": private.get("retype_rule"),
                              "conformer_seed": conformer_seed, "tags": body.tags}
    if remainder == "skip_and_list":                                # the molecules the plan checked keep the answers of its own Decisions
        config["audited_by_plan"] = checked_by_plan(ledger)
    if private.get("receptor_path") and private["receptor_path"] != receptor:      # the engines read the prepared file: the cleaned structure it was made from is kept too
        config["cleaned_receptor_path"] = private["receptor_path"]
    box = plan.get("box")
    if box and box.get("center") and box.get("size"):
        config["box"] = {"center": list(box["center"]), "size": list(box["size"])}
        if box.get("spacing"):
            config["grid_spacing"] = float(box["spacing"])
    if private.get("library_id"):
        config["library_id"] = private["library_id"]
        config["planned_ligand_names"] = [ligand["name"] for ligand in private.get("ligands", [])]
        config["control_roles"] = _control_roles(private["library_id"], config["controls"], plan_id, plan)
    else:                                                           # inline molecules live in private.json or the draft the plan came from
        inline = [{k: l.get(k) for k in ("name", "smiles", "sequence", "path")} for l in (private.get("ligands") or []) if l.get("name")]
        config["ligands"] = inline or _draft_ligands(plan.get("draft_id"), plan_id)
        if not config["ligands"]:
            raise _refused("PLAN_STALE", "The molecules this plan was computed from are gone.",
                           "Changed since you looked: molecule set.", current={"plan": plan, "diff": _diff_doc(["molecule set"])}, plan_id=plan_id)
    return config


def _draft_ligands(draft_id: Optional[str], plan_id: Optional[str] = None) -> List[Dict[str, Any]]:
    doc: Dict[str, Any] = {}
    if draft_id:
        try:
            from ..plan.store import DraftStore
            doc, _ = DraftStore(data_dir()).get(draft_id)
        except Exception:                                           # noqa: BLE001  no draft store, or the draft is gone
            doc = {}
    if not doc and plan_id:
        try:
            from ..plan.store import PlanStore
            doc = PlanStore(data_dir()).draft(plan_id)
        except Exception:                                           # noqa: BLE001
            doc = {}
    return [{"name": l.get("name"), "smiles": l.get("smiles"), "sequence": l.get("sequence"), "path": l.get("path")}
            for l in ((doc.get("molecules") or {}).get("ligands") or []) if l.get("name")]


def _diff_doc(changed: List[str], diff: Any = None) -> Dict[str, Any]:
    """The `PlanDiff` of a refused start. `diff` (the gate's own, when it made one) lends what each change was before and is now; the control flags also
    name the molecules (N023), which a bare label cannot."""
    seen = {change.label: change for change in (getattr(diff, "changes", None) or [])}
    return {"changes": [{"path": c, "label": c, "before": seen[c].before if c in seen else None, "after": seen[c].after if c in seen else None,
                         "text": seen[c].text if c == "control flags" and c in seen else f"{c} changed since the plan was computed"}
                        for c in changed], "comparable": False}


def _plan_door(body: RunIn) -> Dict[str, Any]:
    """`POST /api/runs {plan_id}`: load the Plan, re-verify it (inputs unchanged, engines installed, no open Decision,
    an Ack when the mode is rigid) and build the configuration the campaign runs (API_CONTRACT 8.1)."""
    found = _plan_store()
    if found is None:
        raise LigandryError(501, "E_PLAN_API_MISSING", "Starting from a plan is not available on this server yet.",
                            cause="The plan package (ligandry.plan.gate) is not installed in this build.",
                            effect="Nothing started.", subject=Subject(kind="plan", id=body.plan_id or ""))
    plan_gate, plans, not_found = found
    plan_id = body.plan_id or ""
    try:
        plan = plans.load(plan_id)
    except not_found:
        raise LigandryError(404, "E_NOT_FOUND", "That plan does not exist.", cause=f"No plan has the id '{plan_id}'.",
                            effect="Nothing started.", subject=Subject(kind="plan", id=plan_id))
    except ValueError:
        raise LigandryError(404, "E_NOT_FOUND", "That plan does not exist.", subject=Subject(kind="plan", id=plan_id))
    private = plan_gate.load_private(plans.root / plan_id)
    if any(params.get("maps_fld") for params in private.get("engine_params", {}).values()):
        from . import serverpaths
        serverpaths.require("the supplied AutoGrid maps", to="engines")
    library_doc = None
    if private.get("library_id"):
        from .libraries import _root as libraries_root
        library_doc = libraries_root() / private["library_id"] / "library.json"
    verdict = plan_gate.check_startable(plan, prefix=prefix_dir(), private=private, library_doc=library_doc)
    if not verdict.ok:
        code = verdict.code or "PLAN_INVALID"
        decisions = plan.get("decisions") or []
        current: Any = None
        if code == "DECISIONS_OPEN":
            current = {"decisions": [d for d in decisions if d.get("id") in set(verdict.open_decisions)] or decisions}
        elif code == "PLAN_STALE":
            current = {"plan": plan, "diff": _diff_doc(list(verdict.changed), verdict.diff)}
        raise _refused(code, verdict.title or verdict.message or "The plan cannot start.",
                       verdict.cause or (", ".join(verdict.blockers) or None), current=current, plan_id=plan_id)
    flex = plan.get("flexibility") or {}
    if flex.get("mode") == "rigid" and not flex.get("ack"):
        raise _refused("RIGID_ACK_REQUIRED", "Docking every molecule as a rigid body needs your acknowledgement.",
                       "The plan's flexibility mode is `rigid` and it carries no `ack` (UX_SPEC 5.4).", plan_id=plan_id)
    try:
        ledger = plans.ledger(plan_id)
    except Exception:                                               # noqa: BLE001  a plan without its ledger: no per-engine skips
        ledger = []
    config = _config_from_plan(plan, private, ledger, body)
    return {"config": config, "plan": plan, "audits": plan_gate._audits_for(plan, private, ledger),
            "gate": {"checked": True, "by": "ligandry.plan.gate", "plan_id": plan_id, "message": verdict.message}}


def _refuse_server_paths(body: RunIn) -> None:
    """SEC-8: the legacy body names files by their path on this computer (`receptor`, `ligands[].path`). Once Settings,
    Advanced turns `allow_server_paths` off, that door is shut before any file is read or any screen is created: 403
    `E_SERVER_PATHS_OFF` with the fields that named a path and the way in that stays open (upload). The default is on
    until the folder chooser ships everywhere (API_CONTRACT 1.1); unreadable settings leave the default."""
    try:
        from ..settings import allow_server_paths
        if allow_server_paths():
            return
    except Exception:                                                   # noqa: BLE001  the defaults stand
        return
    named = (["receptor"] if body.receptor else []) + [f"ligands[{i}].path" for i, l in enumerate(body.ligands) if l.path]
    named += [f"engines[{i}].params.maps_fld" for i, e in enumerate(body.engines) if e.params.get("maps_fld")]
    cause = ("Settings, Advanced: allow_server_paths is off. Paths were given in " + ", ".join(named[:5])
             + (f" and {len(named) - 5} more" if len(named) > 5 else "") + ".")
    raise LigandryError(403, "E_SERVER_PATHS_OFF", "Server paths are not accepted.", cause=cause,
                        effect="Nothing started: no screen was created and no file was read.",
                        fixes=[Fix(id="upload", label="Upload the file instead", kind="navigate", to="target" if body.receptor else "molecules")])


def _through_gate(body: RunIn) -> Dict[str, Any]:
    """What the gate allows: the configuration to launch, the plan, the audits and what the gate said."""
    if body.plan_id:
        return _plan_door(body)
    if body.receptor or any(l.path for l in body.ligands) or any(e.params.get("maps_fld") for e in body.engines):
        _refuse_server_paths(body)
    ligands = _ligands_of(body)
    receptor = _receptor_path(body)
    config = body.model_dump()
    config["receptor"] = str(receptor)
    if body.target_id:
        try:
            from .. import targets
            tdoc = targets.load(body.target_id)
            tch = tdoc.get("choices") or {}
            config["keep_waters"] = water_kept(tch.get("waters"))
            kept_chains = set(tch.get("chains") or [])
            kept_his_ids = {hs["id"] for hs in (tdoc.get("analysis") or {}).get("histidines", [])
                            if not (hs.get("chain") and kept_chains and hs["chain"] not in kept_chains)}
            config["histidines"] = {k: v for k, v in (tch.get("histidines") or {}).items() if v and k in kept_his_ids}
        except Exception:                                           # noqa: BLE001
            pass
    for engine in config["engines"]:
        if not engine.get("seeds") and body.seeds.get(engine["engine_id"]):
            engine["seeds"] = [int(s) for s in body.seeds[engine["engine_id"]]]
    verdict = legacy_gate(body, ligands)
    for engine in config["engines"]:
        engine["skip"] = {**engine.get("skip", {}), **verdict["skips"]}
    return {"config": config, "plan": None, "audits": {}, "gate": {k: v for k, v in verdict.items() if k != "skips"}}


def _seal(plan: Optional[Dict[str, Any]], run_id: str, config: Dict[str, Any]) -> Dict[str, Any]:
    """The sealed Record (UX_SPEC 6.8): B3's `ligandry.record.seal` when it exists, else the minimal sealed plan with
    its hashes; the runner adds the observations (seeds, versions, commands, host) and the record hash when it ends."""
    try:
        from ..record import seal                                 # type: ignore[attr-defined]
        return seal(plan, run_id, config)
    except ImportError:
        pass
    receptor = config.get("receptor")
    inputs: Dict[str, Any] = {"receptor": None, "library": None}
    if receptor and Path(receptor).is_file():
        data = Path(receptor).read_bytes()
        inputs["receptor"] = {"filename": Path(receptor).name, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    if config.get("library_id"):
        inputs["library"] = {"id": config["library_id"]}
    public = redact({k: v for k, v in config.items() if k not in ("notes", "overrides", "ligand_dir")})
    engines = [{"id": e.get("engine_id"), "params": e.get("params") or {}, "seeds": list(e.get("seeds") or [])} for e in config.get("engines", [])]
    return {"schema": 1, "run_id": run_id, "sealed_at": _iso(time.time()), "plan_id": config.get("plan_id"),
            "plan": plan or public, "plan_hash": (plan or {}).get("plan_hash") or sha256_of(public),
            "sentence_plain": (plan or {}).get("sentence_plain") or _plain_sentence(config, past=False),
            "inputs": inputs, "engines": engines, "seeds": {e["id"]: e["seeds"] for e in engines},
            "flexibility": config.get("flexibility") or (plan or {}).get("flexibility"), "decisions": config.get("decisions") or {},
            "legacy": plan is None,
            "sealed_by": "ligandry.record.seal" if plan else "ligandry.api.runs (minimal record: ligandry.record has not landed)"}


def _plain_sentence(config: Dict[str, Any], past: bool, n: Optional[int] = None) -> str:
    engines = [REGISTRY[e["engine_id"]].name if e.get("engine_id") in REGISTRY else e.get("engine_id", "?") for e in config.get("engines", [])]
    count = n if n is not None else (len(config.get("ligands") or []) or None)
    molecules = f"{count:,} molecules" if count is not None else "the molecule set"
    receptor = Path(config.get("receptor") or "").name or "the protein"
    kinds = [getattr(REGISTRY.get(e.get("engine_id")), "capabilities", frozenset()) for e in config.get("engines", [])]
    if kinds and all("cell_response" in caps for caps in kinds):          # nothing docks and the protein is not used (CellGemma)
        verb = "Predicted how cells responded to" if past else "Predicting how cells respond to"
        return f"{verb} {molecules} with {', '.join(engines)}."
    verb = "Docked" if past else "Docking"
    return f"{verb} {molecules} into {receptor} with {', '.join(engines) or 'no engine'}."


# ---- launching -----------------------------------------------------------------------------------
def _refuse_while_stopping(subject_id: str) -> None:
    """A server that was asked to stop is ending its screens and engines: nothing new may start behind that (F289)."""
    if closing():
        raise LigandryError(503, "E_SHUTTING_DOWN", "Ligandry is stopping.", cause="The server was asked to stop and is ending its screens.",
                            effect="Nothing started. Start Ligandry again, then continue.", subject=Subject(kind="run", id=subject_id))


class _Fanout:
    """Routes campaign events: log lines to the persisted log (batched into `log.batch`), everything else to the ring
    and the journal."""

    def __init__(self, run_id: str, buffer, log: LogStore, journal=None):
        self.run_id, self.buffer, self.log, self.journal = run_id, buffer, log, journal
        self._pending: List[Dict[str, Any]] = []
        self._last_flush = time.monotonic()
        self._lock = threading.Lock()
        self._emit_lock = threading.Lock()               # stamping an event and journaling it are one step: file order is sequence order
        self._count = 0

    def flush(self) -> None:
        with self._lock:
            if not self._pending:
                return
            lines = self._pending
            self._pending = []
            self._last_flush = time.monotonic()
        by_key: Dict[tuple, List[Dict[str, Any]]] = {}
        for rec in lines:
            by_key.setdefault((rec["engine"], rec["ligand"], rec["stream"]), []).append(rec)
        for (engine, ligand, stream), recs in by_key.items():
            # `offset` is where this group's first line sits in the persisted log (not the first line of the whole flush)
            self.buffer.append({"type": "log.batch", "run_id": self.run_id, "engine": engine, "ligand": ligand,
                                "stream": stream, "offset": min(r["offset"] for r in recs), "lines": [r["line"] for r in recs]})

    def __call__(self, event: Dict[str, Any]) -> None:
        if event.get("type") == "log":
            stream = event.get("stream") or ("prep" if event.get("engine") == "prep" else "stdout")
            offset = self.log.append(event.get("engine", ""), event.get("ligand") or None, event.get("line", ""), stream=stream)
            with self._lock:
                self._pending.append({"engine": event.get("engine", ""), "ligand": event.get("ligand") or None,
                                      "stream": stream, "line": event.get("line", ""), "offset": offset})
                due = len(self._pending) >= LOG_BATCH_LINES or time.monotonic() - self._last_flush >= LOG_BATCH_SECONDS
            if due:
                self.flush()
            return
        self.flush()
        with self._emit_lock:
            stamped = self.buffer.append_stamped(event)
            if self.journal is not None:
                try:
                    self.journal.append(stamped)
                except OSError:
                    pass                                             # the ring still has it; the snapshot stays the truth
            self._count += 1
            count = self._count
        if event.get("type") in ("run.finished", "engine.finished", "run.pausing", "run.paused", "run.resumed", "run.stopping") or count % 25 == 0:
            store().update_meta(self.run_id, last_event_seq=stamped["seq"], epoch=self.buffer.epoch)


def _engine_runs(config: Dict[str, Any]) -> List[EngineRun]:
    out = []
    for e in config["engines"]:
        bands = {int(k): dict(v) for k, v in (e.get("bucket_params") or {}).items()}      # a configuration stored before the Plan's bands ran has none
        grouping = {"buckets": tuple(int(b) for b in e["bucket_bounds"])} if bands and e.get("bucket_bounds") else {}
        out.append(EngineRun(e["engine_id"], dict(e.get("params") or {}), e.get("workers") or 1, e.get("batch_size"), None,
                             e.get("timeout"), seconds_per_ligand=e.get("seconds_per_ligand"), skip=dict(e.get("skip") or {}),
                             seeds=[int(s) for s in (e.get("seeds") or [])], remainder_policy=e.get("remainder_policy"),
                             bucket_params=bands, **grouping))
    return out


def _launch_ligands(config: Dict[str, Any], run_id: Optional[str] = None) -> List[Ligand]:
    ligands = _ligands_of(_stored_body(config, run_id))
    planned = config.get("planned_ligand_names")
    if planned is None:
        return ligands
    by_name = {ligand.name: ligand for ligand in ligands}
    if not planned or any(name not in by_name for name in planned):
        raise _refused("PLAN_STALE", "The planned molecule selection is no longer available.",
                       "Open the draft to review its molecule set.", plan_id=config.get("plan_id"))
    return [by_name[name] for name in planned]


PROTEIN_FILES = ("receptor", "prepared_receptor_path", "cleaned_receptor_path")       # what a configuration names of the protein
REFERENCE_PARAMS = ("autobox_ligand", "flexdist_ligand")                              # files of the target's folder an engine's parameters can name


def _keep_the_receptor(run_id: str, config: Dict[str, Any]) -> Dict[str, Any]:
    """Copy the protein files a screen reads into its own folder (`<run>/receptor/`) and point `config` at the copies (N121).

    The configuration names the target's files (the cleaned structure, the prepared PDBQT, a reference molecule of GNINA's box): preparing the target
    again after a change of its choices replaces them, deleting the target removes them, and the finished screen then read another protein or none. The
    copies keep the file names; a file named twice is copied once and two different files of one name both stay. A file that is not there is left as it
    is (the launch says what is missing). `target_id` stays: it names where the protein came from. `receptor_kept` says the screen has its own."""
    folder = run_dir(run_id) / "receptor"
    copies: Dict[str, str] = {}                                          # source file -> its copy
    taken: Dict[str, str] = {}                                           # copy -> the source it holds, so two sources of one name keep both

    def keep(raw: Any, under: Path) -> Optional[str]:
        source = Path(str(raw)) if raw else None
        if source is None or not source.is_file():
            return None
        if str(source) in copies:
            return copies[str(source)]
        copy, n = under / source.name, 1
        while str(copy) in taken and taken[str(copy)] != str(source):
            n += 1
            copy = under / f"{source.stem}.{n}{source.suffix}"
        copy.parent.mkdir(parents=True, exist_ok=True)
        partial = copy.with_name(copy.name + ".part")
        shutil.copyfile(source, partial)
        os.replace(partial, copy)
        taken[str(copy)] = str(source)
        copies[str(source)] = str(copy)
        return str(copy)

    for key in PROTEIN_FILES:
        kept = keep(config.get(key), folder)
        if kept:
            config[key] = kept
            if key == "receptor":
                config["receptor_kept"] = True
    for engine in config.get("engines") or []:
        params = engine.get("params") if isinstance(engine, dict) else None
        for key in REFERENCE_PARAMS:
            kept = keep(params.get(key), folder / "reference") if isinstance(params, dict) else None
            if kept:
                params[key] = kept
    return config


def _start_with_its_own_protein(run_id: str, config: Dict[str, Any]) -> None:
    """At the first launch of a screen: copy its protein (`_keep_the_receptor`), store the configuration that points at the copies and write
    `receptor_cleaned`, the cleaned structure the run document and the results read the protein's atoms and cofactors from."""
    _keep_the_receptor(run_id, config)
    if not config.get("receptor_kept"):
        return
    store().set_config(run_id, config)
    cleaned = config.get("cleaned_receptor_path") or (config["receptor"] if Path(config["receptor"]).suffix.lower() != ".pdbqt" else None)
    if cleaned:
        store().update_meta(run_id, receptor_cleaned=cleaned)


def _claim(run_id: str) -> None:
    """Make room for a launch of `run_id`, under LAUNCH_LOCK. A screen whose campaign is still running is refused. A
    campaign that wrote its terminal status is only cleaning up its thread (its last events, the flush): the relaunch waits
    for that thread to end, so its events and the unregistering are done before the new epoch starts, and is refused if the
    thread outlives the wait."""
    old = active().get(run_id)
    if old is None:
        return
    current = store().get_run(run_id, with_names=False) or {}
    if current.get("status") not in TERMINAL:
        raise LigandryError(409, "RUN_ACTIVE", "This screen is already running.", effect="Nothing was changed.",
                            subject=Subject(kind="run", id=run_id))
    thread = getattr(old, "thread", None)
    if thread is not None and thread is not threading.current_thread():
        thread.join(FINISHING_JOIN_S)
        if thread.is_alive():
            raise LigandryError(409, "RUN_ACTIVE", "This screen is still finishing.", cause="Its last events are being written.",
                                effect="Nothing was changed.", subject=Subject(kind="run", id=run_id))
    release(run_id, old)


def _launch(run_id: str, config: Dict[str, Any], audits: Optional[Dict[str, Any]] = None, epoch_reason: str = "start",
            plan: Optional[Dict[str, Any]] = None, ligands: Optional[List[Ligand]] = None,
            before_start: Optional[Callable[[], None]] = None) -> None:
    """Start the campaign thread. Atomic: a second launch of the same run is refused under the lock (11.2 restart).
    `before_start` runs once every check has passed and nothing else can refuse the launch (a retry forgets its failures
    there, so a refused retry erases nothing)."""
    with LAUNCH_LOCK:
        _refuse_while_stopping(run_id)
        _claim(run_id)
        if ligands is None:
            ligands = _launch_ligands(config, run_id)
        receptor = Path(config["receptor"])
        if not receptor.is_file():
            raise LigandryError(409 if epoch_reason != "start" else 422, "PLAN_STALE" if epoch_reason != "start" else "E_RECEPTOR_NOT_FOUND",
                                "The receptor file of this screen is gone.", cause=f"Nothing exists at {redact(str(receptor))}.",
                                effect="The screen cannot restart.", subject=Subject(kind="run", id=run_id),
                                fixes=[{"id": "duplicate", "label": "Duplicate with a new protein file", "kind": "navigate",
                                        "to": f"/screens/{run_id}/record"}])
        if epoch_reason == "start":                                      # a screen that starts keeps its protein; one that starts again reads what it has
            _start_with_its_own_protein(run_id, config)
            receptor = Path(config["receptor"])
        if before_start is not None:
            before_start()
        epoch = int(time.time() * 1000)
        buffer = new_events(run_id, epoch)
        store().set_epoch(run_id, epoch)
        fanout = _Fanout(run_id, buffer, log_for(run_id), journal_for(run_id))
        box = Box(tuple(config["box"]["center"]), tuple(config["box"]["size"])) if config.get("box") else None
        ligand_dir = Path(config["ligand_dir"]) if config.get("ligand_dir") and Path(config["ligand_dir"]).is_dir() else None
        camp = Campaign(store(), run_id, receptor, ligands, _engine_runs(config), prefix=prefix_dir(),
                        workdir=run_dir(run_id), box=box, on_event=fanout, plan_id=config.get("plan_id"), audits=audits,
                        flexibility=config.get("flexibility"), overrides=config.get("overrides"), reads_file=config.get("reads_file"),
                        ligand_dir=ligand_dir, controls=config.get("controls"),
                        controls_first=bool(config.get("controls_first", False)),
                        control_roles=config.get("control_roles"), audited_by_plan=config.get("audited_by_plan"),
                        epoch_reason=epoch_reason, plan=plan)
        if config.get("_hosted_placement") and os.environ.get("LIGANDRY_HOSTED") == "1":
            camp.backend.placement = config["_hosted_placement"]
        camp.ph, camp.grid_spacing = config.get("ph", 7.4), config.get("grid_spacing", 0.375)
        camp.keep_waters = bool(config.get("keep_waters", False))
        if config.get("cleaned_receptor_path"):
            camp.cleaned_receptor = Path(config["cleaned_receptor_path"])
        camp.histidines = dict(config.get("histidines") or {})
        camp.retype = {str(name): [int(s) for s in serials] for name, serials in (config.get("retype") or {}).items()}
        camp.retype_rule = config.get("retype_rule") or None
        from ..plan.planner import conformer_seed_of
        camp.conformer_seed = conformer_seed_of(config.get("conformer_seed"), ((plan or {}).get("molecules") or {}).get("shape_seed"))
        register(run_id, camp)

        def work() -> None:
            try:
                camp.run()
            except Exception:                                            # noqa: BLE001  status already persisted
                pass
            finally:
                fanout.flush()
                release(run_id, camp)                                    # only if no relaunch has taken the registration since

        camp.thread = threading.Thread(target=work, daemon=True, name=f"run-{run_id}")
        camp.thread.start()


def _capabilities(config: Dict[str, Any]) -> Dict[str, bool]:
    engines = [REGISTRY.get(e["engine_id"]) for e in config.get("engines", [])]
    return {"stop_keeps_partial": any(getattr(e, "stop_keeps_partial", False) for e in engines if e),
            "engine_progress_per_ligand": any(hasattr(e, "log_reader") for e in engines if e) or any(
                not hasattr(e, "parse_batch") for e in engines if e),
            "pose_serving": True, "replicate_runs": True, "export_jobs": True}


# ---- the run document ------------------------------------------------------------------------------
def _lane(engine_id: str, doc: Dict[str, Any], expected: int, tally: Dict[str, int],
          meta_score: Optional[Dict[str, Any]] = None, receptor_text: Optional[str] = None, expected_has_skips: bool = False) -> Dict[str, Any]:
    """One engine of the run document. `expected` is what the engine is to dock: the molecules of the screen less the ones skipped for it, which is what
    the run stores (`meta.expected`); a document that stored none falls back to the molecules of the whole set (`expected_has_skips`), and only then do
    the skipped rows come off it to say what is still to go."""
    progress = doc.get("progress") or {}
    done = int(doc.get("done", tally.get("done", 0)) or 0)
    failed = int(doc.get("failed", tally.get("failed", 0)) or 0)
    skipped = int(doc.get("skipped", tally.get("skipped", 0)) or 0)
    status = doc.get("state") or "waiting"
    if status not in ENGINE_STATUSES:
        status = "failed" if status == "error" else "waiting"
    batches = doc.get("batches")
    if isinstance(batches, dict):
        batches = {"done": batches.get("done", 0), "total": batches.get("planned", batches.get("total")),
                   "current_started_at": _iso(batches["current_started_at"]) if isinstance(batches.get("current_started_at"), (int, float))
                   else batches.get("current_started_at"), "buckets": batches.get("buckets")}
    engine = REGISTRY.get(engine_id)
    source = "engine_log" if hasattr(engine, "log_reader") else ("batch" if hasattr(engine, "parse_batch") else "per_ligand")
    from ..poses import engine_receptor_provenance
    rec_prov = engine_receptor_provenance(
        engine_id,
        result={"meta": doc} if isinstance(doc.get("excluded_cofactors"), list) else None,
        receptor_text=receptor_text,
    )
    return {"id": engine_id, "status": status, "state": status, "expected": int(expected or 0), "done": done, "failed": failed,
            "skipped": skipped, "pending": max(0, int(expected or 0) - done - failed - (skipped if expected_has_skips else 0)), "batches": batches,
            "rate_per_s": progress.get("rate_per_s", progress.get("rate")), "eta_s": progress.get("eta_s"),
            "eta_evidence": progress.get("eta_evidence"), "source": source if progress else "plan",
            "message": doc.get("message"), "seeds": [int(s) for s in (doc.get("seeds") or []) if isinstance(s, (int, float))],
            "version": doc.get("version"), "device": doc.get("device"), "score_meta": meta_score,
            "progress": progress or None, "seconds": doc.get("seconds"),
            **rec_prov}


def _flex_facts(frees: List[int]) -> Dict[str, Any]:
    """The free-bond line of the banner from the sorted written free-bond counts of the rows (`RunStore.free_bonds`)."""
    if not frees:
        return {"text": "no flexibility facts yet", "median": None, "max": None, "rigid": 0}
    median = frees[len(frees) // 2]
    rigid = sum(1 for f in frees if f == 0)
    text = f"all free to bend (median {median} free bonds, longest {frees[-1]})" if not rigid else f"free to bend (median {median} free bonds, longest {frees[-1]})"
    if rigid:
        text += f"; {rigid} with no bond that can rotate"
    return {"text": text, "median": median, "max": frees[-1], "rigid": rigid}


def run_document(run: Dict[str, Any]) -> Dict[str, Any]:
    from ..export import script_unavailable_reason
    meta = run.get("meta") or {}
    rid = run["id"]
    st = store()
    counts = st.counts(rid)
    by_engine = st.counts_by_engine(rid)
    config = run.get("config") or {}
    is_active = rid in active() and run["status"] not in TERMINAL + ("interrupted",)   # terminal status wins the race
    # What the document needs from the result rows is asked of the database (counts, a few columns), never by decoding every
    # row: at 20,000 results the snapshot cost 323 ms and the live page asks for it again with every event.
    invalid = st.invalid_count(rid)
    buffer = events_for(rid)
    journal = journal_for(rid)
    last_seq = buffer.last_seq if buffer is not None else int(meta.get("last_event_seq", -1))
    epoch = buffer.epoch if buffer is not None else int(run.get("epoch") or 0)
    engine_ids = [e["engine_id"] for e in config.get("engines", []) if isinstance(e, dict)]
    for eid in (meta.get("engines") or {}):
        if eid not in engine_ids:
            engine_ids.append(eid)
    total = int(meta.get("total") or len(config.get("ligands") or []) or 0)
    expected_per = {eid: int((meta.get("expected") or {}).get(eid, total) or 0) for eid in engine_ids}
    rec_path = meta.get("receptor_cleaned") or config.get("receptor")
    rec_text: Optional[str] = None
    if rec_path:
        try:
            rp = Path(rec_path)
            if rp.is_file():
                rec_text = rp.read_text(errors="ignore")
        except OSError:
            rec_text = None
    lanes = []
    for eid in engine_ids:
        latest_done = st.first_done(rid, eid)
        smeta = score_metadata(eid, run, latest_done) or None
        if smeta:
            smeta = {"label": smeta.get("label"), "unit": smeta.get("unit"), "direction": smeta.get("direction")}
        lanes.append(_lane(eid, (meta.get("engines") or {}).get(eid) or {}, expected_per.get(eid, 0), by_engine.get(eid, {}),
                           meta_score=smeta, receptor_text=rec_text, expected_has_skips=eid not in (meta.get("expected") or {})))
    funnel = {k: int((meta.get("funnel") or {}).get(k, 0) or 0) for k in FUNNEL_KEYS}
    if not meta.get("funnel"):
        funnel["input"] = total
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    plan = record.get("plan") if isinstance(record.get("plan"), dict) and record.get("plan", {}).get("plan_id") else None
    seeds = meta.get("seeds") or {}
    effective = st.effective_seeds(rid)
    flex_facts = _flex_facts(st.free_bonds(rid))
    has_rows = sum(counts.values()) > 0
    seed_values = [v.get("value") for v in seeds.values() if isinstance(v, dict) and v.get("value") is not None]
    rigid_stamp = (config.get("flexibility") or {}).get("mode") == "rigid" or any(
        v == "dock_as_supplied" for v in (config.get("decisions") or {}).get("rigid_body_found", {}).values())
    if plan:
        sentence, sentence_plain = plan.get("sentence") or [], plan.get("sentence_plain") or ""
        plan_flex = plan.get("flexibility") or {}
        flexibility = {"mode": plan_flex.get("mode", "flexible"), "ack": plan_flex.get("ack"),
                       "headline_plain": plan_flex.get("headline_plain") or flex_facts["text"],
                       "options_hash": sha256_of(plan_flex.get("options") or {})}
    else:
        sentence_plain = _plain_sentence(config, past=run["status"] in TERMINAL + ("interrupted",), n=total or None)
        sentence = [{"text": sentence_plain, "status": None, "ref": None}]
        flexibility = ({"mode": (config.get("flexibility") or {}).get("mode", "flexible"), "ack": (config.get("flexibility") or {}).get("ack"),
                        "headline_plain": flex_facts["text"], "options_hash": sha256_of(config.get("flexibility") or {})}
                       if config.get("flexibility") or has_rows else None)
    skipped_n = counts.get("skipped", 0)
    protein_modes = {getattr(REGISTRY.get(eid), "protein_treatment", "rigid") for eid in engine_ids}
    protein = ("Protein predicted with the ligand" if protein_modes == {"predicted"}
               else "Protein can move" if protein_modes == {"moves"}
               else "Protein not used" if protein_modes == {"not_used"}
               else "Protein treatment varies by engine" if protein_modes & {"predicted", "moves"}
               else "Protein held rigid")
    banner = {"protein": protein, "molecules": flex_facts["text"],
              "seed": (f"Seed {seed_values[0]}" if len(seed_values) == 1 else f"Seeds {', '.join(str(s) for s in seed_values)}") if seed_values
              else ("No seed parameter" if seeds else "Seed not recorded yet"),
              "skipped": f"{skipped_n} skipped" if skipped_n else None, "policies": [],
              "plan_short": (run.get("plan_hash") or record.get("plan_hash") or "")[:6], "stamp": "rigid_body" if rigid_stamp else None,
              "engine_changes": []}
    notices = st.notices(rid)
    host = meta.get("host") or {}
    device = None
    for eid, dev in (meta.get("devices") or {}).items():
        if isinstance(dev, dict) and dev.get("index") is not None:
            gpus = host.get("gpus") or []
            idx = int(dev["index"]) - int(dev.get("index_base") or 0)
            name = gpus[idx]["name"] if 0 <= idx < len(gpus) and isinstance(gpus[idx], dict) else None
            device = {"id": f"gpu-{idx}", "name": name or f"GPU {idx}", "engine": eid}
            break
    reconciled = meta.get("reconciled")
    if isinstance(reconciled, dict) and isinstance(reconciled.get("at"), (int, float)):
        reconciled = {**reconciled, "at": _iso(reconciled["at"])}
    # How long the screen has worked, measured by the server with a monotonic clock (a running campaign says it live): the
    # page shows this number and no longer subtracts a server timestamp from the browser's clock.
    live = campaign(rid) if is_active else None
    worked = live.active_seconds() if live is not None else worked_seconds(run)
    elapsed_s = round(worked, 1) if worked is not None else None
    # The Problems page lists every pair that did not produce a valid score, the ones a stopped or crashed screen never
    # reached included: the count says the same.
    never_reached = sum(1 for _ in _unreached(run, lambda eid: st.ligands_with_results(rid, eid)))
    base = f"/api/runs/{rid}"
    return {"id": rid, "name": run["name"], "status": run["status"], "stage": run.get("stage"), "current_engine": meta.get("current_engine"),
            "paused": bool(run.get("paused")), "pausing": meta.get("pausing") if is_active else None,
            "stopping": bool(meta.get("stopping")) and is_active, "interrupted": bool(run.get("interrupted")), "reconciled": reconciled,
            "resumable": run["status"] in RESUMABLE and not is_active, "active": is_active,
            "created": run.get("created"), "finished": run.get("finished"), "created_at": _iso(run.get("created")),
            "started_at": _iso(run.get("started") or meta.get("started")), "finished_at": _iso(run.get("finished")),
            "elapsed_s": elapsed_s,
            "updated_at": _iso(run.get("updated")), "plan_id": run.get("plan_id"), "plan_hash": run.get("plan_hash") or record.get("plan_hash"),
            "record_hash": run.get("record_hash"), "script_unavailable_reason": script_unavailable_reason(run),
            "draft_id": run.get("draft_id"), "is_example": bool(run.get("is_example")),
            "is_trust_check": bool(run.get("is_trust_check")), "controls_first": meta.get("controls_first"),
            "replicate_group": run.get("replicate_group"),
            "starred": bool(run.get("starred")), "tags": run.get("tags") or [], "notes": run.get("notes"),
            "config": redact({k: v for k, v in config.items() if k not in PRIVATE_CONFIG_KEYS}), "counts": counts,
            "problems": counts.get("failed", 0) + counts.get("skipped", 0) + invalid + never_reached, "total": total or None,
            "expected": {"ligands": total, "pairs": sum(expected_per.values()), "per_engine": expected_per},
            "engines": lanes, "engines_by_id": {lane["id"]: lane for lane in lanes}, "funnel": funnel,
            "sentence": sentence, "sentence_plain": sentence_plain, "banner": banner, "flexibility": flexibility,
            "seeds": seeds, "effective_seeds": effective, "versions": meta.get("versions") or {},
            "host": host_fingerprint(host) if host else None, "host_facts": host, "device": device, "devices": meta.get("devices") or {},
            "commands": public_commands(meta.get("commands") or {}), "stopped_batch": meta.get("stopped_batch"),
            "gate": meta.get("gate") or {}, "decisions": meta.get("decisions") or {}, "decisions_open": [],
            "notices": [_public_notice(n) for n in notices[-200:]], "notices_total": len(notices),
            "last_event_seq": last_seq, "epoch": epoch, "events_persisted": journal.exists(),
            "record_sealed": run.get("record") is not None,
            "urls": {"events": f"{base}/events?v=2", "results": f"{base}/results", "ledger": f"{base}/ledger", "log": f"{base}/log",
                     "record": f"{base}/record", "receipts": f"{base}/receipts", "report": f"{base}/report"},
            "summary": meta.get("summary"), "capabilities": _capabilities(config), "prep": redact(meta.get("prep") or {})}


def _public_notice(notice: Dict[str, Any]) -> Dict[str, Any]:
    code = notice.get("code") or notice.get("id")
    return {"id": notice.get("id") or code, "code": code, "severity": notice.get("severity", "heads_up"),
            "title": notice.get("title") or notice.get("text") or code, "cause": notice.get("cause"), "effect": notice.get("effect"),
            "raw": notice.get("raw"), "subject": notice.get("subject"), "fixes": notice.get("fixes") or [],
            "evidence": notice.get("evidence"), "persistent": bool(notice.get("persistent", False)), "group": notice.get("group") or code,
            "engine": notice.get("engine"), "seq": notice.get("seq"), "created_at": _iso(notice.get("created"))}


# ---- routes: start, list, snapshot, patch, delete ------------------------------------------------
def _hosted_restrictions(config: Dict[str, Any]) -> None:
    """The workstation's rules for a plan that has been reviewed; never a rewrite of the plan. These are not limits on the size of a job (a
    person approves each job, with what it will cost in front of them): they keep a plan from reading a path of the server, using the network or
    choosing a device the workstation does not have. Only the six engines this workstation runs, each once; no setting that names a program,
    a model folder or a file of the server; no alignment server; the one local GPU."""
    engines = config.get("engines") or []
    allowed = {"autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind", "cellgemma"}
    ids = [entry.get("engine_id") for entry in engines]
    if not ids or any(key not in allowed for key in ids) or len(set(ids)) != len(ids):
        raise LigandryError(422, "STATION_ENGINE", "Choose each workstation engine at most once.")
    forbidden = ("python", "relax_python", "msa_cache", "use_msa_server", "opencl_binary_path", "flexdist_ligand", "autobox_ligand", "flexres",
                 "all_devices", "model_dir", "baseline_file", "stub", "max_gpu_memory_gb")
    for entry in engines:
        key = entry["engine_id"]
        params = entry.get("params") or {}
        if (any(params.get(name) for name in forbidden) or params.get("msa") not in (None, "empty")
                or (key != "autodock-gpu" and params.get("device") not in (None, 0, "0", "cuda", "cuda:0"))):
            raise LigandryError(422, "STATION_LIMIT", "Select local inputs and the workstation's own GPU.")


@router.post("/runs/estimate", response_model=jobs_api.JobEstimate, responses=answers.errors(404, 409, 422))
def estimate_run(body: RunIn) -> Dict[str, Any]:
    """What starting this screen would take (time as a range with its evidence, the GPU and its memory, the processor, host memory, disk), without
    starting it. The body is the one `POST /api/runs` takes and it goes through the same gate: a plan that is stale, a Decision that is open or an
    engine that is not installed is refused here with the same answer, so a person finds out before submitting rather than after. On the hosted
    workstation the same estimate is shown to whoever approves the screen."""
    from .. import estimate_run as estimates
    passed = _through_gate(body)
    config, plan = passed["config"], passed["plan"]
    ligands = _launch_ligands(config)
    if os.environ.get("LIGANDRY_HOSTED") == "1":
        _hosted_restrictions(config)
    return estimates.screen(config, plan, len(ligands), body.name or config.get("name") or (plan or {}).get("name"))


@router.post("/runs", status_code=201, response_model=RunCreated)
def start_run(body: RunIn, request: Request = None) -> RunCreated:
    """Start a screen from a plan (`{plan_id}`), or from the legacy body; both pass the audit and Decision gate.
    409 `PLAN_STALE`, `DECISIONS_OPEN`, `RIGID_ACK_REQUIRED` or `ENGINE_UNHEALTHY` when the gate refuses (the fresh
    plan and diff, or the open decisions, ride along under `current`)."""
    _refuse_while_stopping(body.plan_id or "")                     # before any screen exists: a refused start leaves no row behind
    passed = _through_gate(body)
    config = passed["config"]
    plan = passed["plan"]
    name = body.name or config.get("name") or (plan or {}).get("name") or f"screen {int(time.time())}"
    config["name"] = name
    ligands = _launch_ligands(config)
    with LAUNCH_LOCK:
        # Placement is a gateway decision, never a setting supplied in a draft.
        config.pop("_hosted_placement", None)
        if os.environ.get("LIGANDRY_HOSTED") == "1":
            _hosted_restrictions(config)
            if request is not None and request.headers.get("x-ligandry-assignment"):
                config["_hosted_placement"] = request.headers["x-ligandry-assignment"]
        _refuse_a_plan_that_is_running(config.get("plan_id"))
        run_id = store().create_run(name, config, plan_id=config.get("plan_id"),
                                    plan_hash=(plan or {}).get("plan_hash") or config.get("plan_hash"), tags=body.tags,
                                    draft_id=(plan or {}).get("draft_id"), is_example=bool((plan or {}).get("is_example")),
                                    meta={"gate": passed["gate"], "decisions": {k: {"answers": v, "at": _iso(time.time())}
                                                                                 for k, v in body.decisions.items()},
                                          "target_name": _target_name(config, plan)})
        if body.notes:
            store().patch_run(run_id, notes=body.notes)
        record = _record_controls(_seal(plan, run_id, {**config, "decisions": body.decisions, "gate": passed["gate"]}), config)
        store().set_record(run_id, record, plan_id=config.get("plan_id"), plan_hash=record.get("plan_hash"))
        if plan is not None:
            _mark_draft_started(plan.get("draft_id"), run_id)
        _launch(run_id, config, passed["audits"], plan=plan, ligands=ligands)
    return RunCreated(id=run_id, status="running", plan_id=config.get("plan_id"), gate=passed["gate"],
                      record_url=f"/api/runs/{run_id}/record", events_url=f"/api/runs/{run_id}/events?v=2")


def _refuse_a_plan_that_is_running(plan_id: Optional[str]) -> None:
    """Under LAUNCH_LOCK: a plan that already has a screen in progress does not start a second one on the same engines and
    GPU (a double click, a second tab, a retry after a timeout). A plan whose screen ended starts again as it always did, and
    another plan is never affected."""
    if not plan_id:
        return
    for run_id in store().run_ids_for_plan(plan_id):
        if run_id in active():
            name = (store().get_run(run_id, with_names=False) or {}).get("name") or run_id
            raise LigandryError(409, "PLAN_STARTED", "This plan is already running as a screen.",
                                cause=f"The screen '{name}' was started from it and has not ended.",
                                effect="Nothing started: no second screen was made.", subject=Subject(kind="run", id=run_id),
                                fixes=[Fix(id="open", label="Open the running screen", kind="navigate", to=f"/screens/{run_id}")],
                                current={"run_id": run_id, "plan_id": plan_id})


def _target_name(config: Dict[str, Any], plan: Optional[Dict[str, Any]]) -> Optional[str]:
    """What the screen's protein was called when the screen started: the plan's input, else the target's own name. Stored in
    the run, so a later rename of the target does not rewrite what the screen used."""
    named = (((plan or {}).get("inputs") or {}).get("receptor") or {}).get("name")
    if named:
        return str(named)
    if config.get("target_id"):
        try:
            from .. import targets
            return targets.load(config["target_id"]).get("name")
        except Exception:                                           # noqa: BLE001  the target may be gone, or the package absent
            return None
    return None


def _mark_draft_started(draft_id: Optional[str], run_id: str) -> None:
    if not draft_id:
        return
    try:
        from ..plan.store import DraftStore
        drafts = DraftStore(data_dir())
        drafts.patch(draft_id, {"status": "started", "run_id": run_id}, None)
    except Exception:                                               # noqa: BLE001  the draft may be gone; the run is what counts
        pass


def _target_title(target_id: str, cache: Dict[str, Optional[str]]) -> Optional[str]:
    """The target's own name, read once per list: the receptor file of a screen is `original.pdbqt` or `cleaned.pdb`."""
    if target_id not in cache:
        try:
            from .. import targets
            cache[target_id] = targets.load(target_id).get("name")
        except Exception:                                           # noqa: BLE001  the target is gone, or the package absent
            cache[target_id] = None
    return cache[target_id]


def _run_row(r: Dict[str, Any], target_names: Optional[Dict[str, Optional[str]]] = None) -> Dict[str, Any]:
    meta = r.get("meta") or {}
    config = r.get("config") or {}
    finished = r.get("finished")
    # How long it worked (a monotonic clock, pauses and the days between sessions left out), for a screen that is not running
    duration = worked_seconds(r) if r["status"] in TERMINAL + ("interrupted",) else None
    target = None
    receptor_name = Path(config.get("receptor") or "").name
    if config.get("target_id"):
        name = (meta.get("target_name") or _target_title(config["target_id"], target_names if target_names is not None else {})
                or receptor_name or config["target_id"])
        target = {"id": config["target_id"], "name": name}
    elif config.get("receptor"):
        target = {"id": None, "name": receptor_name}
    counts = store().counts(r["id"])
    return {"id": r["id"], "name": r["name"], "status": r["status"], "stage": r.get("stage"), "paused": bool(r.get("paused")),
            "created": r.get("created"), "finished": finished, "created_at": _iso(r.get("created")), "finished_at": _iso(finished),
            "target": target, "molecules": int(meta.get("total") or len(config.get("ligands") or []) or 0),
            "engines": [e["engine_id"] for e in config.get("engines", []) if isinstance(e, dict)], "duration_s": duration,
            "flags": counts.get("failed", 0) + counts.get("skipped", 0), "record_hash": r.get("record_hash"),
            "is_example": bool(r.get("is_example")), "tags": r.get("tags") or [], "starred": bool(r.get("starred")),
            "plan_id": r.get("plan_id"), "counts": counts, "total": meta.get("total")}


@router.get("/runs", response_model=Union[List[RunRow], RunList])
def list_runs(status: Optional[str] = None, tag: Optional[str] = None, q: Optional[str] = None, starred: Optional[int] = None,
              sort: Optional[str] = Query(None, description="created | -created | name | -name | status (default -created)"),
              limit: Optional[int] = Query(None, ge=1, le=1000), cursor: Optional[str] = None) -> Union[List[Dict[str, Any]], Dict[str, Any]]:
    """Screens, newest first; filter by status, tag, star or text. Without `cursor` or `limit` the existing bare list
    (API_CONTRACT 8.2); with either, `Page<RunRow>` whose cursor is bound to the sort and filter (422 `E_CURSOR` otherwise)."""
    paged = cursor is not None or limit is not None
    rows = [r for r in store().list_runs(status=status, q=q, tag=tag, starred=bool(starred) if starred is not None else None)
            if not r.get("is_trust_check")]
    key = (sort or "-created").strip()
    reverse = key.startswith("-")
    field = key.lstrip("-")
    if field not in ("created", "name", "status", "finished"):
        raise LigandryError(422, "E_VALIDATION", f"Cannot sort screens by '{field}'.", cause="Use created, finished, name or status.")
    blank: Any = "" if field in ("name", "status") else 0.0
    rows.sort(key=lambda r: (r.get(field) is None, r.get(field) if r.get(field) is not None else blank), reverse=reverse)
    target_names: Dict[str, Optional[str]] = {}
    out = [_run_row(r, target_names) for r in rows]
    if not paged:
        return out
    view = f"sort={key};status={status or ''};tag={tag or ''};starred={starred or ''};q={q or ''}"
    offset = jobs_api.decode_cursor(cursor, view)
    limit = limit or 200
    page = out[offset: offset + limit]
    nxt = jobs_api.encode_cursor(offset + limit, view) if offset + limit < len(out) else None
    return {"rows": page, "runs": page, "total": len(out), "total_is_estimate": False, "next_cursor": nxt,
            "applied": {"sort": key, "filter": ";".join(f for f in (f"status={status}" if status else "", f"tag={tag}" if tag else "",
                                                                  "starred=1" if starred else "") if f), "q": q or ""}}


@router.get("/runs/{run_id}", response_model=RunOut)
def get_run_snapshot(run_id: str) -> Dict[str, Any]:
    """The snapshot the live page rebuilds from: per-engine state and counts, stage, paused, funnel, seeds, versions,
    host and GPU, `last_event_seq` and `epoch` (API_CONTRACT 8.3)."""
    return run_document(get_run(run_id))


@router.patch("/runs/{run_id}", response_model=RunOut)
def patch_run(run_id: str, body: RunPatch) -> Dict[str, Any]:
    get_run(run_id)
    store().patch_run(run_id, name=body.name, notes=body.notes, tags=body.tags, starred=body.starred)
    return run_document(get_run(run_id))


def _disk_usage(path: Path) -> tuple:
    files = total = 0
    if path.is_dir():
        for p in path.rglob("*"):
            if p.is_file():
                files += 1
                total += p.stat().st_size
    return files, total


@router.delete("/runs/{run_id}", response_model=DeleteOut)
def delete_run(run_id: str, preview: bool = Query(False, description="1: say what deleting would free, delete nothing"),
               confirm: Optional[bool] = Query(None, description="legacy: `confirm=0` is a preview")) -> DeleteOut:
    """`?preview=1` is the disk-usage preview (molecule sets and targets the screen used are kept); otherwise the
    screen, its results and its files are deleted. 409 `RUN_ACTIVE` while it runs."""
    run = get_run(run_id)
    if run_id in active():
        raise LigandryError(409, "RUN_ACTIVE", "This screen is running; stop it before deleting it.",
                            effect="Nothing was deleted.", subject=Subject(kind="run", id=run_id))
    files, size = _disk_usage(run_dir(run_id))
    n_results = len(store().results(run_id))
    config = run.get("config") or {}
    keeps = [k for k in ("the molecule set" if config.get("library_id") else "", "the target" if config.get("target_id") else "") if k]
    keeps.append("the map cache")
    if preview or confirm is False:
        return DeleteOut(ok=True, id=run_id, deleted=False, frees_bytes=size, freed_bytes=0, keeps=keeps, files=files, bytes=size,
                         results=n_results, message=f"Deleting frees {size:,} bytes in {files} files and removes {n_results} results. "
                                                    f"{', '.join(keeps).capitalize()} are kept.")
    shutil.rmtree(run_dir(run_id), ignore_errors=True)
    store().delete_run(run_id)
    forget(run_id)
    return DeleteOut(ok=True, id=run_id, deleted=True, frees_bytes=size, freed_bytes=size, keeps=keeps, files=files, bytes=size,
                     results=n_results, message="Deleted.")


# ---- routes: control ------------------------------------------------------------------------------
def _control_out(run_id: str, state: str, message: str, **extra: Any) -> ControlOut:
    run = get_run(run_id)
    return ControlOut(ok=True, state=state, status=run["status"], paused=bool(run.get("paused")), stage=run.get("stage"),
                      message=message, **extra)


def _active_campaign(run_id: str) -> Campaign:
    run = get_run(run_id)
    camp = campaign(run_id)
    # A campaign that wrote its terminal status is only cleaning up its thread: the screen is not running any more, and
    # a pause or stop that raced the cleanup must be refused, not answered as if it could still take effect.
    if camp is None or run["status"] in TERMINAL + ("interrupted",):
        raise LigandryError(409, "RUN_NOT_ACTIVE", "This screen is not running.", effect="Nothing was changed.",
                            subject=Subject(kind="run", id=run_id))
    return camp


@router.post("/runs/{run_id}/stop", response_model=ControlOut)
def stop_run(run_id: str, body: Optional[StopIn] = None) -> ControlOut:
    """Ends now. Finished batches are kept; of the batch in progress, the molecules whose output the engine finished
    are kept when the engine supports it and `keep_partial` is true (`stop_keeps_partial`), the rest are redone on resume."""
    camp = _active_campaign(run_id)
    answer = camp.stop(keep_partial=body.keep_partial if body is not None else True)
    # what the stop does, not what this request asked: a second stop keeps the first one's choice
    keeps = answer["keep_partial"] and any(getattr(REGISTRY.get(e.engine_id), "stop_keeps_partial", False) for e in camp.engines)
    discarding = answer.get("discarding")
    if discarding is None:
        what = "Nothing is in progress, so nothing is discarded."
    elif discarding.get("batch") is None:
        n = discarding["ligands"]
        what = (f"The molecule in progress is discarded and will be redone if you continue." if n == 1 else
                f"The {n} molecules in progress are discarded and will be redone if you continue.")
    elif keeps:
        what = "Finished molecules in the batch in progress are kept; the rest will be redone if you continue."
    else:
        what = "The batch in progress is discarded and will be redone if you continue."
    return _control_out(run_id, "stopping", f"Stopping. {what}", discarding=discarding, keep_partial=keeps)


@router.post("/runs/{run_id}/pause", response_model=ControlOut)
def pause_run(run_id: str) -> ControlOut:
    """Finish the molecule or batch in progress, then wait. The paused state is stored and visible in the snapshot."""
    camp = _active_campaign(run_id)
    if camp.stopping:
        return _control_out(run_id, "stopping", "Stopping: a screen that is ending cannot be paused.")
    answer = camp.pause()
    return _control_out(run_id, "pausing", f"Pausing. Waiting for {answer['waiting_for']}.", waiting_for=answer["waiting_for"],
                        eta_s=answer.get("eta_s"))


@router.post("/runs/{run_id}/resume", response_model=ControlOut)
def resume_run(run_id: str) -> ControlOut:
    camp = _active_campaign(run_id)
    if camp.stopping:
        return _control_out(run_id, "stopping", "Stopping: a screen that is ending cannot continue; restart it afterwards.")
    camp.resume()
    return _control_out(run_id, "running", "Continuing.")


@router.post("/runs/{run_id}/restart", status_code=202, response_model=RunCreated)
def restart_run(run_id: str) -> RunCreated:
    """Continue where it stopped, from the stored plan: finished and skipped molecules are not redone; the event
    epoch changes. 409 `RUN_ACTIVE` while it runs, 409 `PLAN_STALE` when the protein file is gone."""
    run = get_run(run_id)
    config = run["config"]
    if not config.get("engines"):
        raise LigandryError(422, "E_RUN_NO_CONFIG", "This screen has no stored configuration to restart from.")
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    plan = record.get("plan") if isinstance(record.get("plan"), dict) and record.get("plan", {}).get("plan_id") else None
    _launch(run_id, config, None, epoch_reason="restart", plan=plan)
    return RunCreated(id=run_id, status="running", plan_id=run.get("plan_id"), gate=(run.get("meta") or {}).get("gate") or {},
                      record_url=f"/api/runs/{run_id}/record", events_url=f"/api/runs/{run_id}/events?v=2")


# ---- routes: ledger, retry, log ----------------------------------------------------------------
def _action_for(row: Dict[str, Any]) -> str:
    code = row.get("code") or ""
    if row["status"] == "skipped":
        return "skipped_by_choice" if code == "SKIPPED_BY_CHOICE" else "skipped"
    if (row.get("flex") or {}).get("valid") is False:
        return "fix_and_retry"
    if code == "ADG-REFUSED":
        return "decide"
    if code == "PREP_FAILED":
        return "fix"
    return "retry"


def _fix_for(action: str, run_id: str, code: Optional[str], engine: Optional[str]) -> Dict[str, Any]:
    problems = f"/screens/{run_id}/problems"
    return {"retry": {"id": "retry", "label": "Retry", "kind": "retry"},
            "fix_and_retry": {"id": "fix_and_retry", "label": "Fix and retry", "kind": "navigate", "to": f"{problems}?code={code or ''}"},
            "decide": {"id": "decide", "label": "Decide", "kind": "navigate", "to": f"{problems}?code={code or ''}&engine={engine or ''}"},
            "fix": {"id": "fix", "label": "Fix the molecule", "kind": "navigate", "to": f"{problems}?code={code or ''}"},
            "skipped_by_choice": {"id": "skipped", "label": "Skipped by your choice", "kind": "navigate", "to": f"/screens/{run_id}/results"},
            "skipped": {"id": "skipped", "label": "Skipped", "kind": "navigate", "to": f"/screens/{run_id}/results"}}.get(
        action, {"id": "retry", "label": "Retry", "kind": "retry"})


def _ledger_rows(run: Dict[str, Any]) -> List[Dict[str, Any]]:
    rid = run["id"]
    meta = run.get("meta") or {}
    rows = []
    seen: Dict[str, set] = {}
    for r in store().results(rid):
        seen.setdefault(r["engine"], set()).add(r["ligand"])
        invalid = (r.get("flex") or {}).get("valid") is False
        if r["status"] == "done" and not invalid:
            continue
        flags = list((r.get("flex") or {}).get("flags", []))
        code = r.get("code") or ("ENGINE_DISAGREES" if invalid else None)
        message = r.get("error") if (not invalid or r.get("error")) else "the engine moved a different number of free bonds than Ligandry wrote"
        status = "invalid" if invalid else ("prep_failed" if code in ("PREP_FAILED", "AUDIT_MISSING") else r["status"])
        action = _action_for(r)
        rows.append({"ligand": r["ligand"], "engine": r["engine"], "status": status, "scope": "ligand", "code": code,
                     "message": message or status, "raw": r.get("raw") or (r.get("meta") or {}).get("raw"),
                     "flag": next((f for f in flags if f in ("ENGINE_DISAGREES", "FROZEN_MOVED", "OVER_LIMIT", "RIGID_BODY",
                                                             "SUPPLIED_FILE_UNAUDITED", "PREP_FAILED")), None),
                     "flags": flags, "retryable": status in ("failed", "invalid") and (not code or code in TRANSIENT_CODES or invalid),
                     "decision_id": "rigid_body_found" if code == "ADG-REFUSED" else None, "action": action})
    for name, eid in _unreached(run, lambda engine: seen.get(engine, set())):    # pairs the screen never reached are rows too (6.2)
        rows.append({"ligand": name, "engine": eid, "status": "not_attempted", "scope": "engine", "code": "NOT_ATTEMPTED",
                     "message": "not attempted: the screen ended before this molecule reached the engine", "raw": None,
                     "flag": None, "flags": [], "retryable": True, "decision_id": None, "action": "retry"})
    return rows


def _unreached(run: Dict[str, Any], seen_for: Callable[[str], set]) -> Any:
    """(molecule, engine) pairs a screen that ended (done, failed, stopped or interrupted) never reached: no result row and
    not skipped by choice. `seen_for(engine)` is the set of molecules that have a row for it. The Problems page lists these
    pairs and the run document counts them, so both read them here."""
    if run["status"] not in TERMINAL + ("interrupted",):
        return
    names = list(((run.get("meta") or {}).get("names") or {}).values())
    if not names:
        return
    for e in (run.get("config") or {}).get("engines", []):
        eid = e.get("engine_id") if isinstance(e, dict) else None
        if not eid:
            continue
        skipped = set((e.get("skip") or {}) if isinstance(e, dict) else {})
        seen = seen_for(eid)
        for name in names:
            if name in seen or name in skipped:
                continue
            yield name, eid


def _by_engine_funnel(run: Dict[str, Any], rows: List[Dict[str, Any]]) -> Dict[str, Dict[str, int]]:
    meta = run.get("meta") or {}
    funnel = meta.get("funnel") or {}
    total = int(meta.get("total") or 0)
    out = {}
    tallies = store().counts_by_engine(run["id"])
    engine_ids = [e["engine_id"] for e in (run.get("config") or {}).get("engines", []) if isinstance(e, dict)]
    for eid in engine_ids + [e for e in tallies if e not in engine_ids]:
        tally = tallies.get(eid, {"done": 0, "failed": 0, "skipped": 0})
        expected = int((meta.get("expected") or {}).get(eid, total) or 0)
        # what the run stored as expected is what the engine is to dock, the skipped molecules already left out (`_lane`): they are no attempt to count against it
        attempted = tally.get("done", 0) + tally.get("failed", 0) + (tally.get("skipped", 0) if eid not in (meta.get("expected") or {}) else 0)
        out[eid] = {"input": total, "prepared": int(funnel.get("prepared", 0) or 0), "prep_failed": int(funnel.get("prep_failed", 0) or 0),
                    "docked": tally.get("done", 0), "failed": tally.get("failed", 0), "skipped": tally.get("skipped", 0),
                    "not_attempted": max(0, expected - attempted)}
    return out


def ledger(run_id: str, status: Optional[str] = None, engine: Optional[str] = None, code: Optional[str] = None,
           q: Optional[str] = None, cursor: Optional[str] = None, limit: int = 200) -> Dict[str, Any]:
    run = get_run(run_id)
    meta = run.get("meta") or {}
    rows = _ledger_rows(run)
    groups: Dict[tuple, Dict[str, Any]] = {}
    for row in rows:
        reason = (row["message"] or "").split("\n")[0][:160]
        key = (row["code"], row["engine"], reason)
        g = groups.setdefault(key, {"code": row["code"], "title": GROUP_TITLES.get(row["code"] or "", reason or row["status"]),
                                     "engine": row["engine"], "count": 0, "raw": row.get("raw") or (reason if row["code"] == "ADG-REFUSED" else None),
                                     "action": _fix_for(row["action"], run_id, row["code"], row["engine"]),
                                     "ligands_url": f"/api/runs/{run_id}/ledger?code={row['code'] or ''}&engine={row['engine']}",
                                     "reason": reason or row["status"], "ligands": []})
        g["count"] += 1
        g["ligands"].append(row["ligand"])
    selected = [r for r in rows if (not status or r["status"] == status) and (not engine or r["engine"] == engine)
                and (not code or r["code"] == code) and (not q or q.lower() in r["ligand"].lower() or q.lower() in (r["message"] or "").lower())]
    view = f"status={status or ''};engine={engine or ''};code={code or ''};q={q or ''}"
    offset = jobs_api.decode_cursor(cursor, view)
    page = selected[offset: offset + limit]
    funnel = {k: int((meta.get("funnel") or {}).get(k, 0) or 0) for k in FUNNEL_KEYS}
    counts = {**funnel, "by_engine": _by_engine_funnel(run, rows), "input": funnel["input"] or int(meta.get("total") or 0),
              "per_engine": store().counts_by_engine(run_id), "problems": len(rows), "funnel": funnel}
    return {"counts": counts, "groups": sorted(groups.values(), key=lambda g: -g["count"]),
            "rows": {"rows": page, "next_cursor": jobs_api.encode_cursor(offset + limit, view) if offset + limit < len(selected) else None,
                     "total": len(selected), "total_is_estimate": False,
                     "applied": {"sort": "", "filter": ";".join(f for f in (f"status={status}" if status else "", f"engine={engine}" if engine else "",
                                                                          f"code={code}" if code else "") if f), "q": q or ""}},
            "total_rows": len(rows)}


@router.get("/runs/{run_id}/ledger", response_model=LedgerOut)
def run_ledger(run_id: str, status: Optional[str] = None, engine: Optional[str] = None, code: Optional[str] = None,
               q: Optional[str] = None, group: Optional[int] = None, cursor: Optional[str] = None,
               limit: int = Query(200, ge=1, le=1000)) -> Dict[str, Any]:
    """The Problems page (API_CONTRACT 8.7): every molecule-engine pair that did not produce a valid score, grouped
    by reason with the engine's own message kept, plus the pairs the screen never reached. No failure is a count only."""
    return ledger(run_id, status=status, engine=engine, code=code, q=q, cursor=cursor, limit=limit)


@router.post("/runs/{run_id}/retry", status_code=202, response_model=RetryOut)
def retry(run_id: str, body: RetryIn) -> RetryOut:
    """Forget the listed failures and continue the screen from its stored plan (only the forgotten pairs are redone)."""
    run = get_run(run_id)
    if run_id in active():
        raise LigandryError(409, "RUN_ACTIVE", "This screen is running; retry after it ends.", effect="Nothing was changed.",
                            subject=Subject(kind="run", id=run_id))
    items = body.items
    listed: set = set()
    group_code: Optional[str] = None
    all_retryable = body.all_failed
    if isinstance(items, dict):
        group_code = items.get("group")
        all_retryable = all_retryable or bool(items.get("all_retryable"))
    elif isinstance(items, list):
        listed = {(i.get("ligand"), i.get("engine")) for i in items if isinstance(i, dict)}
    pairs = []
    ledger_rows = _ledger_rows(run)
    for r in ledger_rows:
        wanted = ((r["ligand"], r["engine"]) in listed or (group_code and r["code"] == group_code)
                  or (all_retryable and r["retryable"]) or (body.codes and r.get("code") in body.codes))
        if wanted and r["status"] != "not_attempted":
            pairs.append((r["ligand"], r["engine"]))
    wants_restart = bool(pairs) or (all_retryable and any(r["status"] == "not_attempted" for r in ledger_rows))
    n = 0
    if wants_restart:
        def forget_the_failures() -> None:
            # Only once the launch is accepted: a retry that is refused (the protein file is gone, the screen started
            # meanwhile) must leave the failures, and their diagnosis, where they were.
            nonlocal n
            n = store().delete_results(run_id, pairs)
            store().update_meta(run_id, retry={"at": _iso(time.time()), "pairs": n, "re_prepare": body.re_prepare})

        _launch(run_id, run["config"], None, epoch_reason="retry", before_start=forget_the_failures)
    return RetryOut(id=run_id, retrying=n, retried=n, launched=wants_restart,
                    message=f"{n} molecule-engine pair(s) will be redone." if n else ("Continuing the molecules that were never attempted." if wants_restart else "Nothing to retry."))


@router.get("/runs/{run_id}/log", response_model=None,
            responses={200: {"model": LogOut, "content": {"text/plain": {}}}})
def run_log(run_id: str, offset: Optional[int] = Query(None, ge=0, description="line offset; default: the last `limit` lines"),
            start: Optional[int] = Query(None, ge=0, description="legacy name of `offset`"), limit: int = Query(500, ge=1, le=5000),
            engine: Optional[str] = None, ligand: Optional[str] = None, q: Optional[str] = None,
            stream: Optional[str] = Query(None, pattern="^(stdout|stderr|prep|all)$"), download: int = 0):
    """The persisted log (API_CONTRACT 8.8), by offset range and filter. `ligand` matches the molecule's original or
    safe name; `download=1` answers the filtered lines as a text attachment."""
    run = get_run(run_id)
    log = log_for(run_id)
    total = len(log)
    begin = start if start is not None else (offset if offset is not None else max(0, total - limit))
    tags = None
    if ligand is not None:
        names = (run.get("meta") or {}).get("names") or {}
        tags = {ligand} | {safe for safe, original in names.items() if original == ligand} | {names.get(ligand, ligand)}
    wanted_stream = None if stream in (None, "all") else stream
    if download:
        lines = [rec.get("line", "") for rec in log.read(start=0, limit=max(total, 1), engine=engine, ligand=tags, q=q, stream=wanted_stream)[0]]
        return PlainTextResponse("\n".join(lines) + ("\n" if lines else ""),
                                 headers={"Content-Disposition": f'attachment; filename="ligandry_{run_id}_log.txt"'})
    records, nxt, total = log.read(start=begin, limit=limit, engine=engine, ligand=tags, q=q, stream=wanted_stream)
    lines = [{"n": rec["offset"], "ts": _iso(rec.get("ts")), "engine": rec.get("engine", ""), "ligand": rec.get("ligand"),
              "stream": rec.get("stream", "stdout"), "text": rec.get("line", ""), "offset": rec["offset"], "line": rec.get("line", "")}
             for rec in records]
    return {"lines": lines, "offset": begin, "next_offset": nxt if nxt < total else None, "total": total, "next": nxt, "start": begin}


# ---- routes: follow-up and duplicate -----------------------------------------------------------
def _draft_from(run: Dict[str, Any], name: str, changes: List[str], engines: Optional[List[Dict[str, Any]]] = None,
                ligands: Optional[List[str]] = None, replicates: int = 1, kind: str = "duplicate") -> Dict[str, Any]:
    """A draft in the shape of B3's `Draft` (plan/models.py), prefilled from the stored plan (UX_SPEC 6.9, FX-11)."""
    config = dict(run.get("config") or {})
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    engines = engines if engines is not None else config.get("engines", [])
    draft_engines = []
    for e in engines:
        params = dict(e.get("params") or {})
        seed = params.pop("seed", None)
        seeds = list(e.get("seeds") or ([seed] if seed is not None else []))
        draft_engines.append({"id": e.get("engine_id") or e.get("id"), "use": True, "preset": e.get("preset") or e.get("effort") or "custom",
                              "params": params, "workers": e.get("workers"), "batch_size": e.get("batch_size"),
                              "timeout_s": e.get("timeout"), "seeds": seeds, "replicates": replicates if replicates in (1, 3, 5) else 1})
    from .drafts import draft_flexibility
    # An exact repeat preserves the scientific choices of the parent plan.
    from ..plan.store import NotFound, PlanStore
    repeat = {}
    if kind == "duplicate" and run.get("plan_id"):
        try:
            repeat = PlanStore(data_dir()).draft(run["plan_id"]) or {}
        except NotFound:
            pass  # Legacy screens may not have an archived draft.
    if repeat.get("engines"):
        effective = {entry["id"]: entry for entry in draft_engines}
        draft_engines = [{**entry, "seeds": effective.get(entry["id"], {}).get("seeds") or entry.get("seeds") or []}
                         for entry in repeat["engines"]]
    box = config.get("box")
    inline = [l for l in config.get("ligands", []) if isinstance(l, dict) and (not ligands or l.get("name") in set(ligands))]
    return {"name": name, "derived_from": {"kind": kind, "run_id": run["id"], "plan_id": run.get("plan_id"), "changes": changes},
            "target": repeat.get("target") or {"receptor_id": config.get("target_id"), "path": None, "ph": config.get("ph", 7.4)},
            "pocket": repeat.get("pocket") or {"box": box, "spacing": config.get("grid_spacing", 0.375)},
            "molecules": repeat.get("molecules") or {"library_id": config.get("library_id"), "ligands": inline,
                          "selection": {"names": ligands} if ligands else None, "controls": config.get("controls", [])},
            "engines": draft_engines,
            "flexibility": repeat.get("flexibility") or draft_flexibility(config.get("flexibility") or record.get("flexibility") or {}),
            "decisions": repeat.get("decisions") or {}, "acks": repeat.get("acks") or [],
            "seeds_of_origin": (run.get("meta") or {}).get("seeds", {}), "from_run": run["id"],
            "receptor": redact(config.get("receptor")), "changes": changes}


def _apply_patches(doc: Dict[str, Any], patches: List[Dict[str, Any]]) -> Dict[str, Any]:
    """RFC 6902 `add`, `replace`, `remove` on a plain document (list indexes and `-` understood)."""
    out = json.loads(json.dumps(doc, default=str))
    for patch in patches:
        op, path = patch.get("op"), patch.get("path", "")
        if op not in ("add", "replace", "remove") or not path.startswith("/"):
            raise LigandryError(422, "E_VALIDATION", "Each change needs `op` (add, replace, remove) and a `path` starting with /.")
        parts = [p.replace("~1", "/").replace("~0", "~") for p in path[1:].split("/")]
        target: Any = out
        for part in parts[:-1]:
            if isinstance(target, list):
                target = target[int(part)]
            else:
                target = target.setdefault(part, {})
        last = parts[-1]
        if isinstance(target, list):
            index = len(target) if last == "-" else int(last)
            if op == "remove":
                del target[index]
            elif op == "add":
                target.insert(index, patch.get("value"))
            else:
                target[index] = patch.get("value")
        elif op == "remove":
            target.pop(last, None)
        else:
            target[last] = patch.get("value")
    return out


def _store_draft(draft: Dict[str, Any]) -> tuple:
    try:
        from ..plan.store import DraftStore
    except ImportError:
        return None, None
    from .drafts import DUPLICATE_RESPONSE_FIELDS
    try:
        editable = {key: value for key, value in draft.items() if key not in DUPLICATE_RESPONSE_FIELDS}
        doc, etag = DraftStore(data_dir()).create(editable)
    except OSError:
        return None, None
    return doc.get("id"), etag


def _selection(run_id: str, body: FollowupIn) -> List[str]:
    sel = body.selection
    names = list(sel.names) if sel and sel.names else list(body.ligands)
    table = results_api.table_for(run_id)
    if names:
        known = {r["ligand"] for r in table.rows}
        unknown = [n for n in names if n not in known]
        if unknown:
            raise LigandryError(422, "E_VALIDATION", "Some selected molecules are not in this screen.",
                                cause=f"Unknown: {', '.join(unknown[:10])}.", effect="No draft was made.", severity="invalid")
        return names
    top = (sel.top if sel else None) or body.top
    if sel and sel.kind == "query" and (sel.filter or sel.q):
        rows = table.filter(table.rows, [c for c in (sel.filter or "").split(";") if c.strip()], sel.q)
        rows = table.sort(rows, None)
        names = [r["ligand"] for r in rows]
        return names[:top] if top else names
    if top:
        return table.ranked_names[:top]
    return [r["ligand"] for r in table.rows]


@router.post("/runs/{run_id}/duplicate", status_code=201, response_model=DraftOut)
def duplicate(run_id: str, body: Optional[DuplicateIn] = None) -> DraftOut:
    """A draft prefilled from the stored plan (`Duplicate with changes`, API_CONTRACT 8.5): flexibility settings are
    editable again there (FX-11); `changes` are RFC 6902 patches applied before the draft is stored."""
    run = get_run(run_id)
    body = body or DuplicateIn()
    draft = _draft_from(run, body.name or f"{run['name']} (copy)", ["duplicated from the stored plan"])
    if body.changes:
        draft = _apply_patches(draft, body.changes)
        draft["derived_from"]["changes"] = draft["derived_from"].get("changes", []) + [f"{p.get('op')} {p.get('path')}" for p in body.changes]
    draft_id, etag = _store_draft(draft)
    return DraftOut(draft_id=draft_id, stored=draft_id is not None, draft={**draft, "id": draft_id}, etag=etag,
                    message="Draft stored." if draft_id else "The draft store is not available; the prefilled draft is returned inline.")


@router.post("/runs/{run_id}/followup", status_code=201, response_model=DraftOut)
def followup(run_id: str, body: FollowupIn) -> DraftOut:
    """Follow-up drafts of UX_SPEC 6.9: re-dock with Max accuracy, repeat with 3 seeds, re-score with GNINA refinement,
    check in Boltz-2, or save the selection as a molecule set."""
    run = get_run(run_id)
    action = _FOLLOWUP_ALIASES.get(body.action, body.action)
    names = _selection(run_id, body)
    if not names:
        raise LigandryError(422, "E_EMPTY_SELECTION", "The selection is empty.", effect="No draft was made.")
    config = run.get("config") or {}
    engines = [dict(e) for e in config.get("engines", [])]
    changes: List[str] = [f"{len(names)} molecules selected"]
    replicates = 1
    if action == "save_molecule_set":
        library_id = _save_set(run, names, body.name or f"{run['name']}: {len(names)} selected")
        return DraftOut(draft_id=None, stored=False, draft={"library_id": library_id, "ligands": names},
                        library_id=library_id, message=f"Saved {len(names)} molecules as a molecule set.")
    if action == "redock_max_accuracy":
        for e in engines:
            e["effort"] = "max_accuracy"
            e["params"] = _preset_values(e["engine_id"], "max_accuracy", e.get("params") or {})
        changes.append("effort: Max accuracy")
    elif action == "repeat_3_seeds":
        replicates = body.replicates
        changes.append(f"replicates: {replicates} seeds")
    elif action == "rescore_gnina_refinement":
        gn = next((e for e in engines if e["engine_id"] == "gnina"), None)
        if gn is None:
            gn = {"engine_id": "gnina", "params": {}}
            engines.append(gn)
        gn["params"] = {**gn.get("params", {}), "cnn_scoring": "refinement"}
        changes.append("GNINA re-scoring with CNN refinement (slow mode) for the selection only")
    elif action == "check_boltz2":
        if not any(e["engine_id"] == "boltz2" for e in engines):
            engines.append({"engine_id": "boltz2", "params": {}})
        changes.append("Boltz-2 added: chain and alignment decisions are still open")
    elif action == "duplicate":
        changes.append("duplicated")
    draft = _draft_from(run, body.name or f"{run['name']}: {action.replace('_', ' ')}", changes, engines, names, replicates, kind="followup")
    draft_id, etag = _store_draft(draft)
    return DraftOut(draft_id=draft_id, stored=draft_id is not None, draft={**draft, "id": draft_id}, etag=etag,
                    message="Draft stored." if draft_id else "The draft store is not available; the prefilled draft is returned inline.")


def _preset_values(engine_id: str, preset_id: str, current: Dict[str, Any]) -> Dict[str, Any]:
    """The engine description's preset values when the engines package provides them; otherwise the name is recorded."""
    try:
        from ..engines.presets import expand
        values = expand(engine_id, preset_id)
    except Exception:                                                 # noqa: BLE001  no presets for this engine
        return {**current, "effort": preset_id}
    merged = {**current}
    merged.update(values.get("values", values) if isinstance(values, dict) else {})
    return merged


def _save_set(run: Dict[str, Any], names: List[str], name: str) -> str:
    from ..library import Library
    from .libraries import _new_dir, save_library
    config = run.get("config") or {}
    ligands = _ligands_of(_stored_body(config, run["id"]))
    chosen = [l for l in ligands if l.name in set(names)]
    lib = Library(ligands=chosen, formats=["selection"])
    lib.meta = {l.name: {"format": "selection", "is_3d": None} for l in chosen}
    directory = _new_dir()
    for lig in chosen:                                                 # structure files travel with the set
        for fmt, path in list(lig.files.items()):
            if Path(path).is_file():
                dest = directory / "staged" / Path(path).name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, dest)
                lig.files[fmt] = dest
    return save_library(lib, name, directory)


# ---- routes: the event stream -----------------------------------------------------------------
V1_TYPES = {"run.started": "run_started", "run.finished": "run_finished", "engine.started": "engine_started",
            "engine.finished": "engine_finished", "engine.progress": "progress", "run.paused": "paused", "run.resumed": "resumed",
            "prep.started": "prep_started", "prep.finished": "prep_finished"}


def _as_v1(event: Dict[str, Any]) -> Dict[str, Any]:
    """The v1 stream keeps today's type names (API_CONTRACT 1.6, 1.8: v1 is the default until M3 ends; `?v=2` gives the
    dotted names the interface reads). Types that v1 never had pass through unchanged."""
    legacy = V1_TYPES.get(event.get("type"))
    return {**event, "type": legacy} if legacy else event


def _synthetic(run_id: str, type_: str, epoch: int, seq: int, **payload: Any) -> Dict[str, Any]:
    return {"seq": seq, "epoch": epoch, "ts": time.time(), "scope": "run", "v": 1, "type": type_, "run_id": run_id, **payload}


@router.get("/runs/{run_id}/events", response_class=StreamingResponse,
            responses={200: {"model": RunEvent, "content": {"text/event-stream": {}},
                             "description": "Server-sent events. v1 (default until M3): `id: <seq>`, default `message` events, "
                                            "legacy type names. v2 (`?v=2`): `id: <epoch>.<seq>`, `event:` names the type, the "
                                            "dotted names of API_CONTRACT 11.2, ISO timestamps, a replay from the journal after a "
                                            "server restart. Resume with `Last-Event-ID` or `?after=&epoch=`; `reset {as_of}` when "
                                            "the position was evicted or the epoch changed; `: keepalive` every 15 s; `run.finished` "
                                            "then `end` close the stream; a request at or past the last event ends at once."}})
async def run_events(run_id: str, after: Optional[int] = Query(None, ge=-1), epoch: Optional[int] = Query(None),
                     last_event_id: Optional[str] = Header(None),
                     v: int = Query(1, ge=1, le=2, description="1 (default until M3): legacy type names; 2: dotted names")) -> StreamingResponse:
    run = get_run(run_id)

    def frame(event: Dict[str, Any], kept: bool = True) -> str:
        return frame_v2(event, kept) if v == 2 else frame_v1(_as_v1(event), kept)

    async def gen():
        client_epoch, position = parse_position(last_event_id)
        if after is not None:
            position, client_epoch = after, epoch
        seq = position + 1 if position is not None else 0
        buffer = events_for(run_id)
        if buffer is None:                                           # nothing in memory: replay the journal (v2) or end (v1)
            replay = journal_for(run_id).read() if v == 2 else []
            ep = int(replay[0]["epoch"]) if replay else int(run.get("epoch") or 0)
            if replay and client_epoch is not None and client_epoch != ep:
                seq = 0
                yield frame(_synthetic(run_id, "reset", ep, 0, as_of=0), kept=False)
            for event in replay:
                if event["seq"] >= seq:
                    yield frame(event)
                    seq = event["seq"] + 1
            yield frame(_synthetic(run_id, "end", ep, max(seq, 0),
                                   reason=None if replay else "no event buffer for this screen in this server process"), kept=False)
            return
        ep = buffer.epoch
        if client_epoch is not None and client_epoch != ep:
            seq = buffer.first_available
            yield frame(_synthetic(run_id, "reset", ep, seq, as_of=seq), kept=False)
        elif buffer.evicted(seq):
            seq = buffer.first_available
            yield frame(_synthetic(run_id, "reset", ep, seq, as_of=seq), kept=False)
        if buffer.terminal_seq is not None and seq > buffer.terminal_seq:     # the hang fix: nothing is left to send
            yield frame(_synthetic(run_id, "end", ep, seq), kept=False)
            return
        last_sent = time.monotonic()
        while True:
            items, seq = buffer.since(seq)
            for event in items:
                yield frame(event)
                last_sent = time.monotonic()
                if event["type"] == "run.finished":
                    if v == 2:                                           # v1 ends the way it always did: the response closes
                        yield frame(_synthetic(run_id, "end", ep, seq), kept=False)
                    return
            if not items and buffer.terminal_seq is not None:
                yield frame(_synthetic(run_id, "end", ep, seq), kept=False)
                return
            if not items and run_id not in active() and buffer.terminal_seq is None:
                current = store().get_run(run_id) or {}
                if current.get("status") in TERMINAL + ("interrupted",):
                    yield frame(_synthetic(run_id, "end", ep, seq), kept=False)
                    return
            if time.monotonic() - last_sent >= KEEPALIVE_S:
                yield ": keepalive\n\n"
                last_sent = time.monotonic()
            await asyncio.sleep(POLL_S)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---- compare (API_CONTRACT 8.14) ------------------------------------------------------------------
class CompareOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    a: Dict[str, Any]
    b: Dict[str, Any]
    mode: str
    plan_diff: Dict[str, Any]
    comparable: Dict[str, Any]
    replicates: bool
    rows: Dict[str, Any]
    summary: Dict[str, Any]
    movers: List[Dict[str, Any]]


def _config_facts(run: Dict[str, Any]) -> Dict[str, Any]:
    config = run.get("config") or {}
    meta = run.get("meta") or {}
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    inputs = record.get("inputs") or {}
    receptor = inputs.get("receptor") if isinstance(inputs.get("receptor"), dict) else None
    engines = {e["engine_id"]: {k: v for k, v in e.items() if k in ("params", "workers", "batch_size", "timeout")}
               for e in config.get("engines", []) if isinstance(e, dict)}
    for e in engines.values():
        e["params"] = {k: v for k, v in (e.get("params") or {}).items() if k != "seed"}
    return {"protein": {"name": Path(config.get("receptor") or "").name, "sha256": (receptor or {}).get("sha256") or inputs.get("receptor_sha256")},
            "box": config.get("box"), "spacing": config.get("grid_spacing"), "ph": config.get("ph"),
            "engines": engines, "flexibility": config.get("flexibility") or {}, "library": config.get("library_id"),
            "seeds": {k: (v or {}).get("value") for k, v in (meta.get("seeds") or {}).items()},
            "versions": {k: v for k, v in (meta.get("versions") or {}).items() if k != "tools"}}


def _plan_diff(fa: Dict[str, Any], fb: Dict[str, Any]) -> Dict[str, Any]:
    changes = []

    def add(path: str, label: str, before: Any, after: Any, text: str) -> None:
        if before != after:
            changes.append({"path": path, "label": label, "before": before, "after": after, "text": text})

    add("/target", "Protein", fa["protein"], fb["protein"], f"Protein: {fa['protein']['name'] or '?'} versus {fb['protein']['name'] or '?'}")
    box_a, box_b = fa["box"], fb["box"]
    add("/pocket/box", "Box", box_a, box_b, "Box: " + " versus ".join(
        (" × ".join(f"{s:g}" for s in (b or {}).get("size", [])) + " Å") if b else "blind" for b in (box_a, box_b)))
    add("/pocket/spacing", "Grid spacing", fa["spacing"], fb["spacing"], f"Grid spacing: {fa['spacing']} to {fb['spacing']} Å")
    for eid in sorted(set(fa["engines"]) | set(fb["engines"])):
        if eid not in fa["engines"]:
            changes.append({"path": f"/engines/{eid}", "label": "Engine added", "before": None, "after": eid, "text": f"+{eid}"})
        elif eid not in fb["engines"]:
            changes.append({"path": f"/engines/{eid}", "label": "Engine removed", "before": eid, "after": None, "text": f"−{eid}"})
        else:
            pa, pb = fa["engines"][eid].get("params", {}), fb["engines"][eid].get("params", {})
            for key in sorted(set(pa) | set(pb)):
                add(f"/engines/{eid}/params/{key}", f"{eid} {key}", pa.get(key), pb.get(key), f"{eid} {key}: {pa.get(key)} to {pb.get(key)}")
    for eid in sorted(set(fa["seeds"]) | set(fb["seeds"])):
        add(f"/engines/{eid}/seed", f"{eid} seed", fa["seeds"].get(eid), fb["seeds"].get(eid), f"{eid} seed {fa['seeds'].get(eid)} to {fb['seeds'].get(eid)}")
    add("/flexibility", "Flexibility", fa["flexibility"], fb["flexibility"], "Flexibility settings differ")
    add("/molecules", "Molecule set", fa["library"], fb["library"], "Different molecule sets")
    return {"changes": changes, "comparable": bool(fa["library"] and fa["library"] == fb["library"]) or not changes}


def _scores_of(table: results_api.shaped.ResultsTable, engine: Optional[str]) -> Dict[str, Dict[str, Any]]:
    eng = engine or table.main_engine or ""
    direction = table.metrics.get(eng, {}).get("direction", "lower_better")
    for row in table.rows:
        cell = row["engines"].get(eng)
        if cell and cell.get("direction"):
            direction = cell["direction"]
            break
    scored: List[Tuple[str, float]] = []
    raw_cells: Dict[str, Tuple[Dict[str, Any], Optional[float]]] = {}
    for row in table.rows:
        cell = row["engines"].get(eng)
        if cell is None:
            continue
        val = cell["score_value"] if (cell.get("flex") or {}).get("valid", True) else None
        if val is not None and isinstance(val, (int, float)) and math.isfinite(val):
            scored.append((row["ligand"], float(val)))
            raw_cells[row["ligand"]] = (cell, float(val))
        else:
            raw_cells[row["ligand"]] = (cell, None)
    scored.sort(key=lambda item: (item[1] if direction == "lower_better" else -item[1], item[0]))
    rank_by_name = {name: idx for idx, (name, _) in enumerate(scored, 1)}
    return {
        name: {
            "figure": cell["score"],
            "value": val,
            "rank": rank_by_name.get(name),
            "pose_id": cell.get("pose_id"),
        }
        for name, (cell, val) in raw_cells.items()
    }


def _classify_selectivity(
    rank_a: Optional[int],
    rank_b: Optional[int],
    n_a: int,
    n_b: int,
) -> Tuple[Optional[float], Optional[float], str]:
    pct_a = round(100.0 * (1.0 - (rank_a - 1) / max(1, n_a - 1)), 1) if (rank_a is not None and n_a >= 1) else None
    pct_b = round(100.0 * (1.0 - (rank_b - 1) / max(1, n_b - 1)), 1) if (rank_b is not None and n_b >= 1) else None
    if rank_a is None and rank_b is not None:
        return pct_a, pct_b, "selective_b"
    if rank_b is None and rank_a is not None:
        return pct_a, pct_b, "selective_a"
    if pct_a is None or pct_b is None or rank_a is None or rank_b is None:
        return pct_a, pct_b, "neutral"
    min_n = max(1, min(n_a, n_b))
    shift_cutoff = max(2, int(math.ceil(0.20 * min_n)))
    top_cutoff_a = min(20, max(1, int(math.ceil(0.25 * n_a))))
    top_cutoff_b = min(20, max(1, int(math.ceil(0.25 * n_b))))
    if (pct_a - pct_b >= 25.0) and (rank_b - rank_a >= shift_cutoff):
        return pct_a, pct_b, "selective_a"
    if (pct_b - pct_a >= 25.0) and (rank_a - rank_b >= shift_cutoff):
        return pct_a, pct_b, "selective_b"
    if rank_a <= top_cutoff_a and rank_b <= top_cutoff_b:
        return pct_a, pct_b, "shared_top"
    return pct_a, pct_b, "neutral"


@router.get("/compare", response_model=CompareOut)
def compare(a: str = Query(..., description="run id"), b: str = Query(..., description="run id"),
            mode: str = Query("screens", pattern="^(screens|engines|poses|replicates|molecules)$"),
            x: Optional[str] = None, y: Optional[str] = None, ligands: Optional[str] = None,
            cursor: Optional[str] = None, limit: int = Query(200, ge=1, le=1000)) -> Dict[str, Any]:
    """Two screens (or two engines of one screen): the Plan diff in words, the comparability gate, the per-molecule
    table, a summary (Spearman, Kendall tau, top-20 overlap/Jaccard, selectivity counts) and the biggest movers (UX_SPEC 6.7)."""
    if a == b and mode not in ("engines", "poses", "molecules", "replicates"):
        raise LigandryError(422, "E_VALIDATION", "Compare needs two different screens.", cause="`a` and `b` are the same id.")
    run_a, run_b = get_run(a), get_run(b)
    table_a, table_b = results_api.table_for(a), results_api.table_for(b)
    engine_x = x or table_a.main_engine
    engine_y = y or (table_b.main_engine if a != b else next((e for e in table_a.engines if e != engine_x), engine_x))
    if mode == "engines" and (engine_x not in table_a.engines or engine_y not in table_b.engines):
        raise LigandryError(422, "E_VALIDATION", "Unknown engine for this comparison.", cause=f"Engines: {', '.join(table_a.engines)}.")
    fa, fb = _config_facts(run_a), _config_facts(run_b)
    diff = _plan_diff(fa, fb)
    shared = sorted(set(fa["versions"]) & set(fb["versions"]))
    comparable = {"protein": bool(fa["protein"]["sha256"]) and fa["protein"]["sha256"] == fb["protein"]["sha256"],
                  "box": fa["box"] == fb["box"] and fa["spacing"] == fb["spacing"],
                  "flexibility": fa["flexibility"] == fb["flexibility"],
                  "engine_versions": all(fa["versions"][e] == fb["versions"][e] for e in shared) if shared else a == b,
                  "seeds": fa["seeds"] == fb["seeds"]}
    verdict = "scores" if comparable["protein"] and comparable["box"] and comparable["flexibility"] and (mode != "engines") else "ranks_only"
    if mode == "engines":
        banner = "Two engines score on different scales: showing ranks only."
    elif engine_x == engine_y == "boltz2" and table_a.metrics[engine_x] != table_b.metrics[engine_y]:
        verdict = "ranks_only"
        banner = "The two Boltz-2 runs report different quantities. Only ranks can be compared."
    elif verdict == "scores":
        banner = None
    else:
        banner = "Different search regions or flexibility settings: scores are not comparable. Showing ranks only."
    comparable.update({"verdict": verdict, "banner": banner})
    same_plan = not [c for c in diff["changes"] if not c["path"].endswith("/seed")] and fa["library"] == fb["library"]
    replicates = bool(same_plan and a != b and fa["seeds"] != fb["seeds"])
    sa, sb = _scores_of(table_a, engine_x), _scores_of(table_b, engine_y)
    n_ranked_a = sum(1 for v in sa.values() if v["rank"] is not None)
    n_ranked_b = sum(1 for v in sb.values() if v["rank"] is not None)
    wanted = {n.strip() for n in ligands.split(",") if n.strip()} if ligands else None
    names = sorted((set(sa) | set(sb)) if wanted is None else ((set(sa) | set(sb)) & wanted))
    rows = []
    for name in names:
        ra, rb = sa.get(name), sb.get(name)
        va, vb = (ra or {}).get("value"), (rb or {}).get("value")
        unit = table_a.metrics.get(engine_x or "", {}).get("unit")
        rank_a, rank_b = (ra or {}).get("rank"), (rb or {}).get("rank")
        pct_a, pct_b, sel_class = _classify_selectivity(rank_a, rank_b, n_ranked_a, n_ranked_b)
        rows.append({"ligand": name,
                     "score_a": ra["figure"] if ra else results_api.shaped.missing("not in screen A", basis="compare"),
                     "score_b": rb["figure"] if rb else results_api.shaped.missing("not in screen B", basis="compare"),
                     "delta": (results_api.shaped.figure(round(vb - va, 3), "derived:compare", unit=unit) if (va is not None and vb is not None and verdict == "scores")
                               else None),
                     "rank_a": rank_a, "rank_b": rank_b,
                     # B minus A, as the page's "Δ Rank (B − A)" column says: positive means the molecule ranks lower (a larger number) in B
                     "rank_change": (rank_b - rank_a) if rank_a is not None and rank_b is not None else None,
                     "percentile_a": pct_a, "percentile_b": pct_b,
                     "selectivity_class": sel_class,
                     "pose_a": (ra or {}).get("pose_id"), "pose_b": (rb or {}).get("pose_id")})
    rows.sort(key=lambda r: (r["rank_a"] is None, r["rank_a"] or 0))
    view = f"a={a};b={b};mode={mode};x={engine_x};y={engine_y};ligands={ligands or ''}"
    offset = jobs_api.decode_cursor(cursor, view)
    page = rows[offset: offset + limit]
    common = [n for n in names if sa.get(n, {}).get("value") is not None and sb.get(n, {}).get("value") is not None]
    dir_x = table_a.metrics.get(engine_x or "", {}).get("direction", "lower_better")
    dir_y = table_b.metrics.get(engine_y or "", {}).get("direction", "lower_better")
    xs_common = [sa[n]["value"] for n in common]
    ys_common = [sb[n]["value"] for n in common]
    rho = results_api.shaped.spearman(xs_common, ys_common, dir_x, dir_y) if len(common) >= 3 else None
    tau = results_api.shaped.kendall_tau(xs_common, ys_common, dir_x, dir_y) if len(common) >= 3 else None
    top_a = {n for n, s in sa.items() if s["rank"] is not None and s["rank"] <= 20}
    top_b = {n for n, s in sb.items() if s["rank"] is not None and s["rank"] <= 20}
    top_union = top_a | top_b
    top_jaccard = round(len(top_a & top_b) / len(top_union), 3) if top_union else None
    control = None
    for row in table_a.rows:
        if row["control"] == "binder" and row["ligand"] in sa and row["ligand"] in sb:
            control = {"name": row["ligand"], "a": sa[row["ligand"]]["figure"], "b": sb[row["ligand"]]["figure"]}
            break
    movers = sorted((r for r in rows if r["rank_change"] is not None), key=lambda r: -abs(r["rank_change"]))[:10]
    out_doc: Dict[str, Any] = {
            "a": {"id": a, "name": run_a["name"], "engine": engine_x}, "b": {"id": b, "name": run_b["name"], "engine": engine_y}, "mode": mode,
            "available_engines": {"a": list(table_a.engines), "b": list(table_b.engines)},
            "plan_diff": diff, "comparable": comparable, "replicates": replicates or mode == "replicates",
            "rows": {"rows": page, "next_cursor": jobs_api.encode_cursor(offset + limit, view) if offset + limit < len(rows) else None,
                     "total": len(rows), "total_is_estimate": False, "applied": {"sort": "rank_a", "filter": "", "q": ""}},
            "summary": {"spearman": rho, "kendall_tau": tau, "n": len(common), "top20_overlap": len(top_a & top_b),
                        "top20_jaccard": top_jaccard,
                        "selective_a_count": sum(1 for r in rows if r["selectivity_class"] == "selective_a"),
                        "selective_b_count": sum(1 for r in rows if r["selectivity_class"] == "selective_b"),
                        "shared_top_count": sum(1 for r in rows if r["selectivity_class"] == "shared_top"),
                        "only_a": len(set(sa) - set(sb)),
                        "only_b": len(set(sb) - set(sa)), "control": control},
            "movers": [{"ligand": r["ligand"], "rank_change": r["rank_change"]} for r in movers],
    }
    if mode == "replicates":
        from .. import replicates as rep_mod
        grp_a = run_a.get("replicate_group")
        grp_b = run_b.get("replicate_group")
        if grp_a and (grp_a == grp_b or a == b):
            group_runs = [r["id"] for r in store().list_runs() if r.get("replicate_group") == grp_a]
        else:
            group_runs = list(dict.fromkeys([a, b]))
        out_doc["replicate_group"] = grp_a if grp_a and (grp_a == grp_b or a == b) else None
        out_doc["replicate_summary"] = rep_mod.aggregate_runs(store(), group_runs, engine=engine_x, prefix=prefix_dir())
    elif mode == "poses":
        from .. import rescore as rescore_mod
        res_a = rescore_mod.list_rescores(run_dir(a), a)
        res_b = rescore_mod.list_rescores(run_dir(b), b) if b != a else []
        out_doc["pose_rescores"] = {"a": res_a, "b": res_b}
    return out_doc



# ---- exports (API_CONTRACT 8.15) -------------------------------------------------------------------
class ExportWhat(BaseModel):
    kind: Literal["all", "filter", "selected", "top"] = "all"
    filter: Optional[str] = None
    q: Optional[str] = None
    names: List[str] = Field(default_factory=list)
    n: Optional[int] = Field(None, ge=1)


class ExportScript(BaseModel):
    format: Literal["bash", "slurm"] = "bash"
    flavor: Literal["ligandry", "thesis"] = "ligandry"


class ExportInclude(BaseModel):
    table_csv: bool = True
    table_xlsx: bool = True
    table_parquet: bool = False
    best_pose_sdf: bool = True
    all_poses: Optional[Dict[str, int]] = Field(None, description="{max: n}: every pose up to n per molecule and engine")
    pdbqt_poses: bool = False
    complexes_pdb: bool = True
    viewer_script: Optional[Literal["pymol", "chimerax"]] = None
    figures: bool = False
    report_html: bool = True
    record_json: bool = True
    script: Optional[ExportScript] = None
    flex_audit_json: bool = True
    citations_bibtex: bool = False
    engine_outputs: bool = False
    maps: bool = False


class ExportCsv(BaseModel):
    header_comments: bool = False
    bom: bool = False


class ExportIn(BaseModel):
    what: ExportWhat = Field(default_factory=ExportWhat)
    include: ExportInclude = Field(default_factory=ExportInclude)
    csv: ExportCsv = Field(default_factory=ExportCsv)


class ExportPreview(BaseModel):
    files: List[Dict[str, Any]]
    total_bytes_estimate: int
    caps: List[Dict[str, Any]]
    molecules: int


class ExportCreated(BaseModel):
    export_id: str
    job: jobs_api.JobRef
    preview: ExportPreview
    status_url: str


class ExportOut(BaseModel):
    export_id: str
    run_id: str
    status: str
    job: Optional[jobs_api.JobOut] = None
    files: List[Dict[str, Any]]
    bytes: int
    ready: bool
    download_url: Optional[str] = None
    error: Optional[str] = None
    request: Dict[str, Any]


def _export_dir(run_id: str) -> Path:
    return run_dir(run_id) / "exports"


def _preview_for_run(run_id: str, body: Optional[ExportIn]) -> Tuple[Dict[str, Any], Dict[str, Any], List[str], Dict[str, Any]]:
    from .. import exports as zipper
    run = get_run(run_id)
    body = body or ExportIn()
    request = body.model_dump()
    if body.include.table_parquet:
        raise LigandryError(422, "E_VALIDATION", "Parquet tables need the `parquet` component, which is not installed.",
                            fixes=[{"id": "install", "label": "Install the component", "kind": "install", "component": "parquet"}])
    if request["include"].get("script"):
        from ..export import script_unavailable_reason
        if reason := script_unavailable_reason(run):
            raise LigandryError(422, "E_VALIDATION", reason, severity="invalid")
    table = results_api.ranked_table_for(run_id)               # the screen's ranking, when one is saved (a "top n" export is its top n)
    names = zipper.selected_names(table, request["what"])
    preview = zipper.preview(run, table, names, request)
    return run, request, names, preview


@router.post("/runs/{run_id}/exports/preview", response_model=ExportPreview)
def preview_export(run_id: str, body: Optional[ExportIn] = None) -> Dict[str, Any]:
    """Read-only archive manifest preview: exact relative paths, byte estimates, molecule count, and stated caps."""
    _run, _request, _names, preview = _preview_for_run(run_id, body)
    return preview


@router.post("/runs/{run_id}/exports", status_code=202, response_model=ExportCreated)
def create_export(run_id: str, body: Optional[ExportIn] = None) -> Dict[str, Any]:
    """Build a zip of what you chose (UX_SPEC 6.10): the preview says exactly what will be produced, including every cap,
    before anything is written; the work is a job (`export`) and the zip is downloaded when it is ready."""
    from .. import exports as zipper
    run, request, names, preview = _preview_for_run(run_id, body)
    export_id = store().create_export(run_id, request)
    out = _export_dir(run_id) / f"{export_id}.zip"

    def work(ctx) -> str:
        # The worker owns transitions so a fast completion cannot be overwritten.
        store().update_export(export_id, "building", {"job_id": ctx.id, "preview": preview})
        try:
            result = zipper.build(run_id, request, names, out, ctx)
            store().update_export(export_id, "ready", {**result, "job_id": ctx.id})
        except jobs_api.JobCancelled:                                # the person stopped it: no file was kept, and the row says why
            store().update_export(export_id, "failed", {"error": "The export was cancelled before the file was finished; no file was kept.",
                                                        "cancelled": True, "job_id": ctx.id})
            raise
        except Exception as exc:                                     # noqa: BLE001  the failure is in the export row and the job
            store().update_export(export_id, "failed", {"error": str(exc), "job_id": ctx.id})
            raise
        return f"/api/exports/{export_id}"

    job = jobs_api.start("export", work, title=f"Export of {run['name']}")
    return {"export_id": export_id, "job": jobs_api.ref_of(job), "preview": preview, "status_url": f"/api/exports/{export_id}"}


def _export_or_404(export_id: str) -> Dict[str, Any]:
    doc = store().get_export(export_id) if len(export_id) == 12 and export_id.isalnum() else None
    if doc is None:
        raise LigandryError(404, "E_NOT_FOUND", "That export does not exist.", cause=f"No export has the id '{export_id}'.",
                            subject=Subject(kind="job", id=export_id))
    return doc


@router.get("/exports/{export_id}", response_model=ExportOut)
def get_export(export_id: str) -> Dict[str, Any]:
    doc = _export_or_404(export_id)
    result = doc.get("result") or {}
    job = jobs_api.get(result.get("job_id") or "")
    files = result.get("files") or (result.get("preview") or {}).get("files") or []
    return {"export_id": export_id, "run_id": doc["run_id"], "status": doc["status"], "job": jobs_api.to_out(job) if job else None,
            "files": files, "bytes": int(result.get("bytes") or 0), "ready": doc["status"] == "ready",
            "download_url": f"/api/exports/{export_id}/download" if doc["status"] == "ready" else None,
            "error": result.get("error"), "request": doc.get("request") or {}}


@router.get("/exports/{export_id}/download", response_class=FileResponse,
            responses={200: {"description": "The zip, `Content-Disposition: attachment; filename=\"ligandry_<run name>_<short hash>.zip\"`.",
                             "content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}}},
                       404: {"model": ErrorBody, "description": "No such export."},
                       409: {"model": ErrorBody, "description": "`NOT_READY`: the zip is still being built (or has no file); `error.cause` says which."}})
def download_export(export_id: str):
    doc = _export_or_404(export_id)
    result = doc.get("result") or {}
    path = _export_dir(doc["run_id"]) / f"{export_id}.zip"
    if doc["status"] != "ready" or not path.is_file():
        raise LigandryError(409, "NOT_READY", "This export is not ready yet." if doc["status"] == "building" else "This export has no file.",
                            cause=result.get("error"), subject=Subject(kind="job", id=export_id))
    filename = result.get("filename") or f"ligandry_{export_id}.zip"
    return FileResponse(path, media_type="application/zip", filename=filename)


@router.get("/runs/{run_id}/report", response_class=HTMLResponse)
def run_report(run_id: str, top: int = Query(20, ge=1, le=500)) -> HTMLResponse:
    """The HTML report with its print stylesheet (UX_SPEC 6.10): the Sentence, the funnel, the top molecules, the
    flexibility summary, Methods and provenance. Save as PDF uses the browser's print dialog."""
    from .. import report
    run = get_run(run_id)
    return HTMLResponse(report.render(run, run_document(run), results_api.ranked_table_for(run_id), top=top))


router.include_router(results_api.router)
capabilities.enable("stop_keeps_partial", "engine_progress_per_ligand", "export_jobs", "consensus_custom", "replicate_runs")
