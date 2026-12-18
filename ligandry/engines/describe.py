"""The engine document (`EngineDoc`, API_CONTRACT 4.16): everything the Engines step and the Engines page render about
one engine (UX_SPEC 4.4, 7.1).

`build_doc()` gathers what the engine knows about itself (sentences, scores, honours, device index base, presets),
what was measured on this computer (the last self-test, the probed limits, the last health check, read from the
engine's records; a live start-up probe when no record exists, cached in this process and never written by a
`GET`) and what the host allows (OpenCL, GPU generation), and tags every claim with its evidence. Vina-GPU, Boltz-2
and DynamicBind were never run on a Ligandry computer, so their documents say `verified: false` and carry no time.
"""

from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from ..messages import load
from ..timestamps import iso_z
from . import presets as _presets
from . import rules as _rules
from .base import limits_from_plan, unknown_limits
from .evidence import is_unverified
from .health import EngineHealth, diagnose, from_record
from .records import age_days, epoch_of, read_record
from .selftest import has_selftest

if TYPE_CHECKING:                                     # pragma: no cover
    from ..system import SystemInfo
    from .base import Engine, EngineStatus

ORDER = ("autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind", "cellgemma")
STALE_DAYS = 7
STATES = ("ready", "check_again", "needs_repair", "needs_rebuild", "not_installed", "not_available", "update_available",
          "installing")
SMOKE_IDS = {"autodock-gpu": "autodock-gpu-dock", "gnina": "gnina-dock", "boltz2": "boltz2-kernels",
             "dynamicbind": "dynamicbind-kernels", "cellgemma": "cellgemma-kernels"}
HEALTH_CACHE_S = 300.0
RECORD_MARGIN_S = 5.0                                 # a record is outdated only when the program changed this long after it
_health_cache: Dict[str, tuple] = {}
_health_lock = threading.Lock()


def context_for(system: Optional["SystemInfo"], own_opencl: bool = False) -> _rules.Context:
    """A rule context that holds only host facts (no settings), for availability and the card's standing notices. `own_opencl`: the installed component
    carries its own OpenCL runtime, so the host not having one is no reason to block it. `online` stays at its default: Work offline is a switch
    the person flips, not a fact about the host, and the rules it feeds (B2-MSA-OFFLINE) read a draft's parameters, so the plan and the legacy
    start set it where those are known."""
    if system is None:
        return _rules.Context()
    memory = [g.memory_mb for g in system.gpus if getattr(g, "memory_mb", 0)]
    return _rules.Context(gpu_compute_capabilities=[g.compute_cap for g in system.gpus if g.compute_cap],
                          gpu_memory_gb=max(memory) / 1024 if memory else None,
                          opencl_available=bool(system.opencl_available) or own_opencl, wsl=system.wsl, cpu_count=system.cpu_count)


def availability(engine: "Engine", system: Optional["SystemInfo"], prefix: Optional[Path] = None) -> Dict[str, Any]:
    """Whether this host can run the engine at all; the blocker names the reason in the engine's own words."""
    own = bool(prefix is not None and engine.brings_opencl(Path(prefix)))
    blockers = _rules.blockers(engine.id, context_for(system, own)) if system is not None else []
    if blockers:
        return {"status": "blocked", "notice": blockers[0]}
    return {"status": "available", "notice": None}


# ---- health: the record, else a live probe cached in this process -------------------------------------------------
def _live_health(engine: "Engine", prefix: Path, refresh: bool) -> EngineHealth:
    status = engine.detect(prefix)
    if not status.installed or status.executable is None:
        return diagnose(engine, prefix)                     # not installed: no probe, no cache
    try:
        stamp = status.executable.stat().st_mtime
    except OSError:
        stamp = 0.0
    key = f"{engine.id}@{prefix}"
    with _health_lock:
        cached = _health_cache.get(key)
    if cached and not refresh and cached[0] == stamp and time.monotonic() - cached[1] < HEALTH_CACHE_S:
        return cached[2]
    health = diagnose(engine, prefix, status.executable)
    with _health_lock:
        _health_cache[key] = (stamp, time.monotonic(), health)
    return health


