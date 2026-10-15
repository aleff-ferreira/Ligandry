"""Run (screen) lifecycle: start through the plan gate, snapshot, list, control, restart, ledger, log, events.

The snapshot (`GET /api/runs/{id}`) is the truth the interface rebuilds from; the event stream is a hint on top
of it (UX_SPEC 6.1, 10.6). Starting is one door (FX-7): `POST /api/runs {plan_id}` asks the plan gate whether the
Plan is still valid and every Decision is answered, and the legacy body passes the same gate; when the plan
package has not landed, a built-in gate still refuses a supplied PDBQT file that would dock as a rigid body
without a recorded choice. Stop keeps the molecules the engine finished (`stop_keeps_partial`), pause is a stored
flag, restart is an atomic check-then-launch from the stored configuration, and a run left `running` by a dead
process is reconciled to `interrupted` when the store opens.
"""

from __future__ import annotations

import asyncio
import json
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Header, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..engines import REGISTRY, Box, Ligand
from ..engines.autodock_gpu import count_branches
from ..results import sha256_of
from ..runner import Campaign, EngineRun
from . import capabilities
from .errors import LigandryError, Subject
from .events import LogStore
from .libraries import load_ligands
from . import results as results_api
from .runstate import (LAUNCH_LOCK, active, campaign, data_dir, events_for, forget, get_run, log_for, new_events,
                       public_commands, redact, run_dir, store)

router = APIRouter(prefix="/api", tags=["runs"])
KEEPALIVE_S = 15.0
POLL_S = 0.1
LOG_BATCH_LINES = 50
LOG_BATCH_SECONDS = 0.5
TERMINAL = ("done", "failed", "stopped")
RESUMABLE = ("interrupted", "stopped", "failed")
TRANSIENT_CODES = {"ENGINE_EXIT", "ENGINE_EXCEPTION", "ENGINE_UNHEALTHY", "ENGINE_NOT_INSTALLED", "ENGINE_FAILED",
                   "ADG-DLG-TRUNCATED", "PREP_FAILED_TRANSIENT"}


def _iso(ts: Optional[float]) -> Optional[str]:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds") if ts else None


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


class BoxIn(BaseModel):
    center: List[float] = Field(min_length=3, max_length=3)
    size: List[float] = Field(min_length=3, max_length=3)


class RunIn(BaseModel):
    """`{plan_id}` is the door. The other fields are the legacy body; it passes the same gate."""
    plan_id: Optional[str] = None
    name: Optional[str] = None
    receptor: Optional[str] = Field(None, description="legacy: a .pdb or .pdbqt path on the server")
    target_id: Optional[str] = Field(None, description="a target created through /api/receptors")
    ligands: List[LigandIn] = Field(default_factory=list)
    library_id: Optional[str] = Field(None, description="a molecule set created through /api/libraries")
    engines: List[EngineIn] = Field(default_factory=list)
    box: Optional[BoxIn] = None
    ph: float = Field(7.4, ge=0, le=14, description="protonation pH for receptors without hydrogens")
    grid_spacing: float = Field(0.375, gt=0.05, le=2.0, description="AutoGrid spacing in angstrom")
    controls: List[str] = Field(default_factory=list, description="names of control molecules")
    decisions: Dict[str, Dict[str, str]] = Field(default_factory=dict,
                                                 description="answered decisions: kind -> molecule name -> option id")
    tags: List[str] = Field(default_factory=list)
    notes: Optional[str] = None

    @model_validator(mode="after")
    def _one_door(self) -> "RunIn":
        if self.plan_id:
            return self
        if not self.name or not (self.receptor or self.target_id) or not self.engines:
            raise ValueError("give `plan_id`, or the legacy body with `name`, `receptor` or `target_id`, and `engines`")
        if bool(self.ligands) == bool(self.library_id):
            raise ValueError("give either `ligands` or `library_id`")
        return self


class RunCreated(BaseModel):
    id: str
    status: str
    plan_id: Optional[str] = None
    gate: Dict[str, Any]


class EngineState(BaseModel):
    model_config = ConfigDict(extra="allow")
    state: str
    done: int = 0
    failed: int = 0
    skipped: int = 0
    expected: Optional[int] = None


class RunOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    status: str
    stage: Optional[str] = None
    paused: bool
    interrupted: bool
    resumable: bool
    active: bool
    created: Optional[float] = None
    finished: Optional[float] = None
    created_at: Optional[str] = None
    finished_at: Optional[str] = None
    updated_at: Optional[str] = None
    plan_id: Optional[str] = None
    plan_hash: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    notes: Optional[str] = None
    config: Dict[str, Any] = Field(description="legacy: the stored configuration (paths included)")
    counts: Dict[str, int]
    problems: int
    total: Optional[int] = None
    expected: Dict[str, int] = Field(default_factory=dict)
    engines: Dict[str, EngineState] = Field(default_factory=dict)
    funnel: Dict[str, int] = Field(default_factory=dict)
    seeds: Dict[str, Any] = Field(default_factory=dict)
    versions: Dict[str, Any] = Field(default_factory=dict)
    host: Dict[str, Any] = Field(default_factory=dict)
    devices: Dict[str, Any] = Field(default_factory=dict)
    commands: Dict[str, List[str]] = Field(default_factory=dict)
    stopped_batch: Optional[Dict[str, Any]] = None
    gate: Dict[str, Any] = Field(default_factory=dict)
    decisions: Dict[str, Any] = Field(default_factory=dict)
    last_event_seq: int
    epoch: int
    record_sealed: bool
    capabilities: Dict[str, bool]


