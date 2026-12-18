"""Campaign runner: executes engines over a ligand library on a backend, with honest pause, stop and resume.

What a run records, always (UX_SPEC 6.1, 11.6): the concrete seed each engine ran with (generated when none
was given), the engine versions its health probe printed, the preparation tool versions, the host and GPU, the
exact argument lists, per-engine expected totals and counts, the stage, and the flexibility facts of every
result (the written `BRANCH` count and what the engine confirmed). Batch engines are fed in batches bucketed by
free-bond count and sized so a batch lasts a few minutes, so progress, pause and stop have a useful granularity;
per-molecule progress comes from the engine's own log lines when the adapter can read them.

Stages are the contract's (API_CONTRACT 8.3): `queued`, `prep`, `engine` (with `current_engine`), `rank`,
`finished`; events are the run scope of API_CONTRACT 11.2. The audit gate (FX-7) sits in `_run_engine`: a
molecule Ligandry prepared without an audit record is failed with `AUDIT_MISSING`, never docked.
"""

from __future__ import annotations

import json
import os
import random
import re
import subprocess
import threading
import time
from bisect import bisect_left
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Collection, Deque, Dict, List, Optional, Sequence, Tuple

from . import natz
from .backends import Backend, CancelledError, LocalBackend
from .dlg import NOT_CONVERGED_REASONS, ended_at_limit
from .engines import REGISTRY, BatchEngine, BatchSpec, Box, JobSpec, Ligand, Result
from .engines.autodock_gpu import count_branches
from .messages import text as message_text
from .paths import get_data
from .plan import limits as plan_limits
from .plan.presets import bucket_overlay
from .prep.stage import EngineInputs, prepare_inputs
from .prep.tools import PrepError, find_tool
from .runstore import RunStore, worked_seconds

Event = Dict[str, Any]
_SAFE = re.compile(r"[^A-Za-z0-9_.-]")

DEFAULT_FREE_BOND_BUCKETS = (8, 15, 24)      # UX_SPEC 4.4 effort bands: up to 8, 9 to 15, 16 to 24, 25 or more
DEFAULT_BATCH_SECONDS = 180.0                # a batch should last about 2 to 5 minutes (UX_SPEC 4.7, managed)
MIN_BATCH, MAX_BATCH = 10, 1000
PROGRESS_WRITE_S = 1.0                       # the run document takes a progress write about once a second per engine
RATE_WINDOW_S = 60.0                         # measured rate over the last minute (UX_SPEC 6.1)
ETA_MIN_SAMPLES, ETA_MIN_SECONDS = 20, 30.0  # an ETA is shown only after 20 samples or 30 s
_HOST_TTL_S = 60.0
STAGES = ("queued", "prep", "engine", "rank", "finished")
NOT_CONVERGED = {"evaluation_cap": "the evaluation limit was reached before the search converged",
                 "generation_cap": "the generation limit was reached before the search converged"}
assert tuple(NOT_CONVERGED) == NOT_CONVERGED_REASONS


def search_census(rows: Sequence[Dict[str, Any]]) -> Tuple[int, int]:
    """(searches the engine explained, those that ended at a limit) over the finished rows of a run.

    Only rows whose engine said why it stopped count: AutoDock-GPU writes the counters, other engines do not, so a screen
    of engines that say nothing is never reported as converged or unconverged.
    """
    explained = capped = 0
    for row in rows:
        at_limit = ended_at_limit((row.get("meta") or {}).get("stop")) if row.get("status") == "done" else None
        if at_limit is not None:
            explained += 1
            capped += at_limit
    return explained, capped


def _iso(ts: Optional[float]) -> Optional[str]:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sanitize_ligand_names(ligands: List[Ligand]) -> Tuple[List[Ligand], Dict[str, str]]:
    """Return ligands with filesystem-safe unique names plus a safe->original map.

    Engines embed ligand names in file paths and CLI arguments, so names from user libraries
    (spaces, slashes, quotes, unicode) are normalised once, at the boundary.
    """
    used: Dict[str, int] = {}
    safe_ligands, back = [], {}
    for lig in ligands:
        base = _SAFE.sub("_", lig.name).strip("._") or "ligand"
        n = used.get(base, 0)
        used[base] = n + 1
        safe = base if n == 0 else f"{base}__{n}"
        back[safe] = lig.name
        safe_ligands.append(replace(lig, name=safe))
    return safe_ligands, back


@dataclass
class EngineRun:
    engine_id: str
    params: Dict[str, Any] = field(default_factory=dict)
    workers: int = 1                       # concurrent per-ligand jobs (ignored by batch engines)
    batch_size: Optional[int] = None       # fixed ligands per batch; None sizes batches from the estimate
    executable: Optional[Path] = None      # override auto-detected executable
    timeout: Optional[float] = None        # seconds per job / batch
    batch_seconds: float = DEFAULT_BATCH_SECONDS
    seconds_per_ligand: Optional[float] = None   # the plan's estimate when it has one (its evidence stays in the plan)
    buckets: Sequence[int] = DEFAULT_FREE_BOND_BUCKETS
    skip: Dict[str, str] = field(default_factory=dict)   # original ligand name -> reason chosen by the user
    seeds: List[int] = field(default_factory=list)       # the plan's seeds (the first one runs; the rest are recorded)
    # The answer to "the molecules a sampled audit did not check turn out to exceed this engine's limit" (the plan's `audit.remaining_policy`):
    # `skip_and_list` skips them for this engine when the run finds them over (`Campaign._found_over_the_limit`); `fail_visibly` and None send them
    # to the engine, whose own refusal fills their rows.
    remainder_policy: Optional[str] = None
    # The values of each band of free bonds when the Plan shows different ones per band (AutoDock-GPU's presets): band number (`buckets` says where
    # the bands end) -> the settings of that band. The batches of a band run with `params_for`; `params` stay the engine's own (the maps, the device,
    # the seed) and the dominant band's values. Empty: every molecule of the engine runs with `params`.
    bucket_params: Dict[int, Dict[str, Any]] = field(default_factory=dict)

    def params_for(self, base: Dict[str, Any], bucket: int) -> Dict[str, Any]:
        """`base` (the prepared parameters of the engine) with the values of band `bucket`: the same function the Plan builds its command per band with."""
        return bucket_overlay(base, self.bucket_params, bucket)


class ProgressMeter:
    """Done counts with a measured rate (molecules per second over the last minute) and an ETA from timestamps only."""

    def __init__(self, total: int, done: int = 0):
        self.total, self.done = total, done
        self._samples: Deque[Tuple[float, int]] = deque()
        self._t0 = time.monotonic()
        self._lock = threading.Lock()

    def add(self, n: int) -> None:
        with self._lock:
            self.done += n
            self._samples.append((time.monotonic(), n))

    def payload(self) -> Dict[str, Any]:
        with self._lock:
            now = time.monotonic()
            while self._samples and now - self._samples[0][0] > RATE_WINDOW_S:
                self._samples.popleft()
            elapsed = now - self._t0
            window = min(RATE_WINDOW_S, elapsed) or 1e-9
            count = sum(n for _, n in self._samples)
            rate = count / window if count else None
            eta = None
            if rate and (len(self._samples) >= ETA_MIN_SAMPLES or elapsed >= ETA_MIN_SECONDS):
                eta = round((self.total - self.done) / rate, 1)
            return {"done": self.done, "total": self.total, "rate": rate, "rate_per_s": rate, "eta_s": eta,
                    "eta_evidence": "measured_here" if eta is not None else None, "elapsed_s": round(elapsed, 1)}


class BatchPlanner:
    """Batch sizes so a batch lasts about `target` seconds: from the plan's estimate, else measured on the way."""

    def __init__(self, target: float, estimate: Optional[float], fixed: Optional[int], *, packet_limit: Optional[int] = None):
        self.target, self.estimate, self.fixed = target, estimate, fixed
        self.packet_limit = packet_limit
        self._measured: Dict[int, float] = {}        # bucket -> seconds per ligand
        self._any: Optional[float] = None

    @classmethod
    def for_engine(cls, run: EngineRun) -> "BatchPlanner":
        # Match the worker wire format in apps/pilot/compute_pool/contract.py.
        # Split long lists at packet boundaries while retaining the requested
        # smaller batches, including on a stand-alone hosted workstation.
        pool = os.environ.get("LIGANDRY_HOSTED") == "1" and os.environ.get("LIGANDRY_POOL_SOCKET")
        limit = {"cellgemma": 2, "autodock-gpu": 32}.get(run.engine_id) if pool else None
        return cls(run.batch_seconds, run.seconds_per_ligand, run.batch_size, packet_limit=limit)

    def size(self, bucket: int, remaining: int) -> int:
        if self.packet_limit:
            remaining = min(remaining, self.packet_limit)
        if self.fixed:
            return min(self.fixed, remaining)
        per = self._measured.get(bucket) or self._any or self.estimate
        if per is None:
            return min(MIN_BATCH, remaining)          # a pilot batch: the first batch tells us the rate
        return max(MIN_BATCH, min(MAX_BATCH, int(self.target / max(per, 1e-6)), remaining)) if remaining > MIN_BATCH else remaining

    def observe(self, bucket: int, n: int, seconds: float) -> None:
        if n > 0 and seconds > 0:
            self._measured[bucket] = seconds / n
            self._any = seconds / n

    def seconds_per_ligand(self, bucket: int) -> Optional[float]:
        return self._measured.get(bucket) or self._any or self.estimate


_host_cache: Dict[str, Any] = {}


def host_info() -> Dict[str, Any]:
    """OS, CPU and GPUs of this machine for the run document (cached briefly: `nvidia-smi` is a process)."""
    now = time.monotonic()
    if _host_cache and now - _host_cache["at"] < _HOST_TTL_S:
        return _host_cache["info"]
    try:
        from .system import detect
        info = detect()
        doc = {"os": info.os, "distro": info.distro, "arch": info.arch, "wsl": info.wsl, "cpu_count": info.cpu_count,
               "python": info.python,
               "gpus": [{"index": i, "name": g.name, "memory_mb": g.memory_mb, "driver": g.driver,
                         "compute_cap": g.compute_cap} for i, g in enumerate(info.gpus)]}
        for extra in ("glibc", "distro_version"):
            if hasattr(info, extra):
                doc[extra] = getattr(info, extra)
    except Exception as exc:                                     # noqa: BLE001  detection never blocks a run
        doc = {"error": f"host detection failed: {exc}"}
    _host_cache.update({"at": now, "info": doc})
    return doc


def host_fingerprint(doc: Dict[str, Any], prefix: Optional[Path] = None) -> Optional[Dict[str, Any]]:
    """The contract's `HostFingerprint` (API_CONTRACT 2.8) from the detection document the run stored."""
    if not doc or "error" in doc:
        return None
    gpus = doc.get("gpus") or []
    return {"glibc": doc.get("glibc"), "arch": doc.get("arch"), "gpus": [g.get("name") for g in gpus if isinstance(g, dict)],
            "driver": next((g.get("driver") for g in gpus if isinstance(g, dict) and g.get("driver")), None),
            "prefix": str(prefix) if prefix else "<ligandry>", "distro_version": doc.get("distro_version") or doc.get("distro")}