def _installed_at(prefix: Path, component: str) -> Optional[float]:
    """When the installer last (re)installed the component, from its install record; None when it has none. Read-only."""
    try:
        entry = json.loads((Path(prefix) / "state.json").read_text()).get(component)
    except (OSError, ValueError, AttributeError):
        return None
    return epoch_of(entry.get("installed_at")) if isinstance(entry, dict) else None


def _outdated(engine: "Engine", prefix: Path, status: Any, timestamp: Optional[str]) -> bool:
    """A recorded check measured the program as it was then. When the executable or the component's install record is
    newer than the record, the program was repaired or replaced since, and the record is about one that is no longer
    there: a failure it recorded would keep saying Needs repair after the repair, a pass would hide a program that changed
    (F075). The installer records `installed_at` a moment after its own verifier writes the record, hence the margin."""
    then = epoch_of(timestamp)
    if then is None:
        return False
    newest = _installed_at(prefix, engine.component) or 0.0
    if status.executable is not None:
        try:
            newest = max(newest, Path(status.executable).stat().st_mtime)
        except OSError:
            pass
    return newest > then + RECORD_MARGIN_S


def recorded_health(engine: "Engine", prefix: Path, data_dir: Optional[Path], status: Any = None) -> Optional[dict]:
    """The engine's recorded health check, unless the program changed after it was made."""
    record = read_record(engine.id, "health", data_dir)
    if record and _outdated(engine, prefix, status or engine.detect(prefix), record.get("checked_at")):
        return None
    return record


def _installer_health(engine: "Engine", prefix: Path) -> Optional[EngineHealth]:
    """What the installer's own check of the engine's part said when it installed it, if it said the program cannot start (the part's record in
    `state.json`, `health.state == "cannot_start"`, with its code and message); None when it said anything else or there is no record. A stored
    fact like any record: `readiness` reads it when the engine has recorded nothing itself. Read-only."""
    try:
        entry = json.loads((Path(prefix) / "state.json").read_text()).get(engine.component)
    except (OSError, ValueError, AttributeError):
        return None
    recorded = entry.get("health") if isinstance(entry, dict) else None
    if not isinstance(recorded, dict) or recorded.get("state") != "cannot_start":
        return None
    when = {"checked_at": recorded["checked_at"]} if recorded.get("checked_at") else {}
    return EngineHealth(ok=False, message=str(recorded.get("message") or ""), code=recorded.get("code") or None, **when)


def health_of(engine: "Engine", prefix: Path, data_dir: Optional[Path], refresh: bool, probe: bool = True) -> EngineHealth:
    """The recorded health check when one exists (the health endpoint and self-tests write it), else a live probe.
    `probe=False` is for the polled surfaces, which never start a program: with no record the engine is taken to start,
    because nothing recorded says otherwise, and the first time its own page asks, the probe finds out."""
    if not engine.detect(prefix).installed:
        return diagnose(engine, prefix)
    record = None if refresh else recorded_health(engine, prefix, data_dir)
    if record and "ok" in record:
        return from_record(record)
    if not probe:
        return EngineHealth(ok=True)
    return _live_health(engine, prefix, refresh)


# ---- state, self-test, limits -------------------------------------------------------------------------------------
def _version(engine: "Engine", health: EngineHealth, selftest: Optional[dict], limits: Dict[str, Any]) -> Optional[str]:
    for candidate in (health.engine_version, (selftest or {}).get("engine_version"), limits.get("engine_version")):
        if candidate and candidate != "unknown":
            return candidate
    return None


def _gpu_name(selftest: Optional[dict]) -> Optional[str]:
    return ((selftest or {}).get("device") or {}).get("name")


def selftest_stale(selftest: Optional[dict], gpu_names: List[str]) -> bool:
    """Older than 7 days, or the environment changed (the GPU the test ran on is no longer the one installed)."""
    if not selftest:
        return False
    age = age_days(selftest.get("finished_at"))
    if age is None or age > STALE_DAYS:
        return True
    device = _gpu_name(selftest)
    return bool(device and gpu_names and device not in gpu_names)