class RunSummary(BaseModel):
    id: str
    name: str
    status: str
    stage: Optional[str] = None
    paused: bool
    created: Optional[float] = None
    finished: Optional[float] = None
    created_at: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    plan_id: Optional[str] = None
    counts: Dict[str, int]
    total: Optional[int] = None
    engines: List[str] = Field(default_factory=list)


class RunList(BaseModel):
    runs: List[RunSummary]
    total: int
    total_is_estimate: bool = False
    next_cursor: Optional[str] = None


class ControlOut(BaseModel):
    ok: bool
    status: str
    paused: bool
    stage: Optional[str] = None
    message: str


class RunPatch(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    notes: Optional[str] = Field(None, max_length=20000)
    tags: Optional[List[str]] = None


class DeletePreview(BaseModel):
    id: str
    deleted: bool
    files: int
    bytes: int
    results: int
    message: str


class LedgerRow(BaseModel):
    ligand: str
    engine: str
    status: str
    scope: str
    message: Optional[str] = None
    code: Optional[str] = None
    flags: List[str] = Field(default_factory=list)
    action: str


class LedgerGroup(BaseModel):
    reason: str
    code: Optional[str] = None
    engine: Optional[str] = None
    count: int
    action: str
    ligands: List[str]


class LedgerOut(BaseModel):
    counts: Dict[str, Any]
    groups: List[LedgerGroup]
    rows: List[LedgerRow]
    total_rows: int


class RetryIn(BaseModel):
    items: List[Dict[str, str]] = Field(default_factory=list, description="[{ligand, engine}]")
    all_failed: bool = False
    codes: List[str] = Field(default_factory=list, description="retry every failure with one of these codes")


class RetryOut(BaseModel):
    id: str
    retried: int
    launched: bool
    message: str


class LogOut(BaseModel):
    lines: List[Dict[str, Any]]
    next: int
    total: int
    start: int


class FollowupIn(BaseModel):
    action: Literal["redock_max_accuracy", "repeat_seeds", "rescore_gnina", "check_boltz2", "save_set", "duplicate"]
    ligands: List[str] = Field(default_factory=list)
    top: Optional[int] = Field(None, ge=1, description="take the top N of the main ranking instead of listing names")
    replicates: int = Field(3, ge=1, le=9)
    name: Optional[str] = None


class DraftOut(BaseModel):
    draft_id: Optional[str] = Field(None, description="set when the plan package stored the draft")
    stored: bool
    draft: Dict[str, Any]
    library_id: Optional[str] = None
    message: str


class RunEvent(BaseModel):
    """The envelope of 11.3; the payload fields depend on `type`."""
    model_config = ConfigDict(extra="allow")
    seq: int
    epoch: int
    ts: float
    scope: Literal["run"] = "run"
    v: Literal[1] = 1
    type: str
    run_id: str


# ---- the gate ------------------------------------------------------------------------------------
def _plan_gate():
    """B3's `ligandry.plan.gate` when it exists; None until it lands (a clear message, not a silent skip)."""
    try:
        from ..plan import gate as plan_gate            # type: ignore[attr-defined]
    except ImportError:
        return None
    return plan_gate if hasattr(plan_gate, "check_startable") else None


def _field(obj: Any, name: str, default: Any = None) -> Any:
    return obj.get(name, default) if isinstance(obj, dict) else getattr(obj, name, default)


def _refused(code: str, title: str, cause: Optional[str], diff: Any = None, decisions: Any = None) -> LigandryError:
    raw = json.dumps({"diff": diff or [], "decisions": decisions or []}, default=str)
    return LigandryError(409, code, title, severity="decision" if code == "DECISIONS_OPEN" else "blocker", cause=cause,
                         effect="Nothing started.", raw=raw, subject=Subject(kind="plan", id=code))


def _ligands_of(body: RunIn) -> List[Ligand]:
    if body.library_id:
        return load_ligands(body.library_id)
    return [Ligand(l.name, l.smiles, Path(l.path) if l.path else None, sequence=l.sequence) for l in body.ligands]


def _receptor_path(body: RunIn) -> Path:
    if body.target_id:
        try:
            from .. import targets
            doc = targets.load(body.target_id)
            path, _ = targets.cleaned_pdb(doc, data_dir())
            return Path(path)
        except ImportError:
            raise LigandryError(422, "E_TARGETS_UNAVAILABLE", "Targets are not available on this server.",
                                cause="The targets package has not landed.", effect="Give `receptor` instead.")
        except Exception as exc:                                     # noqa: BLE001  the target package raises its own errors
            raise LigandryError(getattr(exc, "status", 404), getattr(exc, "code", "E_TARGET_UNKNOWN"),
                                getattr(exc, "title", str(exc)), subject=Subject(kind="target", id=body.target_id))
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
                                 "consequence": "The score is stamped Rigid body (your choice) everywhere.", "needs_ack": True},
                                {"id": "leave_out", "label": "Leave it out", "consequence": "The molecule is listed as skipped."}],
                    "affects": {"ligands": len(open_names), "engines": [e.engine_id for e in body.engines]},
                    "ligands": open_names}
        raise _refused("DECISIONS_OPEN", f"{len(open_names)} decision(s) to make first.",
                       cause="A supplied PDBQT file lets no bond move and carries no SMILES, so a rigid molecule and a "
                             "naturally rigid one look the same. Answer `decisions.rigid_body_found` per molecule.",
                       decisions=[decision])
    return {"checked": True, "by": "ligandry.api.runs.legacy_gate", "rigid_body_suspects": suspects,
            "skips": skipped, "stamps": {n: "RIGID_BODY_ACK" for n in suspects if answered.get(n) == "dock_as_supplied"}}