def tool_versions(prefix: Path) -> Dict[str, Any]:
    """Meeko and RDKit versions from the preparation environment (absent when the component is not installed)."""
    try:
        python = find_tool(prefix, "meeko-python")
    except PrepError:
        return {}
    try:
        out = subprocess.run([str(python), "-c", "import json, meeko, rdkit; print(json.dumps({'meeko': meeko.__version__, "
                              "'rdkit': rdkit.__version__}))"], capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
        return json.loads(out.stdout.strip().splitlines()[-1]) if out.returncode == 0 and out.stdout.strip() else {}
    except (OSError, subprocess.SubprocessError, ValueError):
        return {}


def takes_seed(engine: Any) -> bool:
    """Whether the engine has a `seed` parameter. The annotated schema is the authority; when its copy cannot be
    rendered (a catalogue gap in another stream), the structural annotation table answers, so a screen still gets a
    concrete, recorded seed instead of dying before it starts."""
    try:
        return "seed" in (engine.schema().get("properties") or {})
    except Exception:                                                # noqa: BLE001  the catalogue copy is incomplete
        try:
            from .engines.annotations import ANNOTATIONS
            return "seed" in ANNOTATIONS.get(engine.id, {})
        except Exception:                                            # noqa: BLE001
            return False


def make_notice(code: str, severity: str, title: str, *, cause: Optional[str] = None, effect: Optional[str] = None,
                raw: Optional[str] = None, subject: Optional[Dict[str, str]] = None, evidence: Optional[str] = None,
                persistent: bool = False, group: Optional[str] = None, **extra: Any) -> Dict[str, Any]:
    """One Notice of API_CONTRACT 2.3; `id` is the instance id (code plus subject), `code` the stable id."""
    ident = code if not subject else f"{code}:{subject.get('id')}"
    return {"id": ident, "code": code, "severity": severity, "title": title, "cause": cause, "effect": effect, "raw": raw,
            "subject": subject, "fixes": [], "evidence": evidence, "persistent": persistent, "group": group or code, **extra}


class Campaign:
    def __init__(self, store: RunStore, run_id: str, receptor: Path, ligands: List[Ligand],
                 engines: List[EngineRun], prefix: Path, workdir: Path, box: Optional[Box] = None,
                 backend: Optional[Backend] = None, on_event: Optional[Callable[[Event], None]] = None,
                 plan_id: Optional[str] = None, audits: Optional[Dict[str, Dict[str, Any]]] = None,
                 flexibility: Optional[Dict[str, Any]] = None, overrides: Optional[Dict[str, Dict[str, Any]]] = None,
                 reads_file: Optional[Dict[str, str]] = None, ligand_dir: Optional[Path] = None,
                 controls: Optional[Sequence[str]] = None, controls_first: bool = False,
                 control_roles: Optional[Dict[str, str]] = None, epoch_reason: str = "start",
                 plan: Optional[Dict[str, Any]] = None, conformer_seed: int = 42,
                 audited_by_plan: Optional[Collection[str]] = None):
        self.store, self.run_id, self.receptor = store, run_id, Path(receptor)
        self.ligands, self.back = sanitize_ligand_names(ligands)
        self.engines, self.prefix, self.workdir, self.box = engines, Path(prefix), Path(workdir), box
        self.backend = backend or LocalBackend(owner=run_id)       # the engine groups it starts are recorded as this screen's (F289)
        self.on_event = on_event or (lambda e: None)
        self.plan_id = plan_id
        self.plan = plan
        self.epoch_reason = epoch_reason
        self.conformer_seed = int(conformer_seed)
        self.audits: Dict[str, Dict[str, Any]] = dict(audits or {})      # original name -> flexibility audit (plan)
        # The molecules the plan itself checked. Every other molecule is what a sampled audit left to the run, and the answer to "what if they turn
        # out to exceed a limit" is about those alone: the Decisions the plan showed already answered it for the molecules it checked. A screen that
        # is continued has no audits in hand (they are read again from the files, run-prepared ones with them), so the plan's list travels with the
        # stored configuration; without one, the audits the plan handed over say the same.
        self.audited_by_plan = set(audited_by_plan) if audited_by_plan is not None else set(self.audits)
        self.flexibility, self.overrides = flexibility, dict(overrides or {})
        self.reads_file, self.ligand_dir = dict(reads_file or {}), (Path(ligand_dir) if ligand_dir else None)
        self.controls = set(controls or [])
        self.controls_first = bool(controls_first)
        self.control_roles: Dict[str, str] = dict(control_roles or {})
        if self.controls_first and self.controls:
            ctrl = [l for l in self.ligands if self.back[l.name] in self.controls]
            rest = [l for l in self.ligands if self.back[l.name] not in self.controls]
            self.ligands = ctrl + rest
        self.grid_spacing, self.ph = 0.375, 7.4          # AutoGrid spacing (A) and receptor protonation pH
        self.keep_waters: bool = False
        self.histidines: Dict[str, str] = {}
        self.retype: Dict[str, List[int]] = {}           # the plan's answer to ADG-NA-TZ: original name -> PDBQT serials to retype from NA to N
        self.retype_rule: Optional[str] = None           # ... or "recommended": every tertiary-amine and sulfonamide NA atom of every molecule
        self.retyped: Dict[str, List[int]] = {}          # what _prepare applied (the same, less the molecules whose file did not match)
        self._zinc_model: Optional[natz.ZincModel] = None    # the TZ atoms of the maps an AutoDock engine reads, when they draw NA atoms onto them
        self._zinc_engines: set = set()                  # the engines whose results are measured against it
        self.ligand_errors: Dict[str, str] = {}          # filled by _prepare: ligand -> why it could not be prepared
        self.ligand_error_codes: Dict[str, str] = {}
        self.engine_errors: Dict[str, str] = {}          # filled by _prepare: engine -> why it cannot run
        self.engine_inputs: Dict[str, EngineInputs] = {}
        self.cleaned_receptor: Optional[Path] = None
        self.free_bonds: Dict[str, Optional[int]] = {}   # safe name -> BRANCH lines of the prepared PDBQT
        self.seeds: Dict[str, Dict[str, Any]] = {}
        self.versions: Dict[str, Any] = {}
        self.commands: Dict[str, List[str]] = {}
        self._bands_noted: set = set()                   # (engine, band of free bonds) whose values and command the run document already holds
        self.stopped_batch: Optional[Dict[str, Any]] = None
        self._supplied = {l.name for l in self.ligands if "pdbqt" in l.files}   # user-prepared files (I7)
        self._counts: Dict[str, Dict[str, int]] = {}
        self._engine_started: Dict[str, float] = {}
        self._cancel = threading.Event()
        self._keep_partial = True
        self._running = threading.Event()
        self._running.set()                # cleared from the moment a pause is asked for until it is lifted
        # One lock orders every control transition together with the control event it emits, so a stream never shows
        # `run.resumed` before the `run.paused` it answers, and none of them before `run.started` (API_CONTRACT 11.2).
        self._ctl = threading.RLock()
        self._announced = False            # `run.started` is out: control events may flow
        self._held: List[Tuple[str, Dict[str, Any]]] = []     # control events asked for before the run started
        self._pause_reached = False        # `paused` was stored and announced for the pause that is in force
        # What is in flight right now, for the answers of pause and stop (API_CONTRACT 8.6): the molecules a per-molecule
        # engine is working on, or the batch a batch engine is. Written by the workers, read by the API thread.
        self._unit_lock = threading.Lock()
        self._inflight: Dict[str, str] = {}      # safe name -> original name
        self._batch: Optional[Dict[str, Any]] = None
        self._eta_s: Optional[float] = None
        self._stage = "queued"
        self._current_engine: Optional[str] = None
        # How long this screen has worked, measured here with a monotonic clock (never the difference of two wall-clock
        # stamps, which a clock step bends and which counts a pause and the days between two sessions): earlier sessions
        # (stored), plus this one, less the time spent in a pause that was reached.
        self._clock: Callable[[], float] = time.monotonic
        self._clock_lock = threading.Lock()
        self._t_session: Optional[float] = None
        self._base_active_s = 0.0
        self._paused_s = 0.0
        self._pause_since: Optional[float] = None
        self._progress_written: Dict[str, float] = {}    # engine -> monotonic time of its last progress write into the run document
        self.thread: Optional[threading.Thread] = None   # set by whoever runs the campaign in a thread (api/runs.py)

    # ---- working time ------------------------------------------------------------------------
    def active_seconds(self) -> float:
        """Seconds this screen has worked so far, across its sessions, with the time paused left out."""
        with self._clock_lock:
            if self._t_session is None:
                return self._base_active_s
            now = self._clock()
            paused = self._paused_s + ((now - self._pause_since) if self._pause_since is not None else 0.0)
            return self._base_active_s + max(0.0, now - self._t_session - paused)

    def _begin_pause(self) -> None:
        with self._clock_lock:
            if self._pause_since is None:
                self._pause_since = self._clock()

    def _end_pause(self) -> None:
        with self._clock_lock:
            if self._pause_since is not None:
                self._paused_s += max(0.0, self._clock() - self._pause_since)
                self._pause_since = None

    # ---- control -----------------------------------------------------------------------------
    def stop(self, keep_partial: bool = True) -> Dict[str, Any]:
        """Ends now. Finished batches are kept; the in-flight batch is parsed for finished molecules when the engine
        supports it and `keep_partial` is true, otherwise discarded (redone on resume). A stop asked for before any
        molecule or batch is in flight discards nothing and says so (`discarding` is None)."""
        with self._ctl:
            discarding = self.discarding()
            if self._cancel.is_set():
                return {"discarding": discarding, "keep_partial": self._keep_partial}      # already stopping
            self._keep_partial = keep_partial
            waiting = self._waiting_now()
            self.store.set_paused(self.run_id, False)              # a stop supersedes a pause
            self.store.update_meta(self.run_id, stopping=True, pausing=None)     # the state first, then the event that reports it
            self._emit_control("run.stopping", waiting_for=waiting["text"], discarding=discarding, keep_partial=keep_partial)
            self._cancel.set()             # after the event: nothing the cancel causes can be announced before it
            self._running.set()            # release paused workers so they can exit
            self._end_pause()              # the screen works again (it is finishing)
        return {"discarding": discarding, "keep_partial": keep_partial}

    def discarding(self) -> Optional[Dict[str, Any]]:
        """What a stop would throw away right now: the batch in progress of a batch engine, or the molecules a
        per-molecule engine is working on (API_CONTRACT 8.6). None when nothing is in flight."""
        with self._unit_lock:
            if self._batch is not None:
                return {"engine": self._batch["engine"], "batch": self._batch["index"], "ligands": self._batch["count"]}
            if self._inflight and self._current_engine:
                return {"engine": self._current_engine, "batch": None, "ligands": len(self._inflight)}
        return None

    def pause(self) -> Dict[str, Any]:
        """Finish the molecule or batch in progress, then wait. Answers what it waits for in the engine's own terms
        (`apislow: aa`, `autodock-gpu: batch 2 of 5`); before the first molecule is in flight it says what the run is
        doing instead. Asking again, or asking a run that is stopping, changes nothing."""
        with self._ctl:
            waiting = self._waiting_now()
            if self._cancel.is_set() or not self._running.is_set():
                return {"waiting_for": waiting["text"], "eta_s": waiting["eta_s"]}
            self._running.clear()
            self._pause_reached = False
            self.store.update_meta(self.run_id, pausing={"waiting_for": waiting["text"], "eta_s": waiting["eta_s"]})
            self._emit_control("run.pausing", reason="user", eta_s=waiting["eta_s"], waiting_for_text=waiting["text"],
                               waiting_for={"engine": waiting["engine"], "batch": waiting["batch"], "ligand": waiting["ligand"]})
        return {"waiting_for": waiting["text"], "eta_s": waiting["eta_s"]}

    def resume(self) -> None:
        with self._ctl:
            if self._running.is_set():
                return                     # nothing was asked to pause: no event for a change that did not happen
            self._pause_reached = False
            self.store.set_paused(self.run_id, False)
            self.store.update_meta(self.run_id, pausing=None)
            self._running.set()
            self._end_pause()
            self._emit_control("run.resumed")

    @property
    def paused(self) -> bool:
        """A pause is in force: asked for, and perhaps not yet reached (the run document's `paused` says reached)."""
        return not self._running.is_set() and not self._cancel.is_set()

    @property
    def stopping(self) -> bool:
        return self._cancel.is_set()

    @property
    def waiting_for(self) -> str:
        return self._waiting_now()["text"]

    def _waiting_now(self) -> Dict[str, Any]:
        """What a pause would wait for and a stop would discard, as `{engine, batch, ligand, count, eta_s, text}`. The
        engine is always a real engine id (the first one before the engine stage), as the event contract has it."""
        with self._unit_lock:
            engine = self._current_engine
            if self._batch is not None:
                b = self._batch
                return {"engine": b["engine"], "batch": b["index"], "ligand": None, "count": b["count"], "eta_s": b["eta_s"],
                        "text": f"{b['engine']}: batch {b['index'] + 1} of {b['of']}"}
            if self._inflight and engine:
                names = list(self._inflight.values())
                return {"engine": engine, "batch": None, "ligand": names[0], "count": len(names), "eta_s": self._eta_s,
                        "text": f"{engine}: {names[0]}" if len(names) == 1 else f"{engine}: {len(names)} molecules"}
        if engine:
            unit = "batch" if isinstance(REGISTRY.get(engine), BatchEngine) else "molecule"
            return {"engine": engine, "batch": None, "ligand": None, "count": 0, "eta_s": None, "text": f"{engine}: the next {unit}"}
        text = "the results to be ranked" if self._stage in ("rank", "finished") else "the molecules to be prepared"
        return {"engine": self.engines[0].engine_id if self.engines else None, "batch": None, "ligand": None, "count": 0,
                "eta_s": None, "text": text}

    def _pausing_meta(self) -> Optional[Dict[str, Any]]:
        """The run document's `pausing` while a pause is asked for and not yet reached (API_CONTRACT 8.3)."""
        if self._running.is_set() or self._pause_reached or self._cancel.is_set():
            return None
        waiting = self._waiting_now()
        return {"waiting_for": waiting["text"], "eta_s": waiting["eta_s"]}

    def _emit(self, type_: str, **data: Any) -> None:
        self.on_event({"type": type_, "run_id": self.run_id, **data})

    def _emit_control(self, type_: str, **data: Any) -> None:
        """Emit a control event (`run.pausing`, `run.paused`, `run.resumed`, `run.stopping`). One asked for before
        `run.started` went out is held and follows it, in the order it was asked: a stream always begins with
        `run.started` (API_CONTRACT 11.2). Call with `self._ctl` held."""
        if not self._announced:
            self._held.append((type_, data))
            return
        self._emit(type_, **data)

    def _announce_paused_if_idle(self) -> None:
        """`paused` is true once nothing is in flight: the run document says it (stored first) and `run.paused` follows.
        With several workers the pause is reached when the last molecule in flight has finished, never before: results
        that arrive while the page says Paused would be a lie."""
        with self._ctl:
            if self._pause_reached or self._running.is_set() or self._cancel.is_set():
                return
            with self._unit_lock:
                if self._inflight or self._batch is not None:
                    return
            self._pause_reached = True
            self._begin_pause()                                    # from here the screen is not working: its clock leaves this out
            self.store.set_paused(self.run_id, True)
            self.store.update_meta(self.run_id, pausing=None)
            self._emit_control("run.paused")

    def _gate(self) -> None:
        """Block while a pause is in force, between molecules and between batches. The state is stored when the pause
        is reached, so it is queryable and never inferred from events (UX_SPEC 6.1)."""
        while not self._cancel.is_set() and not self._running.is_set():
            self._announce_paused_if_idle()
            self._running.wait(0.1)

    def _set_stage(self, stage: str, engine: Optional[str] = None) -> None:
        self._stage, self._current_engine = stage, engine
        self.store.set_stage(self.run_id, stage)
        self.store.update_meta(self.run_id, current_engine=engine)

    def _note_discarded(self, engine_id: str) -> None:
        """A molecule of a per-molecule engine was cancelled in flight: it has no result and is redone on resume."""
        with self._unit_lock:
            sb = self.stopped_batch
            n = (sb["discarded"] if sb and sb.get("engine") == engine_id and sb.get("batch") is None else 0) + 1
            self.stopped_batch = {"engine": engine_id, "batch": None, "kept": 0, "discarded": n, "keep_partial": self._keep_partial}

    # ---- execution ---------------------------------------------------------------------------
    def run(self) -> str:
        expected = {e.engine_id: len(self.ligands) - len(e.skip) for e in self.engines}
        with self._clock_lock:                                     # read before `running` clears the finish time of an earlier session
            self._base_active_s = worked_seconds(self.store.get_run(self.run_id, with_names=False) or {}) or 0.0
            self._t_session = self._clock()
        self.store.set_status(self.run_id, "running")
        self.store.set_paused(self.run_id, False)                  # a pause belongs to the campaign that was asked to pause
        self._set_stage("prep")
        host = host_info()                                         # a process the first time: the screen already says it is running
        with self._ctl:
            # A pause or stop asked for while the run was being set up is in force: keep it in the document, announce
            # `run.started` first and then the control events that were held for it (API_CONTRACT 11.2).
            prior = self.store.counts_by_engine(self.run_id)
            self.store.update_meta(self.run_id, names=self.back, plan_id=self.plan_id, started=time.time(),
                                   host=host, expected=expected, total=len(self.ligands), stopping=self._cancel.is_set(),
                                   pausing=self._pausing_meta(), epoch_reason=self.epoch_reason, controls=sorted(self.controls),
                                   controls_first={"enabled": True, "phase": "queued", "controls": sorted(self.controls),
                                                   "controls_total": len(self.controls), "controls_done": 0,
                                                   "passed": None, "failed_controls": [], "roc_auc": None, "by_engine": {}}
                                   if (self.controls_first and self.controls) else None,
                                   engines={e.engine_id: {"state": "waiting", "done": prior.get(e.engine_id, {}).get("done", 0),
                                                          "failed": 0, "skipped": prior.get(e.engine_id, {}).get("skipped", 0),
                                                          "expected": expected[e.engine_id], "seeds": list(e.seeds)} for e in self.engines},
                                   funnel={"input": len(self.ligands)})
            self._emit("run.started", plan_id=self.plan_id, engines=[e.engine_id for e in self.engines],
                       total=len(self.ligands), expected=expected, epoch_reason=self.epoch_reason)
            self._announced = True
            held, self._held = self._held, []
            for type_, data in held:
                self._emit(type_, **data)
        try:
            if not self._cancel.is_set():                          # stopped before it began: nothing to prepare
                self._prepare()
            for er in self.engines:
                if self._cancel.is_set():
                    break
                self._run_engine(er)
        except Exception as exc:                                     # noqa: BLE001
            self._set_stage("finished")
            counts = self.store.counts(self.run_id)
            self.store.update_meta(self.run_id, finished=time.time(), funnel=self._funnel(), stopping=False, pausing=None,
                                   error=str(exc), summary=self.summary("failed", counts), active_s=self._worked_now())
            now = time.time()
            record_hash = self._finalize_record("failed", counts, self.summary("failed", counts), now)
            self.store.set_paused(self.run_id, False)                # a finished screen is not paused
            self.store.set_status(self.run_id, "failed", when=now)
            self._emit("run.stage", stage="finished", state="failed", engine=None, counts=self._funnel())
            self._emit("run.finished", status="failed", counts=self._funnel(), pairs=counts, error=str(exc), record_hash=record_hash,
                       summary=self.summary("failed", counts))
            raise
        status = "stopped" if self._cancel.is_set() else "done"
        extra: Dict[str, Any] = {"error": None}
        counts = self.store.counts(self.run_id)
        if status == "done" and counts["failed"] and not counts["done"]:
            status, extra = "failed", {"error": "no ligand succeeded"}      # every engine failed on every ligand
        self._set_stage("rank")
        self._emit("run.stage", stage="rank", state="done", engine=None, counts=self._funnel())
        summary = self.summary(status, counts)
        self.store.update_meta(self.run_id, finished=time.time(), stopped_batch=self.stopped_batch, funnel=self._funnel(),
                               stopping=False, pausing=None, summary=summary, error=extra.get("error"),
                               active_s=self._worked_now())
        self._set_stage("finished")
        now = time.time()
        record_hash = self._finalize_record(status, counts, summary, now)   # before the terminal status: a restart may follow at once
        self.store.set_paused(self.run_id, False)                    # a finished screen is not paused
        self.store.set_status(self.run_id, status, when=now)
        # the stage states of API_CONTRACT 11.2 are running, done, failed and skipped: a stopped screen did reach its end
        self._emit("run.stage", stage="finished", state="failed" if status == "failed" else "done", engine=None, counts=self._funnel())
        self._emit("run.finished", status=status, counts=self._funnel(), pairs=counts, record_hash=record_hash, summary=summary, **extra)
        return status

    def _worked_now(self) -> float:
        """The time this screen has worked, for the document: a pause still in force at the end is not work."""
        self._end_pause()
        return round(self.active_seconds(), 1)

    def _record_hash(self) -> Optional[str]:
        run = self.store.get_run(self.run_id, with_names=False) or {}
        return run.get("record_hash") or ((run.get("record") or {}).get("plan_hash"))

    def _finalize_record(self, status: str, counts: Dict[str, int], summary: str, finished: Optional[float] = None) -> Optional[str]:
        """The Record grows with what was observed (UX_SPEC 6.8, L9): the seeds that ran and the seeds the engines
        reported, versions, host and GPU, argument lists, timings, counts and every failure; then it gets its hash."""
        run = self.store.get_run(self.run_id, with_names=False) or {}
        meta = run.get("meta") or {}
        effective: Dict[str, List[int]] = {}
        failures = []
        for r in self.store.results(self.run_id):
            for s in ((r.get("meta") or {}).get("seeds") or []):
                if isinstance(s, int) and s not in effective.setdefault(r["engine"], []):
                    effective[r["engine"]].append(s)
            if r["status"] in ("failed", "skipped") or (r.get("flex") or {}).get("valid") is False:
                failures.append({"ligand": r["ligand"], "engine": r["engine"], "status": r["status"], "code": r.get("code"),
                                 "message": (r.get("error") or "")[:500]})
        engines_meta = meta.get("engines") or {}
        timeline = [{"stage": "prep", "engine": None, "seconds": (meta.get("prep") or {}).get("seconds")}]
        timeline += [{"stage": "engine", "engine": eid, "seconds": doc.get("seconds"), "status": doc.get("state")}
                     for eid, doc in engines_meta.items() if isinstance(doc, dict)]
        observed = {"status": status, "finished_at": _iso(finished or time.time()), "started_at": _iso(meta.get("started")), "counts": counts,
                    "active_s": meta.get("active_s"),               # the time the screen worked (monotonic clock, pauses left out)
                    "funnel": self._funnel(), "summary": summary, "seeds": self.seeds, "effective_seeds": effective,
                    "versions": self.versions, "host": meta.get("host"), "devices": meta.get("devices"),
                    "commands": {e: list(c) for e, c in self.commands.items()}, "timeline": timeline,
                    "stopped_batch": self.stopped_batch, "epoch_reason": self.epoch_reason,
                    "failures": failures[:1000], "failures_total": len(failures),
                    "molecules": len(self.ligands), "prep_failed": len(self.ligand_errors)}
        if os.environ.get("LIGANDRY_HOSTED") == "1" and os.environ.get("LIGANDRY_POOL_SOCKET"):
            # host/devices describe the coordinator. Keep the actual hardware,
            # runtime and arguments for each remotely executed unit separately.
            placements = {}
            for depth in ("*/*", "*/*/*"):
                for path in sorted(self.workdir.glob(depth + "/.ligandry-placement.json")):
                    try:
                        if path.is_symlink() or not path.is_file() or path.stat().st_size > 32768:
                            continue
                        item = json.loads(path.read_bytes())
                        unit = path.parent.relative_to(self.workdir)
                        if isinstance(item, dict) and item.get("engine") == unit.parts[0]:
                            placements[str(unit)] = item
                    except (OSError, ValueError):
                        continue
            if placements:
                observed["execution_nodes"] = placements
        if meta.get("bucket_runs"):                                  # what each band of free bonds ran with, where the Plan has different values per band
            observed["buckets"] = meta["bucket_runs"]
        if meta.get("retype"):                                       # what was applied, not only what the plan asked for (ligandry/natz.py)
            observed["retype"] = meta["retype"]
        if meta.get("zinc_model"):
            observed["zinc_model"] = {k: v for k, v in meta["zinc_model"].items() if k != "positions"} | {"tz_atoms": len(meta["zinc_model"].get("positions") or [])}
        try:
            return self.store.finalize_record(self.run_id, observed, status=status, finished=finished)
        except Exception:                                            # noqa: BLE001  the record never blocks finishing a run
            return self._record_hash()

    def summary(self, status: str, counts: Dict[str, int]) -> str:
        """The finished line (UX_SPEC 6.1): never 'completed successfully' when there were problems."""
        lead = {"done": "Finished", "stopped": "Stopped", "failed": "Nothing succeeded"}.get(status, status.capitalize())
        n = len(self.ligands)
        by_engine = self.store.counts_by_engine(self.run_id)
        parts = []
        for i, er in enumerate(self.engines):
            engine = REGISTRY.get(er.engine_id)
            name = engine.name if engine else er.engine_id
            done = by_engine.get(er.engine_id, {}).get("done", 0)
            parts.append(f"{done:,} of {n:,} molecules docked by {name}" if i == 0 else f"{done:,} by {name}")
        rows = self.store.results(self.run_id)
        problems = sum(1 for r in rows if r["status"] in ("failed", "skipped") or (r.get("flex") or {}).get("valid") is False)
        explained, capped = search_census(rows)
        hit_gated = False
        if self.controls and rows:
            from .results import control_kind, enrichment_metrics, score_metadata
            main_eng = self.engines[0].engine_id if self.engines else None
            main_rows = [r for r in rows if r["engine"] == main_eng] if main_eng else rows
            by_lig = {r["ligand"]: r for r in main_rows}
            binders = [c for c in self.controls if control_kind(self.control_roles.get(c), listed=True) == "binder"]
            failed_ctrls = [
                c for c in binders
                if (by_lig.get(c) or {}).get("status") != "done"
                or (by_lig.get(c) or {}).get("score") is None
                or ((by_lig.get(c) or {}).get("flex") or {}).get("valid") is False
            ]
            ctrl_scored = [
                (c, float(by_lig[c]["score"]), control_kind(self.control_roles.get(c), listed=True) == "binder")
                for c in self.controls
                if c in by_lig and by_lig[c].get("status") == "done" and by_lig[c].get("score") is not None
                and (by_lig[c].get("flex") or {}).get("valid") is not False
            ]
            direction = score_metadata(main_eng).get("direction", "lower_better") if main_eng else "lower_better"
            ctrl_scored.sort(key=lambda item: (item[1] if direction == "lower_better" else -item[1], item[0]))
            enr = enrichment_metrics([item[2] for item in ctrl_scored], scores=[item[1] for item in ctrl_scored], direction=direction) if ctrl_scored else None
            auc_val = (enr.get("roc_auc") or {}).get("value") if isinstance(enr, dict) else None
            hit_gated = bool(failed_ctrls or (isinstance(auc_val, (int, float)) and auc_val <= 0.5))
        # Never "No problems." over searches that stopped at a limit or failed control validation.
        if not problems:
            if capped:
                tail = "No failures."
            elif hit_gated:
                tail = "No failures; hit calls withheld by control validation."
            else:
                tail = "No problems."
        else:
            tail = f"{problems:,} has problems." if problems == 1 else f"{problems:,} have problems."
        if capped:
            tail += (f" {capped:,} of {explained:,} {'search' if explained == 1 else 'searches'} ended at the search limit, not at the "
                     "engine's convergence test, so the best pose and score can change with a larger search budget.")
        return f"{lead}: {', '.join(parts)}. {tail}" if parts else f"{lead}. {tail}"

    def _funnel(self) -> Dict[str, int]:
        """The run-level funnel of API_CONTRACT 8.3 from the stored rows: every molecule lands in exactly one bucket
        after `prepared`/`prep_failed` (docked, failed, skipped, not_attempted)."""
        rows = self.store.results(self.run_id)
        by_ligand: Dict[str, set] = {}
        for r in rows:
            by_ligand.setdefault(r["ligand"], set()).add(r["status"] if (r.get("flex") or {}).get("valid", True) else "failed")
        names = [self.back[l.name] for l in self.ligands]
        docked = sum(1 for n in names if "done" in by_ligand.get(n, set()))
        failed = sum(1 for n in names if "done" not in by_ligand.get(n, set()) and "failed" in by_ligand.get(n, set()))
        skipped = sum(1 for n in names if by_ligand.get(n) and by_ligand[n] <= {"skipped"})
        not_attempted = sum(1 for n in names if not by_ligand.get(n))
        return {"input": len(self.ligands), "prepared": len(self.ligands) - len(self.ligand_errors),
                "prep_failed": len(self.ligand_errors), "docked": docked, "failed": failed, "skipped": skipped,
                "not_attempted": not_attempted}

    def _resolve_model_inputs(self) -> None:
        # An audited screen can contain both the cleaned structure and a PDBQT
        # prepared for docking. Keep each engine on the exact file it consumes,
        # including when a mixed screen is resumed from its own stored inputs.
        if self.cleaned_receptor is not None:
            for key in ("dynamicbind", "boltz2"):
                if key in self.engine_inputs:
                    self.engine_inputs[key].receptor = self.cleaned_receptor
        if "boltz2" in self.engine_inputs and os.environ.get("LIGANDRY_HOSTED") == "1":
            # The hosted process cannot load executable JIT code from writable
            # caches. Use the upstream eager path and record this in its inputs.
            self.engine_inputs["boltz2"].params["no_kernels"] = True

    def _prepare(self) -> None:
        """Prepare receptor, grid maps and ligand files for the engines that will run (see prep.stage)."""
        pairs = []
        for er in self.engines:
            engine = REGISTRY.get(er.engine_id)
            if engine is None:
                raise ValueError(f"Unknown engine '{er.engine_id}'")
            if self.backend.local and not (er.executable or engine.detect(self.prefix).executable):
                continue                                             # not installed: _run_engine reports it, no point preparing
            pairs.append((engine, er.params))
        self._emit("run.stage", stage="prep", state="running", engine=None, counts={"input": len(self.ligands)})
        needs_maps = any("needs_grid_maps" in e.capabilities and not p.get("maps_fld") for e, p in pairs)
        needs_receptor = any(e.receptor_format == "pdbqt" for e, _ in pairs) or needs_maps
        self._emit("prep.started", ligands=len(self.ligands), receptor=needs_receptor,
                   maps="build" if needs_maps else "none")
        t0 = time.monotonic()
        grid_root = self.prefix / "cache" / "grids"
        seen_live: set = set()

        by_name = {lig.name: lig for lig in self.ligands}

        def on_ligand(event: Dict[str, Any]) -> None:
            name = event.get("name")
            original = self.back.get(name, name)
            seen_live.add(name)
            self._emit("prep.ligand", name=original, safe_name=name, ok=event.get("ok", False), free_bonds=event.get("free_bonds"),
                       flags=list(event.get("flags") or []), seconds=event.get("seconds") or 0.0, error=event.get("error"),
                       source=event.get("source") or self._source_kind(by_name.get(name)), chunk=event.get("chunk", 0))

        prepared = prepare_inputs(pairs, self.receptor, self.ligands, self.box, self.prefix, self.workdir,
                                  log=lambda m: self._emit("log", engine="prep", ligand="", line=m),
                                  spacing=self.grid_spacing, ph=self.ph, flexibility=self.flexibility,
                                  overrides=self.overrides, reads_file=self.reads_file, ligand_dir=self.ligand_dir,
                                  on_ligand=on_ligand, seed=self.conformer_seed,
                                  keep_waters=self.keep_waters, histidines=self.histidines or None)
        self._apply_retype(prepared)
        self.ligands = prepared.ligands
        self.ligand_errors, self.engine_errors = prepared.ligand_errors, prepared.engine_errors
        self.ligand_error_codes = dict(getattr(prepared, "ligand_error_codes", {}) or {})
        self.engine_inputs = prepared.engine_inputs
        self._resolve_model_inputs()
        self._collect_audits(prepared)
        prep_seconds = dict(getattr(prepared, "prep_seconds", {}) or {})
        for lig in self.ligands:
            self.free_bonds[lig.name] = count_branches(lig.files["pdbqt"]) if "pdbqt" in lig.files else None
            original = self.back[lig.name]
            error = self.ligand_errors.get(lig.name)
            audit = self.audits.get(original) or {}
            if lig.name in seen_live:
                continue                                             # already announced while it was prepared
            self._emit("prep.ligand", name=original, safe_name=lig.name, free_bonds=self.free_bonds[lig.name],
                       flags=list(audit.get("flags", [])), seconds=prep_seconds.get(lig.name) or 0.0, ok=error is None, error=error,
                       source=(audit.get("source") or {}).get("kind") or self._source_kind(lig), chunk=0)
        self._emit_receptor_and_maps(needs_receptor, needs_maps, grid_root, prepared)
        by_reason: Dict[str, int] = {}
        for name, reason in self.ligand_errors.items():
            code = self.ligand_error_codes.get(name) or reason
            by_reason[code] = by_reason.get(code, 0) + 1
        self.versions["tools"] = tool_versions(self.prefix)
        self._record_grid_provenance()
        self._record_zinc_model()
        counts = {"input": len(self.ligands), "prepared": len(self.ligands) - len(self.ligand_errors),
                  "prep_failed": len(self.ligand_errors)}
        seconds = round(time.monotonic() - t0, 2)
        self.store.update_meta(self.run_id, funnel=counts, versions=self.versions,
                               prep={"seconds": seconds, "engine_errors": dict(self.engine_errors),
                                     "reused": list(getattr(prepared, "reused", []) or [])})
        flagged = sum(1 for a in self.audits.values() if a.get("flags"))
        rigid = sum(1 for a in self.audits.values() if "RIGID_BODY" in (a.get("flags") or []))
        self._emit("prep.finished", by_reason=[{"code": c, "count": n} for c, n in sorted(by_reason.items())],
                   ligand_errors=len(self.ligand_errors), engine_errors=dict(self.engine_errors), flagged=flagged,
                   rigid_bodies=rigid, seconds=seconds)
        self._emit("run.stage", stage="prep", state="done", engine=None, counts=counts)

    def _source_kind(self, lig: Optional[Ligand]) -> str:
        """Where a molecule came from, as a FlexAudit source kind (API_CONTRACT 2.x), for a molecule whose audit does not
        say: a supplied PDBQT, a SMILES, a sequence, else a structure file."""
        if lig is not None and lig.name in self._supplied:
            return "supplied_pdbqt"
        if lig is not None and lig.smiles:
            return "smiles"
        if lig is not None and lig.sequence:
            return "sequence"
        return "structure_3d"

    def _emit_receptor_and_maps(self, needs_receptor: bool, needs_maps: bool, grid_root: Path, prepared: Any) -> None:
        """`prep.receptor` and `prep.maps` with the seconds each took (API_CONTRACT 11.2: a number). The seconds are what `prepare_inputs`
        measured with a monotonic clock around the work itself (`Prepared.receptor_seconds`, `maps_seconds`), also the time until a tool gave
        up: never a difference of file times and wall-clock marks, which a clock that steps back (a WSL2 host re-syncing its own) or a file
        system on another clock turns into nonsense. Work that an earlier attempt or the cache already did took (next to) no time in this
        run, and `prepared.maps_built` says whether AutoGrid ran, so a cache hit is `cached` whatever its folder's mtime says."""
        if needs_receptor:
            prepared_dir = self.workdir / "prep" / "receptor"
            pdbqt = next(iter(sorted(prepared_dir.glob("*.pdbqt"))), None) if prepared_dir.is_dir() else None
            failed = next((e for e in self.engine_errors.values() if "receptor" in e), None)
            sha = None
            if pdbqt is not None:
                import hashlib
                sha = hashlib.sha256(pdbqt.read_bytes()).hexdigest()
            hydrogens = "kept"
            try:
                from .prep.receptor import has_hydrogens
                hydrogens = "kept" if has_hydrogens(self.receptor) else "added"
            except Exception:                                        # noqa: BLE001  a PDBQT receptor needs no reading
                pass
            self._emit("prep.receptor", status="failed" if failed and pdbqt is None else "done", hydrogens=hydrogens,
                       seconds=round(getattr(prepared, "receptor_seconds", 0.0), 2), sha256=sha, error=failed if pdbqt is None else None)
        if needs_maps:
            failed = next((e for e in self.engine_errors.values() if "grid" in e or "box" in e), None)
            used = [i.params.get("maps_fld") for i in self.engine_inputs.values() if i.params.get("maps_fld")]
            key = Path(used[0]).parent.name if used else None
            size = None
            if key and (grid_root / key).is_dir():
                size = sum(p.stat().st_size for p in (grid_root / key).iterdir() if p.is_file())
            built = key is not None and bool(getattr(prepared, "maps_built", False))
            self._emit("prep.maps", status="failed" if failed else ("built" if built else "cached"), key=key,
                       seconds=round(getattr(prepared, "maps_seconds", 0.0), 2), bytes=size, error=failed)

    def _collect_audits(self, prepared: Any) -> None:
        """Flexibility audits: from the plan, from the preparation layer when it returns them, or from `<name>.flex.json`."""
        for name, audit in (getattr(prepared, "audits", None) or {}).items():
            self.audits.setdefault(self.back.get(name, name), audit)
        for lig in self.ligands:
            original = self.back[lig.name]
            if original in self.audits:
                continue
            for directory in ([self.ligand_dir] if self.ligand_dir else []) + [self.workdir / "prep" / "ligands"]:
                path = Path(directory) / f"{lig.name}.flex.json"
                if path.is_file():
                    try:
                        self.audits[original] = json.loads(path.read_text())
                        break
                    except ValueError:
                        pass

    def _record_grid_provenance(self) -> None:
        for engine_id, inputs in self.engine_inputs.items():
            fld = inputs.params.get("maps_fld")
            meta = Path(fld).parent / "meta.json" if fld else None
            if meta and meta.is_file():
                try:
                    self.versions.setdefault("autogrid", json.loads(meta.read_text()).get("provenance", {}))
                except ValueError:
                    pass

    # ---- the AutoDock4Zn NA-TZ artefact (ligandry/natz.py) ------------------------------------------------------
    def _apply_retype(self, prepared: Any) -> None:
        """Write the retype the plan names (NA to N, atom by atom) into a copy of each molecule's PDBQT, and say so in the run.

        The copy lives in the run's own folder: the molecule's prepared file, its audit and the library are not touched. A serial that is not an
        NA atom of the file (the molecule was prepared again with other settings) fails that molecule visibly with `RETYPE_MISMATCH`: no other
        atom is retyped and the file is not docked as it was. Nothing is retyped for a molecule the plan did not name.
        """
        self.retyped = {}
        if not self.retype and not self.retype_rule:
            return
        directory = self.workdir / "prep" / "retyped"
        note = f"chosen in plan {self.plan_id}" if self.plan_id else "chosen by you"
        failed: Dict[str, str] = {}
        merged: List[Ligand] = []
        for lig in prepared.ligands:
            original = self.back.get(lig.name, lig.name)
            source = lig.files.get("pdbqt")
            serials = sorted(self.retype.get(original) or [])
            if self.retype_rule == "recommended" and source is not None:        # the rule reaches every molecule, audited at planning time or not
                serials = sorted(set(serials) | {a.serial for a in natz.ligand_na_atoms(Path(source)) if a.recommended})
            if not serials or source is None:
                merged.append(lig)
                continue
            try:
                text = natz.retype_pdbqt(Path(source).read_text(errors="ignore"), serials, note)
            except (natz.RetypeError, OSError) as exc:
                failed[original] = str(exc)
                prepared.ligand_errors[lig.name] = (f"the retype of {'atom' if len(serials) == 1 else 'atoms'} {', '.join(str(s) for s in serials)} "
                                                    f"from NA to N does not fit the prepared molecule ({exc})")
                prepared.ligand_error_codes[lig.name] = "RETYPE_MISMATCH"
                same = lig.path is not None and Path(lig.path) == Path(source)         # a Ligand registers its `path` under its own format again
                merged.append(replace(lig, files={k: v for k, v in lig.files.items() if k != "pdbqt"}, path=None if same else lig.path))
                continue
            directory.mkdir(parents=True, exist_ok=True)
            target = directory / f"{lig.name}.pdbqt"
            target.write_text(text)
            self.retyped[original] = sorted(int(s) for s in serials)
            same = lig.path is not None and Path(lig.path) == Path(source)
            merged.append(replace(lig, files={**lig.files, "pdbqt": target}, path=target if same else lig.path))
        prepared.ligands = merged
        record = {"from": natz.NA_TYPE, "to": natz.RETYPE_TO, "molecules": len(self.retyped), "atoms": sum(len(s) for s in self.retyped.values()),
                  "rule": self.retype_rule, "sha256": natz.retype_sha256(self.retyped), "failed": len(failed)}
        if self.retyped or failed:
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "retype.json").write_text(json.dumps({**record, "plan_id": self.plan_id, "applied": self.retyped, "refused": failed},
                                                              indent=1, sort_keys=True))
            self.store.update_meta(self.run_id, retype={**record, "file": "prep/retyped/retype.json",
                                                        "entries": [{"ligand": n, "atoms": s} for n, s in list(self.retyped.items())[:50]]})

    def _record_zinc_model(self) -> None:
        """Keep the TZ pseudo-atoms of the maps an AutoDock engine reads in the run, so that every result can be measured against them later.

        Only maps that draw an NA atom onto a TZ count (their parameter file lists the NA-TZ term, or there is no parameter file to say it does
        not); an engine without TZ maps records nothing and its results carry no NA-TZ reading.
        """
        self._zinc_model, self._zinc_engines = None, set()
        for engine_id, inputs in self.engine_inputs.items():
            if getattr(REGISTRY.get(engine_id), "metal_treatment", None) != "plain_ion":
                continue
            fld = inputs.params.get("maps_fld")
            receptor = Path(inputs.receptor) if inputs.receptor else None
            model = natz.zinc_model_of_maps(Path(fld), receptor if receptor is not None and receptor.suffix.lower() == ".pdbqt" else None) if fld else None
            if model is None or not model.draws_na or not model.positions:
                continue
            if self._zinc_model is None:
                self._zinc_model = model
                self.store.update_meta(self.run_id, zinc_model=model.snapshot())
            self._zinc_engines.add(engine_id)

    def _with_na_tz(self, res: Result) -> Result:
        """The NA-TZ reading of a finished AutoDock-GPU result (its top pose and its pool of poses) joins what is stored with it."""
        model = self._zinc_model
        if model is None or res.error is not None or res.pose_path is None or res.engine not in self._zinc_engines:
            return res
        from .poses import _dlg_path
        dlg = _dlg_path({"pose_path": str(res.pose_path)})
        readings = natz.dlg_readings(dlg, model.positions) if dlg is not None else {}
        if not readings:
            return res
        details = dict((res.extras or {}).get("_details") or {})
        original = self.back.get(res.ligand, res.ligand)
        details["na_tz"] = natz.result_stat(readings, details.get("best_run"), len(model.positions), retyped=self.retyped.get(original, ()))
        return replace(res, extras={**(res.extras or {}), "_details": details})

    def _announce_na_tz(self, res: Result, subject: Dict[str, str], stat: Dict[str, Any]) -> None:
        """A heads-up for a top pose that an NA atom holds within `natz.CAPTURE_A` of a TZ (the stored reading says which atom and how near)."""
        top = stat.get("top") or {}
        if not top.get("captured"):
            return
        self._announce(make_notice(
            "ADG-NA-TZ-CAPTURE", "heads_up", message_text("engines.ADG-NA-TZ-CAPTURE.title", distance=f"{top['min_distance_A']:.2f}", atom=top["atom"]),
            cause=message_text("engines.ADG-NA-TZ-CAPTURE.cause"),
            effect=message_text("engines.ADG-NA-TZ-CAPTURE.effect", near=stat["pool_near"], pool=stat["pool"], reach=f"{natz.NEAR_A:g}"),
            subject=subject, evidence="measured_here", persistent=True), res.engine)

    # ---- results -----------------------------------------------------------------------------
    def _flex(self, res: Result) -> Dict[str, Any]:
        """Flexibility that travels with the score (FX-9): written count, what the engine confirmed, audit facts, flags."""
        written = self.free_bonds.get(res.ligand)
        audit = self.audits.get(self.back.get(res.ligand, res.ligand)) or {}
        counts = audit.get("counts") or {}
        extras = res.extras or {}
        engine_count = extras.get("ligand_rotatable_bonds", extras.get("rotatable_bonds"))
        if engine_count is not None:
            confirmed: Dict[str, Any] = {"value": int(engine_count), "basis": "engine"}
        elif written is not None:
            confirmed = {"value": written, "basis": "estimated", "reason": f"{res.engine} does not report this"}
        else:
            confirmed = {"basis": "not_applicable", "reason": "this engine decides how the molecule moves"}
        flags = list(audit.get("flags", []))
        if res.ligand in self._supplied and not audit:
            flags.append("SUPPLIED_FILE_UNAUDITED")
        valid = True
        if res.error is None and written is not None and engine_count is not None and int(engine_count) != written:
            flags.append("ENGINE_DISAGREES")
            valid = False
        flex = {"mode": (audit.get("options") or {}).get("mode", "flexible"),
                "free_bonds": written, "engine_confirmed": confirmed,
                "rdkit": counts.get("rdkit_strict"), "frozen_by_user": counts.get("frozen_by_user", len([
                    b for b in audit.get("bonds", []) if b.get("state") == "frozen" and b.get("reason") == "user"]) if audit else None),
                "torsional_term_kcal": extras.get("torsional_term_kcal"),
                "penalty_per_free_bond": (audit.get("penalty_kcal") or {}).get("per_free_bond"),
                "options_hash": audit.get("options_hash"), "flags": flags, "valid": valid,
                "basis": "audit" if audit else ("file" if written is not None else "engine")}
        return flex

    def _save(self, res: Result, batch: Optional[int] = None) -> None:
        if getattr(self, "_capture_results", None) is not None:
            self._capture_results.append((getattr(self, "_active_seed", None), res, batch))
            return
        res = self._with_na_tz(res)
        flex = self._flex(res)
        original = self.back.get(res.ligand, res.ligand)
        row = self.store.save_result(self.run_id, replace(res, ligand=original), batch=batch, flex=flex)
        tally = self._counts.setdefault(res.engine, {"done": 0, "failed": 0, "skipped": 0})
        tally[row["status"]] = tally.get(row["status"], 0) + 1
        subject = {"kind": "ligand", "id": original}
        for notice in (row["meta"].get("notices") or []):
            notice = {**make_notice(notice.get("code") or notice.get("id"), notice.get("severity", "heads_up"), notice.get("title") or notice.get("id"),
                                    cause=notice.get("cause"), effect=notice.get("effect"), raw=notice.get("raw"), subject=subject,
                                    evidence=notice.get("evidence"), persistent=bool(notice.get("persistent", True))),
                      **{k: v for k, v in notice.items() if k not in ("id", "code", "severity", "title", "cause", "effect", "raw", "subject", "fixes", "evidence", "persistent", "group")}}
            self._announce(notice, res.engine)
        if row["status"] == "done" and isinstance(row["meta"].get("na_tz"), dict):
            self._announce_na_tz(res, subject, row["meta"]["na_tz"])
        stop = row["meta"].get("stop") if isinstance(row["meta"].get("stop"), dict) else None
        if row["status"] == "done" and stop and stop.get("reason") in NOT_CONVERGED:
            counters = ", ".join(f"{k} {stop[k]:,}" for k in ("evals_performed", "evals_set", "generations_used", "generations_max")
                                 if isinstance(stop.get(k), int))
            self._announce(make_notice("ADG-NOT-CONVERGED", "heads_up", NOT_CONVERGED[stop["reason"]],
                                       cause=f"The engine's own counters: {counters}." if counters else None,
                                       effect="The best score and pose can change with a larger search budget, in either direction.",
                                       raw=str(stop.get("text")), subject=subject, evidence="measured_here", persistent=True), res.engine)
        invalid = None
        if not flex["valid"]:
            invalid = "ENGINE_DISAGREES"
            self._announce(make_notice("ENGINE_DISAGREES", "invalid", "The engine moved a different number of free bonds than Ligandry wrote.",
                                       cause=f"The engine used {flex['engine_confirmed']['value']} free bonds; Ligandry wrote {flex['free_bonds']}.",
                                       effect="This score is not valid and is left out of every ranking.", subject=subject,
                                       evidence="measured_here", persistent=True,
                                       text=f"The engine used {flex['engine_confirmed']['value']} free bonds; Ligandry wrote {flex['free_bonds']}. "
                                            "This score is not valid."), res.engine)
        self._emit("result", engine=res.engine, ligand=original, status=row["status"], score=res.score, error=res.error,
                   code=row["code"], score_figure=self._score_figure(row, res.engine), invalid=invalid,
                   flex={"free_bonds": flex["free_bonds"], "engine_confirmed": flex["engine_confirmed"].get("value"),
                         "basis": {"engine": "engine", "estimated": "estimated"}.get(flex["engine_confirmed"].get("basis"), "n/a"),
                         "flags": flex["flags"]})

    def _announce(self, notice: Dict[str, Any], engine: str) -> None:
        """Store a notice and put it on the notices lane (UX_SPEC 6.1): the structured object plus the flat fields v1 readers used."""
        self.store.add_notice(self.run_id, notice, engine=engine)
        self._emit("notice", notice=notice, id=notice.get("code") or notice["id"], code=notice.get("code"), severity=notice["severity"],
                   subject=notice.get("subject"), text=notice.get("text") or notice.get("title"), raw=notice.get("raw"), engine=engine)

    def _score_figure(self, row: Dict[str, Any], engine: str) -> Dict[str, Any]:
        from .results import _score_figure, score_metadata
        run_ctx = {"config": {"engines": [{"engine_id": e.engine_id, "params": dict(e.params)} for e in self.engines]}}
        meta = score_metadata(engine, run=run_ctx, row=row)
        fig = _score_figure(row, engine, meta)
        if meta.get("label") and "label" not in fig:
            fig = {**fig, "label": meta["label"]}
        return fig

    def _fail_all(self, engine_id: str, ligands: List[Ligand], msg: str, code: str = "ENGINE_FAILED",
                  batch: Optional[int] = None) -> None:
        for lig in ligands:
            self._save(Result(lig.name, engine_id, error=msg, extras={"_details": {"code": code}}), batch=batch)

    def _engine_state(self, engine_id: str, state: str, progress: Optional[Dict[str, Any]] = None, **more: Any) -> None:
        tally = self._counts.get(engine_id, {"done": 0, "failed": 0, "skipped": 0})
        doc = {"state": state, **tally, **more}
        if progress is not None:
            doc["progress"] = progress
        # `active_s` rides along so a screen that dies keeps the work time measured up to its last write
        self.store.update_meta(self.run_id, engines={engine_id: doc}, active_s=round(self.active_seconds(), 1))

    # ---- engines -----------------------------------------------------------------------------
    def _seed(self, engine: Any, er: EngineRun) -> None:
        """A concrete seed for every engine that takes one, recorded whether the user gave it or not (L9)."""
        if not takes_seed(engine):
            self.seeds[er.engine_id] = {"value": None, "source": "engine_has_no_seed_parameter", "planned": list(er.seeds)}
            return
        if er.params.get("seed") is None and er.seeds:
            er.params["seed"] = int(er.seeds[0])
            self.seeds[er.engine_id] = {"value": er.params["seed"], "source": "plan", "planned": list(er.seeds)}
        elif er.params.get("seed") is None:
            er.params["seed"] = random.SystemRandom().randrange(1, 2 ** 31 - 1)
            self.seeds[er.engine_id] = {"value": er.params["seed"], "source": "generated", "planned": [er.params["seed"]]}
        else:
            self.seeds[er.engine_id] = {"value": er.params["seed"], "source": "given", "planned": list(er.seeds) or [er.params["seed"]]}

    def _free_bond_limit(self, engine: Any) -> Optional[int]:
        """The most free bonds `engine` takes, from what the program already knows about it and never by probing the binary: the engine's own
        account of its limits (`Engine.limits`), else what is stored or tabulated for it (`plan.limits.engine_limits`, where the plan read the limit
        it printed). None when neither says: nothing is skipped for a limit nobody knows."""
        asks = (lambda: (engine.limits(self.prefix, get_data()) or {}).get("max_torsions"),
                lambda: getattr(plan_limits.engine_limits(self.prefix, get_data(), engine.id), "max_torsions", None))
        for ask in asks:
            try:
                limit = ask()
            except Exception:                                        # noqa: BLE001  a limit that cannot be read is a limit nobody knows
                continue
            if isinstance(limit, int) and limit > 0:
                return limit
        return None

    def _found_over_the_limit(self, engine: Any, er: EngineRun) -> Dict[str, str]:
        """The molecules to skip for `engine` because the run found them over its free-bond limit and the person chose `skip_and_list` for them
        (F257): original name -> the reason, which names the numbers.

        Only what a sampled audit left to the run can be "found" over a limit now: the molecules the plan checked had their Decisions, and what
        those answered stands (a molecule the person let fail visibly goes to the engine, whatever the rest of the screen does). Only an engine
        that reads the prepared PDBQT (its free bonds are the BRANCH records written), and only against a limit the program already knows
        (`_free_bond_limit`). When no limit is known nothing is skipped: the engine refuses what it refuses, in its own words.
        """
        if er.remainder_policy != "skip_and_list":
            return {}
        inputs = self.engine_inputs.get(er.engine_id)
        if inputs is None or inputs.reads_file != "pdbqt":
            return {}
        limit = self._free_bond_limit(engine)
        if limit is None:
            return {}
        over: Dict[str, str] = {}
        for lig in self.ligands:
            original, free = self.back[lig.name], self.free_bonds.get(lig.name)
            if free is None or free <= limit or original in self.audited_by_plan or original in er.skip or lig.name in self.ligand_errors:
                continue
            over[original] = message_text("results.SKIPPED_BY_CHOICE.over_limit", free=free, engine=engine.name, limit=limit)
        return over

    def _run_engine(self, er: EngineRun) -> None:
        engine = REGISTRY.get(er.engine_id)
        if engine is None:
            raise ValueError(f"Unknown engine '{er.engine_id}'")
        prior_counts = self.store.counts_by_engine(self.run_id).get(er.engine_id) or {}
        self._counts[er.engine_id] = {"done": int(prior_counts.get("done", 0)), "failed": 0,
                                      "skipped": int(prior_counts.get("skipped", 0))}
        self._engine_started[er.engine_id] = time.monotonic()
        self._set_stage("engine", er.engine_id)
        self._seed(engine, er)
        settled = self.store.settled_pairs(self.run_id)
        over_the_limit = self._found_over_the_limit(engine, er)
        for lig in self.ligands:
            original = self.back[lig.name]
            if original in er.skip and (original, er.engine_id) not in settled:
                self.store.mark_skipped(self.run_id, original, er.engine_id, er.skip[original], code="SKIPPED_BY_CHOICE")
                self._counts[er.engine_id]["skipped"] += 1
                settled.add((original, er.engine_id))
            elif original in over_the_limit and (original, er.engine_id) not in settled:      # one skipped in an earlier session is settled: not written again
                self.store.mark_skipped(self.run_id, original, er.engine_id, over_the_limit[original], code="SKIPPED_BY_CHOICE")
                self._counts[er.engine_id]["skipped"] += 1
                settled.add((original, er.engine_id))
        pending = [l for l in self.ligands if (self.back[l.name], er.engine_id) not in settled]
        total = len(self.ligands) - len(er.skip) - len(over_the_limit)
        if over_the_limit:                                           # the run document and the page count what the engine is given, as for the planned skips
            self.store.update_meta(self.run_id, expected={er.engine_id: total})
        meter = ProgressMeter(total, done=total - len(pending))
        self.store.update_meta(self.run_id, seeds=self.seeds)
        self._engine_state(er.engine_id, "running", expected=total, pending=len(pending), seeds=self.seeds[er.engine_id].get("planned", []))
        self._emit("run.stage", stage="engine", state="running", engine=er.engine_id, counts={"done": meter.done, "total": total})
        self._emit("engine.started", engine=er.engine_id, total=total, pending=len(pending), seed=self.seeds[er.engine_id],
                   seeds=[s for s in [self.seeds[er.engine_id].get("value")] if s is not None], batches=None,
                   version=self.versions.get(er.engine_id), device=self._device_label(er))
        if not pending:                                              # fully resumed: nothing to launch or probe
            self._finish_engine(er.engine_id, "done", meter)
            return
        exe = er.executable or engine.detect(self.prefix).executable
        if exe is None:
            self._fail_all(er.engine_id, pending, "engine not installed", code="ENGINE_NOT_INSTALLED")
            self._finish_engine(er.engine_id, "not_installed", meter)
            return
        if er.engine_id in self.engine_errors:                       # receptor or grid preparation failed for this engine
            msg = self.engine_errors[er.engine_id]
            self._fail_all(er.engine_id, pending, msg, code="PREP_FAILED")
            self._finish_engine(er.engine_id, "prep_failed", meter, message=msg)
            return
        env: Optional[Dict[str, str]] = None
        if self.backend.local:
            # Fail once with a diagnosis instead of once per ligand with a loader error.
            health = engine.health(self.prefix, exe)
            self.versions[er.engine_id] = health.version
            self.store.update_meta(self.run_id, versions=self.versions, engines={er.engine_id: {"version": health.version}})
            if not health.ok:
                msg = f"engine not runnable: {health.message}"
                self._fail_all(er.engine_id, pending, msg, code="ENGINE_UNHEALTHY")
                self._finish_engine(er.engine_id, "unhealthy", meter, message=msg)
                return
            env = engine.environment(self.prefix) or None
        inputs = self.engine_inputs.get(er.engine_id) or EngineInputs(self.receptor, dict(er.params))
        if self.seeds[er.engine_id]["value"] is not None:          # the prepared params predate the generated seed
            inputs.params["seed"] = er.params["seed"]
        from .poses import engine_receptor_provenance
        rec_path = inputs.receptor or self.receptor
        rec_text = rec_path.read_text(errors="ignore") if rec_path and Path(rec_path).is_file() else None
        rec_prov = engine_receptor_provenance(er.engine_id, receptor_text=rec_text)
        self.store.update_meta(self.run_id, engines={er.engine_id: dict(rec_prov)})
        runnable: List[Ligand] = []
        for lig in pending:                                          # each engine reads its own preparation of a ligand
            if "needs_smiles" in engine.capabilities and not lig.smiles:
                why = self.ligand_errors.get(lig.name, "no SMILES available")
                self._save(Result(lig.name, er.engine_id, error=f"ligand preparation failed: {why}",
                                  extras={"_details": {"code": self.ligand_error_codes.get(lig.name, "PREP_FAILED")}}))
                continue
            formats = inputs.ligand_formats or engine.ligand_formats
            if formats:
                path = inputs.ligand_files.get(lig.name) or lig.file_for(formats)
                if path is None:
                    why = self.ligand_errors.get(lig.name, f"no {formats[0]} structure available")
                    self._save(Result(lig.name, er.engine_id, error=f"ligand preparation failed: {why}",
                                      extras={"_details": {"code": self.ligand_error_codes.get(lig.name, "PREP_FAILED")}}))
                    continue
                if lig.name not in self._supplied and self.back[lig.name] not in self.audits:
                    # FX-7: a file Ligandry wrote without its audit record never reaches an engine.
                    self._save(Result(lig.name, er.engine_id, error="no flexibility audit for this molecule: not docked",
                                      extras={"_details": {"code": "AUDIT_MISSING"}}))
                    continue
                lig = replace(lig, path=path)
            runnable.append(lig)
        if len(pending) - len(runnable):                             # failed preparations count as settled work
            meter.add(len(pending) - len(runnable))
            self._progress(er.engine_id, meter, "batch" if isinstance(engine, BatchEngine) else "per_ligand")
        device = {"index": er.params.get("device"), "all": bool(er.params.get("all_devices")),
                  "index_base": getattr(engine, "device_index_base", None)}
        self.store.update_meta(self.run_id, devices={er.engine_id: device}, engines={er.engine_id: {"device": self._device_label(er)}})

        if takes_seed(engine) and len(er.seeds) > 1 and runnable:
            self._run_multi_seed(engine, er, exe, runnable, env, inputs, meter)
        elif isinstance(engine, BatchEngine):
            run_doc = self.store.get_run(self.run_id, with_names=False) or {}
            run_meta = run_doc.get("meta") or {}
            crashed = bool(run_meta.get("reconciled") and not run_meta.get("stopped_batch"))
            engine_wdir = self.workdir / er.engine_id
            if crashed and hasattr(engine, "parse_partial") and engine_wdir.is_dir() and runnable:
                salvaged_names: set = set()
                for bdir in sorted(engine_wdir.glob("batch_*")):
                    if not bdir.is_dir():
                        continue
                    rem = [l for l in runnable if l.name not in salvaged_names]
                    if not rem:
                        break
                    for res in engine.parse_partial(BatchSpec(inputs.receptor, rem, bdir, self.box, dict(inputs.params)), None):  # type: ignore[attr-defined]
                        self._save(res)
                        salvaged_names.add(res.ligand)
                if salvaged_names:
                    runnable = [l for l in runnable if l.name not in salvaged_names]
                    meter.add(len(salvaged_names))
                    self._progress(er.engine_id, meter, "batch")
            if self.controls_first and self.controls:
                ctrl_runnable = [l for l in runnable if self.back[l.name] in self.controls]
                lib_runnable = [l for l in runnable if self.back[l.name] not in self.controls]
                next_batch = 0
                if ctrl_runnable:
                    self.store.update_meta(self.run_id, controls_first={"phase": "controls", "engine": er.engine_id})
                    self._emit("run.stage", stage="controls_first", state="running", engine=er.engine_id,
                               counts={"done": 0, "total": len(self.controls)})
                    next_batch = self._run_batches(engine, er, exe, ctrl_runnable, env, inputs, meter)
                self._finish_controls_phase(er)
                if lib_runnable and not self._cancel.is_set():
                    self.store.update_meta(self.run_id, controls_first={"phase": "library", "engine": er.engine_id})
                    self._run_batches(engine, er, exe, lib_runnable, env, inputs, meter, batch_offset=next_batch)
            elif runnable:
                self._run_batches(engine, er, exe, runnable, env, inputs, meter)
        else:
            def job(lig: Ligand) -> None:
                self._gate()
                if self._cancel.is_set():
                    return
                if self._run_one(engine, er, exe, lig, env, inputs):     # a molecule that was cancelled in flight is not done
                    meter.add(1)
                    self._progress(er.engine_id, meter, "per_ligand")

            if self.controls_first and self.controls:
                ctrl_runnable = [l for l in runnable if self.back[l.name] in self.controls]
                lib_runnable = [l for l in runnable if self.back[l.name] not in self.controls]
                if ctrl_runnable:
                    self.store.update_meta(self.run_id, controls_first={"phase": "controls", "engine": er.engine_id})
                    self._emit("run.stage", stage="controls_first", state="running", engine=er.engine_id,
                               counts={"done": 0, "total": len(self.controls)})
                    with ThreadPoolExecutor(max_workers=max(1, er.workers)) as pool:
                        list(pool.map(job, ctrl_runnable))
                self._finish_controls_phase(er)
                if lib_runnable and not self._cancel.is_set():
                    self.store.update_meta(self.run_id, controls_first={"phase": "library", "engine": er.engine_id})
                    with ThreadPoolExecutor(max_workers=max(1, er.workers)) as pool:
                        list(pool.map(job, lib_runnable))
            else:
                with ThreadPoolExecutor(max_workers=max(1, er.workers)) as pool:
                    list(pool.map(job, runnable))
        status = "stopped" if self._cancel.is_set() else "done"
        message = None
        if status == "stopped" and self.stopped_batch and self.stopped_batch["engine"] == er.engine_id:
            sb = self.stopped_batch
            if sb.get("seeds_planned"):
                message = (f"{sb['discarded']} molecule(s) had not run all {sb['seeds_planned']} seeds yet and will be redone, "
                           "with every seed, on resume")
            elif sb.get("batch") is None:
                message = f"{sb['discarded']} molecule(s) were in progress and will be redone on resume"
            else:
                message = (f"kept {sb['kept']} finished molecule(s) of the batch in progress; "
                           f"{sb['discarded']} will be redone on resume")
        self._finish_engine(er.engine_id, status, meter, message=message)

    def _run_multi_seed(
        self,
        engine: Any,
        er: EngineRun,
        exe: Path,
        runnable: List[Ligand],
        env: Optional[Dict[str, str]],
        inputs: EngineInputs,
        meter: ProgressMeter,
    ) -> None:
        """Execute all `er.seeds` for multi-seed replicates and aggregate median/SD/pose-stability."""
        from .replicates import pose_atoms_from_result, pose_stability, score_stats
        from .results import score_metadata

        seed_list = [int(s) for s in er.seeds]
        direction = score_metadata(er.engine_id).get("direction", "lower_better")

        def run_subset_across_seeds(subset: List[Ligand]) -> None:
            if not subset:
                return
            per_lig: Dict[str, List[Tuple[int, Result, Optional[int]]]] = {l.name: [] for l in subset}
            for s in seed_list:
                if self._cancel.is_set():
                    break
                seed_inputs = EngineInputs(inputs.receptor, {**inputs.params, "seed": s}, inputs.ligand_formats, inputs.ligand_files)
                seed_meter = ProgressMeter(len(subset), done=0)
                captured: List[Tuple[int, Result, Optional[int]]] = []
                self._capture_results = captured
                self._active_seed = s
                self._seed_subdir = f"seed_{s}"
                try:
                    if isinstance(engine, BatchEngine):
                        self._run_batches(engine, er, exe, subset, env, seed_inputs, seed_meter)
                    else:
                        def job(lig: Ligand) -> None:
                            self._gate()
                            if self._cancel.is_set():
                                return
                            self._run_one(engine, er, exe, lig, env, seed_inputs)

                        with ThreadPoolExecutor(max_workers=max(1, er.workers)) as pool:
                            list(pool.map(job, subset))
                finally:
                    self._capture_results = None
                    self._active_seed = None
                    self._seed_subdir = None
                for cap_seed, res, batch in captured:
                    per_lig.setdefault(res.ligand, []).append((cap_seed if cap_seed is not None else s, res, batch))

            control_spread: Dict[str, float] = {}
            by_lig_summary: Dict[str, Dict[str, Any]] = {}
            saved = 0
            for lig in subset:
                entries = per_lig.get(lig.name) or []
                original = self.back.get(lig.name, lig.name)
                if len(entries) < len(seed_list):
                    # A stop ended the seed loop before every planned seed had run for this molecule. Statistics over the seeds
                    # that did run are not the replicate result the record claims (`seeds` is the whole plan), so nothing is
                    # saved: the molecule stays unsettled and Continue docks it again with every seed.
                    continue
                samples = []
                pose_lists = []
                valid_entries: List[Tuple[int, Result, Optional[int]]] = []
                for s, res, batch in entries:
                    details = dict((res.extras or {}).get("_details") or {})
                    flex = self._flex(res)
                    is_ok = res.error is None and res.score is not None and flex.get("valid", True)
                    samples.append({
                        "seed": s,
                        "score": res.score,
                        "status": "done" if res.error is None else "failed",
                        "stop": details.get("stop"),
                        "valid": flex.get("valid", True),
                    })
                    if is_ok:
                        valid_entries.append((s, res, batch))
                        if res.pose_path:
                            atoms = pose_atoms_from_result({"pose_path": str(res.pose_path), "engine": res.engine, "status": "done"}, 1, prefix=self.prefix)
                            if atoms:
                                pose_lists.append(atoms)

                s_stats = score_stats(samples)
                p_stats = pose_stability(pose_lists)
                rep_stats = {**s_stats, **p_stats}
                by_lig_summary[original] = rep_stats
                if original in self.controls and isinstance(s_stats.get("sd"), (int, float)):
                    control_spread[original] = float(s_stats["sd"])

                if valid_entries and s_stats.get("median") is not None:
                    med = float(s_stats["median"])
                    rep_seed, rep_res, rep_batch = min(
                        valid_entries,
                        key=lambda item: (abs(float(item[1].score or 0.0) - med), item[0]),
                    )
                else:
                    rep_seed, rep_res, rep_batch = entries[0]

                extras = dict(rep_res.extras or {})
                details = dict(extras.get("_details") or {})
                details["seeds"] = seed_list
                details["representative_seed"] = rep_seed
                details["replicate_seeds"] = [
                    {
                        "seed": s,
                        "score": res.score,
                        "status": "done" if res.error is None else "failed",
                        "stop": ((res.extras or {}).get("_details") or {}).get("stop"),
                    }
                    for s, res, _ in entries
                ]
                details["replicate_stats"] = rep_stats
                extras["_details"] = details
                final_res = replace(rep_res, extras=extras)
                self._save(final_res, batch=rep_batch)
                saved += 1
                meter.add(1)
                self._progress(er.engine_id, meter, "batch" if isinstance(engine, BatchEngine) else "per_ligand")

            if saved < len(subset) and self._cancel.is_set():
                self.stopped_batch = {"engine": er.engine_id, "batch": None, "kept": saved, "discarded": len(subset) - saved,
                                      "keep_partial": self._keep_partial, "seeds_planned": len(seed_list)}
            existing_run = self.store.get_run(self.run_id, with_names=False) or {}
            existing_meta = existing_run.get("meta") or {}
            existing_rep = (existing_meta.get("replicates") or {}).get(er.engine_id) or {}
            merged_by_ligand = {**dict(existing_rep.get("by_ligand") or {}), **by_lig_summary}
            if control_spread:
                existing_spread = dict(existing_meta.get("control_spread") or {})
                self.store.update_meta(self.run_id, control_spread={**existing_spread, **control_spread})
            self.store.update_meta(
                self.run_id,
                replicates={er.engine_id: {"n_seeds": len(seed_list), "seeds": seed_list, "direction": direction, "by_ligand": merged_by_ligand}},
            )

        if self.controls_first and self.controls:
            ctrl_runnable = [l for l in runnable if self.back[l.name] in self.controls]
            lib_runnable = [l for l in runnable if self.back[l.name] not in self.controls]
            if ctrl_runnable:
                self.store.update_meta(self.run_id, controls_first={"phase": "controls", "engine": er.engine_id})
                self._emit("run.stage", stage="controls_first", state="running", engine=er.engine_id,
                           counts={"done": 0, "total": len(self.controls)})
                run_subset_across_seeds(ctrl_runnable)
            self._finish_controls_phase(er)
            if lib_runnable and not self._cancel.is_set():
                self.store.update_meta(self.run_id, controls_first={"phase": "library", "engine": er.engine_id})
                run_subset_across_seeds(lib_runnable)
        else:
            run_subset_across_seeds(runnable)

    def _finish_controls_phase(self, er: EngineRun) -> None:
        """Evaluate Phase 1 controls before starting library molecules, persist status, and emit `run.stage`."""
        from .results import control_kind, enrichment_metrics, score_metadata
        rows = self.store.results(self.run_id, engine=er.engine_id)
        by_lig = {r["ligand"]: r for r in rows}
        ctrl_names = sorted(self.controls)
        failed_controls = [
            c for c in ctrl_names
            if (by_lig.get(c) or {}).get("status") != "done"
            or ((by_lig.get(c) or {}).get("flex") or {}).get("valid") is False
            or (by_lig.get(c) or {}).get("score") is None
        ]
        ctrl_done = [c for c in ctrl_names if c not in failed_controls]
        run_ctx = {"config": {"engines": [{"engine_id": e.engine_id, "params": dict(e.params)} for e in self.engines]}}
        meta = score_metadata(er.engine_id, run=run_ctx)
        direction = meta.get("direction", "lower_better")
        scored_ctrls = []
        for c in ctrl_done:
            r = by_lig[c]
            kind = control_kind(self.control_roles.get(c), listed=True)
            row_dir = r.get("direction") or direction
            scored_ctrls.append((c, float(r["score"]), kind == "binder", row_dir))
        if scored_ctrls:
            direction = scored_ctrls[0][3]
        scored_ctrls.sort(key=lambda item: (item[1] if direction == "lower_better" else -item[1], item[0]))
        enr = enrichment_metrics(
            [item[2] for item in scored_ctrls],
            scores=[item[1] for item in scored_ctrls],
            direction=direction,
        ) if scored_ctrls else None
        roc_auc = (enr.get("roc_auc") or {}).get("value") if enr else None
        passed = (not failed_controls) and (roc_auc is None or roc_auc > 0.5)
        engine_doc = {
            "engine": er.engine_id,
            "controls_total": len(ctrl_names),
            "controls_done": len(ctrl_done),
            "failed_controls": failed_controls,
            "roc_auc": roc_auc,
            "passed": passed,
        }
        existing_cf = ((self.store.get_run(self.run_id, with_names=False) or {}).get("meta") or {}).get("controls_first") or {}
        by_engine = dict(existing_cf.get("by_engine") or {})
        by_engine[er.engine_id] = engine_doc
        all_passed = all(bool(entry.get("passed")) for entry in by_engine.values())
        all_failed_controls = sorted({c for entry in by_engine.values() for c in (entry.get("failed_controls") or [])})
        aucs = [entry["roc_auc"] for entry in by_engine.values() if entry.get("roc_auc") is not None]
        agg_roc_auc = min(aucs) if aucs else None
        agg_done = len(ctrl_done) if len(by_engine) == 1 else max(0, len(ctrl_names) - len(all_failed_controls))
        summary_doc = {
            "enabled": True,
            "phase": "controls_done",
            "engine": er.engine_id,
            "controls": ctrl_names,
            "controls_total": len(ctrl_names),
            "controls_done": agg_done,
            "failed_controls": all_failed_controls,
            "roc_auc": agg_roc_auc,
            "passed": all_passed,
            "by_engine": by_engine,
        }
        self.store.update_meta(self.run_id, controls_first=summary_doc)
        self._emit(
            "run.stage",
            stage="controls_first",
            state="done" if passed else "failed",
            engine=er.engine_id,
            counts={"done": len(ctrl_done), "total": len(ctrl_names)},
            controls_passed=passed,
            failed_controls=failed_controls,
            roc_auc=roc_auc,
        )

    def _device_label(self, er: EngineRun) -> Optional[str]:
        if er.params.get("all_devices"):
            return "all"
        index = er.params.get("device")
        return None if index is None else str(index)

    def _finish_engine(self, engine_id: str, status: str, meter: ProgressMeter, message: Optional[str] = None) -> None:
        seconds = round(time.monotonic() - self._engine_started.get(engine_id, time.monotonic()), 2)
        self._engine_state(engine_id, status, progress=meter.payload(), message=message, seconds=seconds)
        self.store.update_meta(self.run_id, funnel=self._funnel())
        self._emit("run.stage", stage="engine", state=status if status in ("done", "failed", "skipped") else ("done" if status == "stopped" else "failed"),
                   engine=engine_id, counts={"done": meter.done, "total": meter.total})
        tally = dict(self._counts.get(engine_id, {"done": 0, "failed": 0, "skipped": 0}))
        self._emit("engine.finished", engine=engine_id, status=status, message=message, seconds=seconds,
                   counts={"done": tally.get("done", 0), "failed": tally.get("failed", 0), "skipped": tally.get("skipped", 0)})

    def _progress(self, engine_id: str, meter: ProgressMeter, source: str, **more: Any) -> None:
        payload = meter.payload()
        tally = self._counts.get(engine_id, {"done": 0, "failed": 0, "skipped": 0})
        # The event goes out for every molecule; the run document is rewritten (read, merged, written under the store lock)
        # at most once a second per engine, when the batches change, and at the end. A per-molecule write at 100,000
        # molecules held the store for the whole screen and made Stop, Pause and every snapshot queue behind it.
        now = time.monotonic()
        if "batches" in more or meter.done >= meter.total or now - self._progress_written.get(engine_id, -PROGRESS_WRITE_S) >= PROGRESS_WRITE_S:
            self._progress_written[engine_id] = now
            self._engine_state(engine_id, "running", progress=payload, **more)
        batch = more.get("batch")
        self._emit("engine.progress", engine=engine_id, source=source, **payload, failed=tally.get("failed", 0),
                   skipped=tally.get("skipped", 0), **{k: v for k, v in more.items() if k != "batch"},
                   batch=batch if isinstance(batch, dict) or batch is None else {"index": batch, "count": None, "started_at": None})

    def _logger(self, engine_id: str, tag: str, tail: deque, reader: Any = None,
                on_event: Optional[Callable[[Any], None]] = None) -> Callable[[str], None]:
        def log(line: str) -> None:
            tail.append(line)
            events = list(reader.feed(line)) if reader is not None else []
            current = getattr(reader, "current_ligand", None) if reader is not None else None
            self._emit("log", engine=engine_id, ligand=current or tag, batch=tag if current else None, line=line)
            for ev in events:
                if on_event:
                    on_event(ev)
        return log

    def _run_one(self, engine, er: EngineRun, exe: Path, lig: Ligand, env: Optional[Dict[str, str]],
                 inputs: EngineInputs) -> bool:
        """Dock one molecule. True when it ended with a result row (done or failed), False when a stop cancelled it
        in flight: it has no result, is counted as discarded, and is redone on resume."""
        wdir = (self.workdir / er.engine_id / self._seed_subdir / lig.name) if getattr(self, "_seed_subdir", None) else (self.workdir / er.engine_id / lig.name)
        tail: deque = deque(maxlen=15)
        original = self.back.get(lig.name, lig.name)
        with self._unit_lock:                                        # in flight from here: what pause waits for, stop discards
            self._inflight[lig.name] = original
            self._eta_s = er.seconds_per_ligand
        try:
            wdir.mkdir(parents=True, exist_ok=True)
            job = JobSpec(inputs.receptor, lig, wdir, self.box, dict(inputs.params))
            engine.prepare(job)
            cmd = engine.build_command(job, exe)
            if self.commands.setdefault(er.engine_id, cmd) is cmd:      # written once per engine, not once per molecule
                self.store.update_meta(self.run_id, commands=self.commands)
            cwd = engine.working_directory(job, exe)
            if os.environ.get("LIGANDRY_HOSTED") == "1":
                cwd = job.workdir
            rc = self.backend.run(cmd, cwd, env,
                                  self._logger(er.engine_id, lig.name, tail), self._cancel, er.timeout)
            if rc != 0:
                self._save(Result(lig.name, er.engine_id, error=f"exit {rc}: " + " | ".join(list(tail)[-3:]),
                                  extras={"_details": {"code": "ENGINE_EXIT", "exit_code": rc, "raw": "\n".join(tail)}}))
                return True
            self._save(engine.parse(job, "\n".join(tail)))
            return True
        except CancelledError:
            self._note_discarded(er.engine_id)
            return False
        except Exception as exc:                                    # noqa: BLE001  one bad ligand must not kill the run
            self._save(Result(lig.name, er.engine_id, error=f"{type(exc).__name__}: {exc}",
                              extras={"_details": {"code": "ENGINE_EXCEPTION"}}))
            return True
        finally:
            with self._unit_lock:
                self._inflight.pop(lig.name, None)

    def _bucket(self, engine: Any, er: EngineRun, lig: Ligand) -> int:
        """Free-bond band of a ligand for engines that read the prepared PDBQT; one band for every other engine."""
        if "pdbqt" not in (engine.ligand_formats or ()):
            return 0
        free = self.free_bonds.get(lig.name)
        return 0 if free is None else bisect_left(list(er.buckets), free)

    def _run_batches(self, engine: BatchEngine, er: EngineRun, exe: Path, pending: List[Ligand],
                     env: Optional[Dict[str, str]], inputs: EngineInputs, meter: ProgressMeter,
                     batch_offset: int = 0) -> int:
        groups: Dict[int, List[Ligand]] = {}
        for lig in pending:
            groups.setdefault(self._bucket(engine, er, lig), []).append(lig)
        planner = BatchPlanner.for_engine(er)
        planned = sum(-(-len(g) // planner.size(b, len(g))) for b, g in groups.items()) if pending else 0
        batches = {"done": 0, "planned": planned, "buckets": {str(b): len(g) for b, g in sorted(groups.items())},
                   "current_started_at": None}
        self._engine_state(er.engine_id, "running", batches=batches)
        idx = 0
        for bucket in sorted(groups):
            group, pos = groups[bucket], 0
            while pos < len(group):
                if self._cancel.is_set():
                    return batch_offset + idx
                self._gate()
                if self._cancel.is_set():
                    return batch_offset + idx
                chunk = group[pos:pos + planner.size(bucket, len(group) - pos)]
                per = planner.seconds_per_ligand(bucket)
                started_at = time.time()
                batches = {**batches, "current_started_at": started_at}
                self._engine_state(er.engine_id, "running", batches=batches)
                with self._unit_lock:                                # in flight from here: `apislow: batch 2 of 5`
                    self._batch = {"engine": er.engine_id, "index": batch_offset + idx, "of": batch_offset + max(batches["planned"], idx + 1), "count": len(chunk),
                                   "eta_s": round(per * len(chunk), 1) if per else None}
                try:
                    seconds = self._run_batch(engine, er, exe, chunk, batch_offset + idx, env, inputs, meter, bucket, started_at)
                finally:
                    with self._unit_lock:
                        self._batch = None
                if seconds is None:                                  # stopped inside this batch
                    return batch_offset + idx
                planner.observe(bucket, len(chunk), seconds)
                pos += len(chunk)
                idx += 1
                remaining = (len(group) - pos) + sum(len(groups[b]) for b in groups if b > bucket)
                batches = {**batches, "done": idx, "current_started_at": None,
                           "planned": idx + (-(-remaining // planner.size(bucket, remaining)) if remaining else 0)}
                self._progress(er.engine_id, meter, "batch", batches=batches)
        return batch_offset + idx

    def _run_batch(self, engine: BatchEngine, er: EngineRun, exe: Path, chunk: List[Ligand], idx: int,
                   env: Optional[Dict[str, str]], inputs: EngineInputs, meter: ProgressMeter,
                   bucket: int, started_at: Optional[float] = None) -> Optional[float]:
        """Dock one batch; returns the wall time in seconds, or None when the run was stopped during it."""
        wdir = (self.workdir / er.engine_id / self._seed_subdir / f"batch_{idx:05d}") if getattr(self, "_seed_subdir", None) else (self.workdir / er.engine_id / f"batch_{idx:05d}")
        tail: deque = deque(maxlen=15)
        reader = engine.log_reader() if hasattr(engine, "log_reader") else None
        done_before = meter.done
        batch_doc = {"index": idx, "count": len(chunk), "started_at": _iso(started_at or time.time())}

        def on_log_event(ev: Any) -> None:
            if ev.kind == "finished":
                meter.add(1)
                self._progress(er.engine_id, meter, "engine_log", batch=batch_doc)
            elif ev.kind == "notice" and ev.notice:
                pass                                                 # stored with the result when the batch is parsed

        try:
            params = er.params_for(inputs.params, bucket)                    # the values of this batch's band of free bonds, when the Plan has different ones per band
            batch = BatchSpec(inputs.receptor, chunk, wdir, self.box, {**params, "header": f"batch_{idx:05d}"})
            self._clear_stale_outputs(wdir, chunk)
            engine.prepare_batch(batch)
            job_like = JobSpec(inputs.receptor, chunk[0], wdir, self.box, batch.params)
            cmd = engine.build_batch_command(batch, exe)
            if self.commands.setdefault(er.engine_id, cmd) is cmd:          # written once per engine, not once per batch
                self.store.update_meta(self.run_id, commands=self.commands)
            self._note_band(er, bucket, params, cmd)
            t0 = time.monotonic()
            cwd = engine.working_directory(job_like, exe)
            if os.environ.get("LIGANDRY_HOSTED") == "1":
                cwd = job_like.workdir
            rc = self.backend.run(cmd, cwd, env,
                                  self._logger(er.engine_id, f"batch_{idx:05d}", tail, reader, on_log_event),
                                  self._cancel, er.timeout)
            seconds = time.monotonic() - t0
            if rc != 0:
                # A process that died (crash, out of memory, a timeout) may have finished molecules before it did: the engine
                # says which (`parse_partial`), they are kept, and only the rest fail. Its time says nothing about a good batch.
                kept = self._salvage_finished(engine, batch, reader, idx)
                self._fail_all(er.engine_id, [l for l in chunk if l.name not in kept],
                               f"exit {rc}: " + " | ".join(list(tail)[-3:]), code="ENGINE_EXIT", batch=idx)
                seconds = 0.0
            else:
                results = (engine.parse_batch(batch, "\n".join(tail), log=reader) if reader is not None   # type: ignore[call-arg]
                           else engine.parse_batch(batch, "\n".join(tail)))
                for res in results:
                    self._save(res, batch=idx)
                if not any(res.error is None and res.score is not None for res in results):
                    seconds = 0.0                                     # an engine that refused everything at once sets no rate either
            meter.done = done_before + len(chunk)                     # the batch is the unit of truth once it ends
            return seconds
        except CancelledError:
            kept = (engine.parse_partial(batch, reader) if hasattr(engine, "parse_partial") and self._keep_partial   # type: ignore[attr-defined]
                    else [])
            for res in kept:
                self._save(res, batch=idx)
            self.stopped_batch = {"engine": er.engine_id, "batch": idx, "kept": len(kept), "discarded": len(chunk) - len(kept),
                                  "keep_partial": self._keep_partial}
            meter.done = done_before + len(kept)
            return None
        except Exception as exc:                                    # noqa: BLE001
            self._fail_all(er.engine_id, chunk, f"{type(exc).__name__}: {exc}", code="ENGINE_EXCEPTION", batch=idx)
            meter.done = done_before + len(chunk)
            return 0.0

    def _note_band(self, er: EngineRun, bucket: int, params: Dict[str, Any], cmd: List[str]) -> None:
        """Keep what a band of free bonds ran with, once per band and session: the Record says it (`observed.buckets`), the way the screen's document says
        what the engine ran with as a whole. Only an engine whose Plan shows different values per band has anything to say."""
        key = (er.engine_id, bucket)
        if not er.bucket_params or key in self._bands_noted:
            return
        self._bands_noted.add(key)
        from .record import redact
        bounds = list(er.buckets)
        settings = {k: v for k, v in params.items() if k not in ("maps_fld", "flexres", "header")}      # files of this computer are not settings
        self.store.update_meta(self.run_id, bucket_runs={er.engine_id: {str(bucket): {
            "max_free_bonds": bounds[bucket] if bucket < len(bounds) else None, "params": settings, "command": redact([str(c) for c in cmd])}}})

    def _salvage_finished(self, engine: BatchEngine, batch: BatchSpec, reader: Any, idx: int) -> set:
        """Save the molecules of a batch whose process died that the engine had finished writing; returns their (safe) names.
        An engine that cannot tell what it finished (no `parse_partial`) keeps nothing."""
        if not hasattr(engine, "parse_partial"):
            return set()
        try:
            kept = engine.parse_partial(batch, reader)               # type: ignore[attr-defined]
        except Exception:                                            # noqa: BLE001  a salvage that cannot be read keeps nothing
            return set()
        for res in kept:
            self._save(res, batch=idx)
        return {res.ligand for res in kept}

    @staticmethod
    def _clear_stale_outputs(wdir: Path, chunk: List[Ligand]) -> None:
        """A resumed batch must never pick up an earlier attempt's output for the same molecule."""
        if not wdir.is_dir():
            return
        for lig in chunk:
            for suffix in (".dlg", ".xml", "-best.pdbqt"):
                stale = wdir / f"{lig.name}{suffix}"
                if stale.exists():
                    stale.unlink()