def recorded_selftest(engine: "Engine", prefix: Path, data_dir: Optional[Path], status: Any = None) -> Optional[dict]:
    """The engine's recorded self-test, unless the program changed after it was run. An engine that has no self-test has
    none on record either: the record older versions wrote for it (`ok: false`, E_SELFTEST_UNAVAILABLE, the absence of a
    test stored as a failed one) is not read."""
    record = read_record(engine.id, "selftest", data_dir)
    if not record:
        return None
    if not has_selftest(engine.id) and (record.get("error") or {}).get("code") == "E_SELFTEST_UNAVAILABLE":
        return None
    return None if _outdated(engine, prefix, status or engine.detect(prefix), record.get("finished_at")) else record


def state_of(installed: bool, blocked: bool, health_ok: bool, health_code: Optional[str], selftest: Optional[dict],
             gpu_names: List[str]) -> str:
    """The one rule for an engine's state, from facts only. The engine card (`_state`) and the Home strip
    (`api.machine.engine_state`, which reads the stored records and never probes) both call it, so they cannot disagree."""
    if blocked:
        return "not_available"
    if not installed:
        return "not_installed"
    if not health_ok:
        return "needs_rebuild" if health_code in ("E_WRONG_ARCH", "E_EXEC_FORMAT") else "needs_repair"
    if selftest is None:
        return "check_again"
    if not selftest.get("ok"):
        return "needs_rebuild" if (selftest.get("error") or {}).get("code") == "E_WRONG_ARCH" else "needs_repair"
    if selftest_stale(selftest, gpu_names):
        return "check_again"
    return "ready"


def _state(installed: bool, avail: Dict[str, Any], health: EngineHealth, selftest: Optional[dict],
           gpu_names: List[str]) -> str:
    return state_of(installed, avail["status"] == "blocked", health.ok, health.code, selftest, gpu_names)


@dataclass(frozen=True)
class Readiness:
    """Everything that decides one engine's state, gathered once: what is installed, what its start-up check and its last
    self-test recorded, and what this host allows. `state` is the contract's `EngineState`."""
    status: "EngineStatus"
    health: EngineHealth
    selftest: Optional[Dict[str, Any]]
    avail: Dict[str, Any]
    gpu_names: List[str]
    state: str

    @property
    def installed(self) -> bool:
        return bool(self.status.installed)

    @property
    def selftest_stale(self) -> bool:
        return selftest_stale(self.selftest, self.gpu_names)

    @property
    def selftest_age_s(self) -> Optional[float]:
        age = age_days((self.selftest or {}).get("finished_at"))
        return round(age * 86400, 1) if age is not None else None

    @property
    def usable(self) -> bool:
        """Installed and its program starts: ready, or only waiting for a fresh self-test. A screen can use it."""
        return self.state in ("ready", "check_again", "update_available")


def readiness(engine: "Engine", prefix: Path, system: Optional["SystemInfo"] = None, data_dir: Optional[Path] = None,
              probe: bool = True, refresh: bool = False) -> Readiness:
    """The one place an engine's state is decided (R10): the Engines page (`build_doc`), the top-bar status, Home and the
    component card all call this, so they cannot say Ready, Check again and Needs repair of one engine at once.
    `probe=True` is the card's rule: the recorded health check, else a live start-up probe cached in this process.
    `probe=False` reads stored records only (nothing is started), which is what a poll must do; the two differ only for
    an installed engine that has no record at all and whose program does not start.
    An engine that recorded nothing itself (no health check, no self-test) but whose install record says its program cannot
    start is taken at the installer's word, by both rules: that is the only thing recorded about it, and `refresh` (the person
    asking again) starts the program instead."""
    prefix = Path(prefix)
    status = engine.detect(prefix)
    selftest = recorded_selftest(engine, prefix, data_dir, status)
    health = None
    if status.installed and selftest is None and not refresh and recorded_health(engine, prefix, data_dir, status) is None:
        health = _installer_health(engine, prefix)
    if health is None:
        health = health_of(engine, prefix, data_dir, refresh, probe=probe)
    avail = availability(engine, system, prefix)
    gpu_names = [g.name for g in system.gpus] if system is not None else []
    return Readiness(status, health, selftest, avail, gpu_names, _state(status.installed, avail, health, selftest, gpu_names))