def _through_gate(body: RunIn) -> Dict[str, Any]:
    """What the gate allows: the configuration to launch, the plan, the audits, the record and what the gate said."""
    gate = _plan_gate()
    if body.plan_id:
        if gate is None:
            raise LigandryError(501, "E_PLAN_API_MISSING", "Starting from a plan is not available on this server yet.",
                                cause="The plan package (ligandry.plan.gate.check_startable) is not installed in this build.",
                                effect="Nothing started.", subject=Subject(kind="plan", id=body.plan_id))
        verdict = gate.check_startable(plan_id=body.plan_id)
        if not _field(verdict, "ok", False):
            raise _refused(_field(verdict, "code") or "PLAN_STALE", _field(verdict, "title") or "The plan cannot start.",
                           _field(verdict, "cause"), _field(verdict, "diff"), _field(verdict, "decisions"))
        config = dict(_field(verdict, "run_config") or {})
        config["plan_id"] = body.plan_id
        return {"config": config, "plan": _field(verdict, "plan"), "audits": dict(_field(verdict, "audits") or {}),
                "gate": {"checked": True, "by": "ligandry.plan.gate", "plan_id": body.plan_id}}
    ligands = _ligands_of(body)
    receptor = _receptor_path(body)
    config = body.model_dump()
    config["receptor"] = str(receptor)
    if gate is not None:
        verdict = gate.check_startable(legacy=config)
        if not _field(verdict, "ok", False):
            raise _refused(_field(verdict, "code") or "DECISIONS_OPEN", _field(verdict, "title") or "The screen cannot start.",
                           _field(verdict, "cause"), _field(verdict, "diff"), _field(verdict, "decisions"))
        config = dict(_field(verdict, "run_config") or config)
        return {"config": config, "plan": _field(verdict, "plan"), "audits": dict(_field(verdict, "audits") or {}),
                "gate": {"checked": True, "by": "ligandry.plan.gate", "legacy": True}}
    verdict = legacy_gate(body, ligands)
    for engine in config["engines"]:
        engine["skip"] = {**engine.get("skip", {}), **verdict["skips"]}
    return {"config": config, "plan": None, "audits": {}, "gate": {k: v for k, v in verdict.items() if k != "skips"}}


def _seal(plan: Optional[Dict[str, Any]], run_id: str, config: Dict[str, Any]) -> Dict[str, Any]:
    """The sealed Record: B3's `ligandry.record.seal` when it exists, else the minimal sealed plan with hashes."""
    try:
        from ..record import seal                                 # type: ignore[attr-defined]
        return seal(plan, run_id, config)
    except ImportError:
        pass
    receptor = config.get("receptor")
    inputs: Dict[str, Any] = {}
    if receptor and Path(receptor).is_file():
        inputs["receptor_sha256"] = sha256_of(Path(receptor).read_bytes().hex())
        inputs["receptor_name"] = Path(receptor).name
    public = redact({k: v for k, v in config.items() if k not in ("notes",)})
    return {"schema": 1, "run_id": run_id, "sealed_at": _iso(time.time()), "plan": plan or public,
            "plan_hash": sha256_of(plan or public), "inputs": inputs,
            "sealed_by": "ligandry.record.seal" if plan else "ligandry.api.runs (minimal record: the plan package is not installed)"}


# ---- launching -----------------------------------------------------------------------------------
class _Fanout:
    """Routes campaign events: log lines to the persisted log (batched into `log.batch`), everything else to the ring."""

    def __init__(self, run_id: str, buffer, log: LogStore):
        self.run_id, self.buffer, self.log = run_id, buffer, log
        self._pending: List[Dict[str, Any]] = []
        self._first_offset: Optional[int] = None
        self._last_flush = time.monotonic()
        self._lock = threading.Lock()
        self._count = 0

    def flush(self) -> None:
        with self._lock:
            if not self._pending:
                return
            lines, offset = self._pending, self._first_offset
            self._pending, self._first_offset = [], None
            self._last_flush = time.monotonic()
        by_key: Dict[tuple, List[str]] = {}
        for rec in lines:
            by_key.setdefault((rec["engine"], rec["ligand"]), []).append(rec["line"])
        for (engine, ligand), texts in by_key.items():
            self.buffer.append({"type": "log.batch", "run_id": self.run_id, "engine": engine, "ligand": ligand,
                                "offset": offset, "lines": texts})

    def __call__(self, event: Dict[str, Any]) -> None:
        if event.get("type") == "log":
            offset = self.log.append(event.get("engine", ""), event.get("ligand") or None, event.get("line", ""))
            with self._lock:
                if self._first_offset is None:
                    self._first_offset = offset
                self._pending.append({"engine": event.get("engine", ""), "ligand": event.get("ligand") or None, "line": event.get("line", "")})
                due = len(self._pending) >= LOG_BATCH_LINES or time.monotonic() - self._last_flush >= LOG_BATCH_SECONDS
            if due:
                self.flush()
            return
        self.flush()
        seq = self.buffer.append(event)
        self._count += 1
        if event.get("type") in ("run.finished", "engine.finished", "run.paused", "run.resumed", "run.stopping") or self._count % 25 == 0:
            store().update_meta(self.run_id, last_event_seq=seq, epoch=self.buffer.epoch)


def _engine_runs(config: Dict[str, Any]) -> List[EngineRun]:
    out = []
    for e in config["engines"]:
        out.append(EngineRun(e["engine_id"], dict(e.get("params") or {}), e.get("workers") or 1, e.get("batch_size"), None,
                             e.get("timeout"), seconds_per_ligand=e.get("seconds_per_ligand"), skip=dict(e.get("skip") or {})))
    return out


def _launch(run_id: str, config: Dict[str, Any], audits: Optional[Dict[str, Any]] = None) -> None:
    """Start the campaign thread. Atomic: a second launch of the same run is refused under the lock (11.2 restart)."""
    with LAUNCH_LOCK:
        if run_id in active():
            raise LigandryError(409, "E_RUN_ACTIVE", "This screen is already running.", effect="Nothing was changed.",
                                subject=Subject(kind="run", id=run_id))
        body = RunIn(**{k: v for k, v in config.items() if k in RunIn.model_fields})
        ligands = _ligands_of(body)
        receptor = Path(config["receptor"])
        if not receptor.is_file():
            raise LigandryError(422, "E_RECEPTOR_NOT_FOUND", "The receptor file of this screen is gone.",
                                cause=f"Nothing exists at {redact(str(receptor))}.", effect="The screen cannot restart.")
        epoch = int(time.time() * 1000)
        buffer = new_events(run_id, epoch)
        store().set_epoch(run_id, epoch)
        fanout = _Fanout(run_id, buffer, log_for(run_id))
        box = Box(tuple(config["box"]["center"]), tuple(config["box"]["size"])) if config.get("box") else None
        camp = Campaign(store(), run_id, receptor, ligands, _engine_runs(config), prefix=data_dir(),
                        workdir=run_dir(run_id), box=box, on_event=fanout, plan_id=config.get("plan_id"), audits=audits)
        camp.ph, camp.grid_spacing = config.get("ph", 7.4), config.get("grid_spacing", 0.375)
        active()[run_id] = camp

        def work() -> None:
            try:
                camp.run()
            except Exception:                                            # noqa: BLE001  status already persisted
                pass
            finally:
                fanout.flush()
                active().pop(run_id, None)

        threading.Thread(target=work, daemon=True, name=f"run-{run_id}").start()


def _capabilities(config: Dict[str, Any]) -> Dict[str, bool]:
    engines = [REGISTRY.get(e["engine_id"]) for e in config.get("engines", [])]
    return {"stop_keeps_partial": any(getattr(e, "stop_keeps_partial", False) for e in engines if e),
            "engine_progress_per_ligand": any(hasattr(e, "log_reader") for e in engines if e) or any(
                not hasattr(e, "parse_batch") for e in engines if e),
            "pose_serving": True, "replicate_runs": False}