def smoke_test(engine: "Engine", rec: Optional[dict]) -> Optional[Dict[str, Any]]:
    """The contract's `SmokeTest` from a recorded self-test document; None when the engine was never tested."""
    if not rec:
        return None
    cat = load()
    error = rec.get("error") or {}
    if error.get("code") == "E_SELFTEST_UNAVAILABLE" and not has_selftest(engine.id):
        return {**not_run_smoke_test(engine), "detail": rec.get("sentence") or error.get("title") or "", "at": iso_z(rec.get("finished_at"))}
    decoded = None
    if error.get("code") in _rules_codes():
        health = rec.get("health") or {}
        dec = health.get("decoded") or {}
        decoded = {"code": error["code"], "library": dec.get("library"), "need": dec.get("need"), "have": dec.get("have")}
    return {"id": SMOKE_IDS.get(engine.id, f"{engine.id}-selftest"),
            "title": cat.text("engines.selftest.title", engine=engine.name),
            "status": "ok" if rec.get("ok") else "failed",
            "seconds": ((rec.get("docking") or {}).get("seconds") if rec.get("docking") else rec.get("seconds")),
            "detail": rec.get("sentence") or error.get("title") or "",
            "limits": limits_from_plan(rec.get("limits")) if rec.get("limits") else None,
            "decoded": decoded, "log_tail": list(rec.get("log_tail") or []), "at": iso_z(rec.get("finished_at")),      # the record keeps its own form
            "gpu": _gpu_name(rec)}


def _rules_codes() -> tuple:
    from .health import LOADER_CODES
    return LOADER_CODES


def not_run_smoke_test(engine: "Engine") -> Dict[str, Any]:
    """A `SmokeTest` with `status: 'not_run'`, for the probe-limits job's result event when no self-test exists."""
    return {"id": SMOKE_IDS.get(engine.id, f"{engine.id}-selftest"),
            "title": load().text("engines.selftest.title", engine=engine.name), "status": "not_run", "seconds": None,
            "detail": "", "limits": None, "decoded": None, "log_tail": [], "at": None, "gpu": None}


# ---- copy -----------------------------------------------------------------------------------------------------------
def card_copy(engine: "Engine") -> Dict[str, str]:
    """The five final sentences of the engine card (UX_SPEC 4.4)."""
    cat = load()
    base = f"engines.{engine.short}.card"
    values = {"per_bond": engine.torsional_term_kcal_per_bond}
    return {key: cat.text(f"{base}.{key}", **values) for key in ("what", "protein", "molecule", "score", "reads")}


def score_defs(engine: "Engine") -> Dict[str, Any]:
    """`{primary: ScoreDef, extras: ScoreDef[]}` with the catalogue's label and description per score."""
    cat = load()
    values = {"per_bond": engine.torsional_term_kcal_per_bond}
    defs = []
    for score in engine.scores():
        base = f"engines.{engine.short}.score.{score['key']}"
        defs.append({"key": score["key"], "label": cat.text(f"{base}.label"), "unit": score.get("unit", ""),
                     "direction": score["direction"], "description": cat.text(f"{base}.definition", **values),
                     "typical": score.get("typical"), "uncertainty_note": score.get("uncertainty_note"), "primary": bool(score.get("primary"))})
    primary = next((d for d in defs if d["primary"]), defs[0] if defs else None)
    strip = lambda d: {k: v for k, v in d.items() if k != "primary"}  # noqa: E731
    return {"primary": strip(primary) if primary else None, "extras": [strip(d) for d in defs if d is not primary]}