def run_document(run: Dict[str, Any]) -> Dict[str, Any]:
    meta = run.get("meta") or {}
    counts = store().counts(run["id"])
    is_active = run["id"] in active()
    invalid = sum(1 for r in store().results(run["id"]) if (r.get("flex") or {}).get("valid") is False)
    buffer = events_for(run["id"])
    last_seq = buffer.last_seq if buffer is not None else int(meta.get("last_event_seq", -1))
    return {"id": run["id"], "name": run["name"], "status": run["status"], "stage": run.get("stage"),
            "paused": bool(run.get("paused")), "interrupted": bool(run.get("interrupted")),
            "resumable": run["status"] in RESUMABLE and not is_active, "active": is_active,
            "created": run.get("created"), "finished": run.get("finished"), "created_at": _iso(run.get("created")),
            "finished_at": _iso(run.get("finished")), "updated_at": _iso(run.get("updated")),
            "plan_id": run.get("plan_id"), "plan_hash": run.get("plan_hash"), "tags": run.get("tags") or [],
            "notes": run.get("notes"), "config": run.get("config") or {}, "counts": counts,
            "problems": counts.get("failed", 0) + counts.get("skipped", 0) + invalid, "total": meta.get("total"),
            "expected": meta.get("expected") or {}, "engines": meta.get("engines") or {}, "funnel": meta.get("funnel") or {},
            "seeds": meta.get("seeds") or {}, "versions": meta.get("versions") or {}, "host": meta.get("host") or {},
            "devices": meta.get("devices") or {}, "commands": public_commands(meta.get("commands") or {}),
            "stopped_batch": meta.get("stopped_batch"), "gate": meta.get("gate") or {}, "decisions": meta.get("decisions") or {},
            "last_event_seq": last_seq, "epoch": buffer.epoch if buffer is not None else run.get("epoch", 0),
            "record_sealed": run.get("record") is not None, "capabilities": _capabilities(run.get("config") or {}),
            "prep": meta.get("prep") or {}}


# ---- routes: start, list, snapshot, patch, delete ------------------------------------------------
@router.post("/runs", status_code=201, response_model=RunCreated)
def start_run(body: RunIn) -> RunCreated:
    """Start a screen from a plan (`{plan_id}`), or from the legacy body; both pass the audit and Decision gate.
    409 `PLAN_STALE` or `DECISIONS_OPEN` when the gate refuses (the diff or the decisions are in `raw`)."""
    passed = _through_gate(body)
    config = passed["config"]
    name = body.name or (passed["plan"] or {}).get("name") or f"screen {int(time.time())}"
    record_seed = {"decisions": body.decisions, "gate": passed["gate"]}
    run_id = store().create_run(name, config, plan_id=config.get("plan_id"),
                                plan_hash=(passed["plan"] or {}).get("plan_hash"), tags=body.tags,
                                meta={"gate": passed["gate"], "decisions": {k: {"answers": v, "at": _iso(time.time())}
                                                                             for k, v in body.decisions.items()}})
    if body.notes:
        store().patch_run(run_id, notes=body.notes)
    record = _seal(passed["plan"], run_id, {**config, **record_seed})
    store().set_record(run_id, record, plan_id=config.get("plan_id"), plan_hash=record.get("plan_hash"))
    _launch(run_id, config, passed["audits"])
    return RunCreated(id=run_id, status="running", plan_id=config.get("plan_id"), gate=passed["gate"])


@router.get("/runs", response_model=RunList)
def list_runs(status: Optional[str] = None, tag: Optional[str] = None, q: Optional[str] = None,
              limit: int = Query(50, ge=1, le=500), cursor: Optional[str] = None) -> RunList:
    """Screens, newest first; filter by status, tag or text; `cursor` is the offset returned as `next_cursor`."""
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    rows = store().list_runs(status=status, q=q, tag=tag)
    page = rows[offset: offset + limit]
    out = []
    for r in page:
        meta = r.get("meta") or {}
        out.append(RunSummary(id=r["id"], name=r["name"], status=r["status"], stage=r.get("stage"), paused=bool(r.get("paused")),
                              created=r.get("created"), finished=r.get("finished"), created_at=_iso(r.get("created")),
                              tags=r.get("tags") or [], plan_id=r.get("plan_id"), counts=store().counts(r["id"]),
                              total=meta.get("total"), engines=[e["engine_id"] for e in (r.get("config") or {}).get("engines", [])]))
    return RunList(runs=out, total=len(rows), next_cursor=str(offset + limit) if offset + limit < len(rows) else None)


@router.get("/runs/{run_id}", response_model=RunOut)
def get_run_snapshot(run_id: str) -> Dict[str, Any]:
    """The snapshot the live page rebuilds from: per-engine state and counts, stage, paused, funnel, seeds, versions,
    host and GPU, `last_event_seq` and `epoch`."""
    return run_document(get_run(run_id))


@router.patch("/runs/{run_id}", response_model=RunOut)
def patch_run(run_id: str, body: RunPatch) -> Dict[str, Any]:
    get_run(run_id)
    store().patch_run(run_id, name=body.name, notes=body.notes, tags=body.tags)
    return run_document(get_run(run_id))


def _disk_usage(path: Path) -> tuple:
    files = total = 0
    if path.is_dir():
        for p in path.rglob("*"):
            if p.is_file():
                files += 1
                total += p.stat().st_size
    return files, total


@router.delete("/runs/{run_id}", response_model=DeletePreview)
def delete_run(run_id: str, confirm: bool = Query(False, description="false: preview what would be deleted")) -> DeletePreview:
    """Without `confirm` this is the disk-usage preview; with it the screen, its results and its files are deleted."""
    run = get_run(run_id)
    if run_id in active():
        raise LigandryError(409, "E_RUN_ACTIVE", "This screen is running; stop it before deleting it.",
                            effect="Nothing was deleted.", subject=Subject(kind="run", id=run_id))
    files, size = _disk_usage(run_dir(run_id))
    n_results = len(store().results(run_id))
    if not confirm:
        return DeletePreview(id=run_id, deleted=False, files=files, bytes=size, results=n_results,
                             message=f"Deleting frees {size} bytes in {files} files and removes {n_results} results.")
    shutil.rmtree(run_dir(run_id), ignore_errors=True)
    store().delete_run(run_id)
    forget(run_id)
    return DeletePreview(id=run_id, deleted=True, files=files, bytes=size, results=n_results, message="Deleted.")


# ---- routes: control ------------------------------------------------------------------------------
def _control_out(run_id: str, message: str) -> ControlOut:
    run = get_run(run_id)
    return ControlOut(ok=True, status=run["status"], paused=bool(run.get("paused")), stage=run.get("stage"), message=message)


def _active_campaign(run_id: str) -> Campaign:
    get_run(run_id)
    camp = campaign(run_id)
    if camp is None:
        raise LigandryError(409, "E_RUN_NOT_ACTIVE", "This screen is not running.", effect="Nothing was changed.",
                            subject=Subject(kind="run", id=run_id))
    return camp


@router.post("/runs/{run_id}/stop", response_model=ControlOut)
def stop_run(run_id: str) -> ControlOut:
    """Ends now. Finished batches are kept; of the batch in progress, the molecules whose output the engine finished
    are kept when the engine supports it (`stop_keeps_partial`), the rest are redone on resume."""
    camp = _active_campaign(run_id)
    camp.stop()
    keeps = any(getattr(REGISTRY.get(e.engine_id), "stop_keeps_partial", False) for e in camp.engines)
    return _control_out(run_id, "Stopping. " + ("Finished molecules in the batch in progress are kept." if keeps
                                                else "The batch in progress is discarded and will be redone if you continue."))


@router.post("/runs/{run_id}/pause", response_model=ControlOut)
def pause_run(run_id: str) -> ControlOut:
    """Finish the molecule or batch in progress, then wait. The paused state is stored and visible in the snapshot."""
    camp = _active_campaign(run_id)
    camp.pause()
    return _control_out(run_id, f"Pausing: waiting for {camp._waiting_for}.")


@router.post("/runs/{run_id}/resume", response_model=ControlOut)
def resume_run(run_id: str) -> ControlOut:
    camp = _active_campaign(run_id)
    camp.resume()
    return _control_out(run_id, "Continuing.")


@router.post("/runs/{run_id}/restart", status_code=202, response_model=RunCreated)
def restart_run(run_id: str) -> RunCreated:
    """Continue where it stopped, from the stored plan: finished and skipped molecules are not redone."""
    run = get_run(run_id)
    config = run["config"]
    if not config.get("engines"):
        raise LigandryError(422, "E_RUN_NO_CONFIG", "This screen has no stored configuration to restart from.")
    _launch(run_id, config, None)
    return RunCreated(id=run_id, status="running", plan_id=run.get("plan_id"), gate=(run.get("meta") or {}).get("gate") or {})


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
    if code in TRANSIENT_CODES or not code:
        return "retry"
    return "retry"


def ledger(run_id: str) -> Dict[str, Any]:
    run = get_run(run_id)
    meta = run.get("meta") or {}
    rows = []
    for r in store().results(run_id):
        invalid = (r.get("flex") or {}).get("valid") is False
        if r["status"] == "done" and not invalid:
            continue
        flags = list((r.get("flex") or {}).get("flags", []))
        message = r.get("error") if not invalid or r.get("error") else "ENGINE_DISAGREES: the engine moved a different number of free bonds"
        rows.append({"ligand": r["ligand"], "engine": r["engine"], "status": "invalid" if invalid else r["status"],
                     "scope": "molecule", "message": message, "code": r.get("code") or ("ENGINE_DISAGREES" if invalid else None),
                     "flags": flags, "action": _action_for(r)})
    groups: Dict[tuple, Dict[str, Any]] = {}
    for row in rows:
        reason = (row["message"] or "").split("\n")[0][:160]
        key = (row["code"], row["engine"], reason)
        g = groups.setdefault(key, {"reason": reason or row["status"], "code": row["code"], "engine": row["engine"],
                                     "count": 0, "action": row["action"], "ligands": []})
        g["count"] += 1
        g["ligands"].append(row["ligand"])
    counts = {"input": meta.get("total"), "funnel": meta.get("funnel") or {}, "per_engine": store().counts_by_engine(run_id),
              "problems": len(rows)}
    return {"counts": counts, "groups": sorted(groups.values(), key=lambda g: -g["count"]), "rows": rows, "total_rows": len(rows)}