def citation(engine: "Engine") -> Dict[str, str]:
    cat = load()
    base = f"engines.{engine.short}.citation"
    return {"text": cat.text(f"{base}.text"), "bibtex": str(cat.get(f"{base}.bibtex")), "url": cat.text(f"{base}.url")}   # bibtex has braces: raw


def _notices(engine: "Engine", system: Optional["SystemInfo"], avail: Dict[str, Any], prefix: Optional[Path] = None) -> List[Dict[str, Any]]:
    out = [avail["notice"]] if avail["notice"] else []
    ctx = context_for(system, bool(prefix is not None and engine.brings_opencl(Path(prefix))))
    for n in _rules.check(engine.id, ctx):
        if n["code"] in _rules.ALWAYS.get(engine.id, ()) and all(n["code"] != o["code"] for o in out):
            out.append(n)
    return out


def _devices(engine: "Engine", system: Optional["SystemInfo"]) -> List[Dict[str, Any]]:
    """GPUs by their stable id (`gpu-<index>`, API_CONTRACT 2.8) with the index this engine would be given."""
    if system is None:
        return []
    return [{"id": f"gpu-{g.index}", "index_for_engine": engine.to_engine_index(g.index) if engine.device_kind == "index" else None}
            for g in system.gpus]


def pose_doc(engine: "Engine") -> Dict[str, Any]:
    cat = load()
    note_id = f"engines.{engine.short}.pose"
    return {"format": engine.pose_format, "collected": engine.pose_collected, "frame": engine.pose_frame,
            "note": cat.text(note_id) if cat.has(note_id) else None}


# ---- the document ---------------------------------------------------------------------------------------------------
def build_doc(engine: "Engine", prefix: Path, system: Optional["SystemInfo"] = None,
              data_dir: Optional[Path] = None, refresh: bool = False) -> Dict[str, Any]:
    cat = load()
    prefix = Path(prefix)
    ready = readiness(engine, prefix, system, data_dir, probe=True, refresh=refresh)
    status, selftest_rec, health, avail = ready.status, ready.selftest, ready.health, ready.avail
    limits = engine.limits(prefix, data_dir) if status.installed else unknown_limits()
    reads = engine.input_file_for(None, {})
    unverified = is_unverified(engine.id)
    blocked = avail["notice"]
    return {
        "id": engine.id, "name": engine.name, "component": engine.component, "capabilities": sorted(engine.capabilities),
        "installed": status.installed, "message": status.message,
        "version": _version(engine, health, selftest_rec, limits),
        "state": ready.state, "usable": ready.usable, "has_selftest": has_selftest(engine.id),
        "health": health.public(),
        "selftest": smoke_test(engine, selftest_rec), "selftest_stale": ready.selftest_stale,
        "verified": not unverified,
        "blocked": {"code": blocked["code"], "reason": blocked["title"]} if blocked else None,
        "runtime_model": engine.runtime_model,
        "ligand_formats": list(engine.ligand_formats), "receptor_format": engine.receptor_format,
        "reads_file": reads["format"], "reads_file_rule": engine.reads_file_rule(),
        "needs_box": engine.needs_box,
        "protein": {"treatment": engine.protein_treatment, "sentence": cat.text(f"engines.{engine.short}.card.protein")},
        "molecule": {"treatment": engine.molecule_treatment, "sentence": cat.text(f"engines.{engine.short}.card.molecule")},
        "card": card_copy(engine),
        "score": score_defs(engine),
        "limits": limits, "quality_bands": engine.quality_bands(),
        "torsional_term_kcal_per_bond": engine.torsional_term_kcal_per_bond,
        "device_index_base": engine.device_index_base if engine.device_kind == "index" else None,
        "device_kind": engine.device_kind,
        "devices": _devices(engine, system),
        "timing": engine.timing(selftest_rec),
        "presets": _presets.describe_presets(engine.id),
        "pose": pose_doc(engine),
        "notices": _notices(engine, system, avail, prefix),
        "citation": citation(engine), "licence": cat.text(f"engines.{engine.short}.licence"),
        "schema_url": f"/api/engines/{engine.id}/schema",
    }