@router.get("/runs/{run_id}/ledger", response_model=LedgerOut)
def run_ledger(run_id: str) -> Dict[str, Any]:
    """Every molecule-engine pair that did not produce a valid score, grouped by reason with the engine's own message."""
    return ledger(run_id)


@router.post("/runs/{run_id}/retry", status_code=202, response_model=RetryOut)
def retry(run_id: str, body: RetryIn) -> RetryOut:
    """Forget the listed failures and continue the screen from its stored plan (only the forgotten pairs are redone)."""
    run = get_run(run_id)
    if run_id in active():
        raise LigandryError(409, "E_RUN_ACTIVE", "This screen is running; retry after it ends.", effect="Nothing was changed.")
    pairs = []
    for r in store().results(run_id):
        invalid = (r.get("flex") or {}).get("valid") is False
        if r["status"] == "done" and not invalid:
            continue
        listed = any(i.get("ligand") == r["ligand"] and i.get("engine") == r["engine"] for i in body.items)
        if listed or (body.all_failed and r["status"] == "failed") or (body.codes and r.get("code") in body.codes):
            pairs.append((r["ligand"], r["engine"]))
    n = store().delete_results(run_id, pairs)
    if n:
        _launch(run_id, run["config"], None)
    return RetryOut(id=run_id, retried=n, launched=bool(n), message=f"{n} molecule-engine pair(s) will be redone." if n else "Nothing to retry.")


@router.get("/runs/{run_id}/log", response_model=LogOut)
def run_log(run_id: str, start: int = Query(0, ge=0), limit: int = Query(500, ge=1, le=5000), engine: Optional[str] = None,
            ligand: Optional[str] = None, q: Optional[str] = None, stream: Optional[str] = None) -> LogOut:
    """The persisted log, by offset range and filter. `ligand` is the engine's own tag (a molecule name or batch id)."""
    get_run(run_id)
    lines, nxt, total = log_for(run_id).read(start=start, limit=limit, engine=engine, ligand=ligand, q=q, stream=stream)
    return LogOut(lines=lines, next=nxt, total=total, start=start)


# ---- routes: follow-up and duplicate -----------------------------------------------------------
def _draft_from(run: Dict[str, Any], name: str, changes: List[str], engines: Optional[List[Dict[str, Any]]] = None,
                ligands: Optional[List[str]] = None, replicates: int = 1) -> Dict[str, Any]:
    config = dict(run.get("config") or {})
    draft = {"name": name, "from_run": run["id"], "target_id": config.get("target_id"), "receptor": redact(config.get("receptor")),
             "library_id": config.get("library_id"), "ligands": [l for l in config.get("ligands", []) if not ligands or l["name"] in ligands],
             "selection": ligands, "engines": engines if engines is not None else config.get("engines", []), "box": config.get("box"),
             "ph": config.get("ph"), "grid_spacing": config.get("grid_spacing"), "controls": config.get("controls", []),
             "replicates": replicates, "changes": changes, "seeds_of_origin": (run.get("meta") or {}).get("seeds", {})}
    return draft


def _store_draft(draft: Dict[str, Any]) -> Optional[str]:
    try:
        from ..plan import drafts                                   # type: ignore[attr-defined]
    except ImportError:
        return None
    create = getattr(drafts, "create_draft", None) or getattr(drafts, "create", None)
    if create is None:
        return None
    created = create(draft)
    return _field(created, "draft_id") or _field(created, "id")


def _selection(run_id: str, body: FollowupIn) -> List[str]:
    if body.ligands:
        return body.ligands
    table = results_api.table_for(run_id)
    if body.top:
        return table.ranked_names[: body.top]
    return [r["ligand"] for r in table.rows]


@router.post("/runs/{run_id}/duplicate", status_code=201, response_model=DraftOut)
def duplicate(run_id: str, body: Optional[RunPatch] = None) -> DraftOut:
    """A draft prefilled from the stored plan (`Duplicate with changes`)."""
    run = get_run(run_id)
    draft = _draft_from(run, (body.name if body and body.name else f"{run['name']} (copy)"), ["duplicated from the stored plan"])
    draft_id = _store_draft(draft)
    return DraftOut(draft_id=draft_id, stored=draft_id is not None, draft=draft,
                    message="Draft stored." if draft_id else "The plan package is not installed; the prefilled draft is returned inline.")


@router.post("/runs/{run_id}/followup", status_code=201, response_model=DraftOut)
def followup(run_id: str, body: FollowupIn) -> DraftOut:
    """Follow-up drafts of UX_SPEC 6.9: re-dock with Max accuracy, repeat with seeds, re-score with GNINA refinement,
    check in Boltz-2, or save the selection as a molecule set."""
    run = get_run(run_id)
    names = _selection(run_id, body)
    if not names:
        raise LigandryError(422, "E_EMPTY_SELECTION", "The selection is empty.", effect="No draft was made.")
    config = run.get("config") or {}
    engines = [dict(e) for e in config.get("engines", [])]
    changes: List[str] = [f"{len(names)} molecules selected"]
    library_id = None
    if body.action == "save_set":
        library_id = _save_set(run, names, body.name or f"{run['name']}: {len(names)} selected")
        return DraftOut(draft_id=None, stored=False, draft={"library_id": library_id, "ligands": names},
                        library_id=library_id, message=f"Saved {len(names)} molecules as a molecule set.")
    if body.action == "redock_max_accuracy":
        for e in engines:
            e["effort"] = "max_accuracy"
            e["params"] = _preset_values(e["engine_id"], "max_accuracy", e.get("params") or {})
        changes.append("effort: Max accuracy")
    elif body.action == "repeat_seeds":
        changes.append(f"replicates: {body.replicates} seeds")
    elif body.action == "rescore_gnina":
        gn = next((e for e in engines if e["engine_id"] == "gnina"), None)
        if gn is None:
            gn = {"engine_id": "gnina", "params": {}}
            engines.append(gn)
        gn["params"] = {**gn.get("params", {}), "cnn_scoring": "refinement"}
        changes.append("GNINA re-scoring with CNN refinement (slow mode) for the selection only")
    elif body.action == "check_boltz2":
        if not any(e["engine_id"] == "boltz2" for e in engines):
            engines.append({"engine_id": "boltz2", "params": {}})
        changes.append("Boltz-2 added: chain and alignment decisions are still open")
    elif body.action == "duplicate":
        changes.append("duplicated")
    draft = _draft_from(run, body.name or f"{run['name']}: {body.action.replace('_', ' ')}", changes, engines, names,
                        body.replicates if body.action == "repeat_seeds" else 1)
    draft_id = _store_draft(draft)
    return DraftOut(draft_id=draft_id, stored=draft_id is not None, draft=draft, library_id=library_id,
                    message="Draft stored." if draft_id else "The plan package is not installed; the prefilled draft is returned inline.")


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
    ligands = _ligands_of(RunIn(**{k: v for k, v in config.items() if k in RunIn.model_fields}))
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
def _frame(event: Dict[str, Any], kept: bool = True) -> str:
    return (f"id: {event['seq']}\n" if kept else "") + f"data: {json.dumps(event, default=str)}\n\n"


def _synthetic(run_id: str, type_: str, epoch: int, seq: int, **payload: Any) -> Dict[str, Any]:
    return {"seq": seq, "epoch": epoch, "ts": time.time(), "scope": "run", "v": 1, "type": type_, "run_id": run_id, **payload}


@router.get("/runs/{run_id}/events", response_class=StreamingResponse,
            responses={200: {"model": RunEvent, "content": {"text/event-stream": {}},
                             "description": "Server-sent events with the 11.3 envelope: `id:` carries `seq`; resume with "
                                            "`Last-Event-ID` or `?after=`; `reset` when the position was evicted; `: keepalive` "
                                            "every 15 s; `run.finished` then `end` close the stream; a request at or past the "
                                            "last event ends at once."}})
async def run_events(run_id: str, after: Optional[int] = Query(None, ge=-1), last_event_id: Optional[str] = Header(None)) -> StreamingResponse:
    run = get_run(run_id)

    async def gen():
        seq = after + 1 if after is not None else (int(last_event_id) + 1 if last_event_id and last_event_id.lstrip("-").isdigit() else 0)
        buffer = events_for(run_id)
        epoch = buffer.epoch if buffer is not None else run.get("epoch", 0)
        if buffer is None:                                           # nothing to replay in this process: the snapshot is the truth
            yield _frame(_synthetic(run_id, "end", epoch, max(seq, 0), reason="no event buffer for this screen in this server process"), kept=False)
            return
        if buffer.evicted(seq):
            seq = buffer.first_available
            yield _frame(_synthetic(run_id, "reset", epoch, seq, as_of=_iso(time.time())), kept=False)
        if buffer.terminal_seq is not None and seq > buffer.terminal_seq:     # the hang fix: nothing is left to send
            yield _frame(_synthetic(run_id, "end", epoch, seq), kept=False)
            return
        last_sent = time.monotonic()
        while True:
            items, seq = buffer.since(seq)
            for event in items:
                yield _frame(event)
                last_sent = time.monotonic()
                if event["type"] == "run.finished":
                    yield _frame(_synthetic(run_id, "end", epoch, seq), kept=False)
                    return
            if not items and buffer.terminal_seq is not None:
                yield _frame(_synthetic(run_id, "end", epoch, seq), kept=False)
                return
            if not items and run_id not in active() and buffer.terminal_seq is None:
                current = store().get_run(run_id) or {}
                if current.get("status") in TERMINAL + ("interrupted",):
                    yield _frame(_synthetic(run_id, "end", epoch, seq), kept=False)
                    return
            if time.monotonic() - last_sent >= KEEPALIVE_S:
                yield ": keepalive\n\n"
                last_sent = time.monotonic()
            await asyncio.sleep(POLL_S)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


router.include_router(results_api.router)
capabilities.enable("stop_keeps_partial", "engine_progress_per_ligand")
