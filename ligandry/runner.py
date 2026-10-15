"""Campaign runner: executes engines over a ligand library on a backend, with honest pause, stop and resume.

What a run records, always (UX_SPEC 6.1, 11.6): the concrete seed each engine ran with (generated when none
was given), the engine versions its health probe printed, the preparation tool versions, the host and GPU, the
exact argument lists, per-engine expected totals and counts, the stage, and the flexibility facts of every
result (the written `BRANCH` count and what the engine confirmed). Batch engines are fed in batches bucketed by
free-bond count and sized so a batch lasts a few minutes, so progress, pause and stop have a useful granularity;
per-molecule progress comes from the engine's own log lines when the adapter can read them.
"""

from __future__ import annotations

import json
import random
import re
import subprocess
import threading
import time
from bisect import bisect_left
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Callable, Deque, Dict, List, Optional, Sequence, Tuple

from .backends import Backend, CancelledError, LocalBackend
from .engines import REGISTRY, BatchEngine, BatchSpec, Box, JobSpec, Ligand, Result
from .engines.autodock_gpu import count_branches
from .prep.stage import EngineInputs, prepare_inputs
from .prep.tools import PrepError, find_tool
from .runstore import RunStore

Event = Dict[str, Any]
_SAFE = re.compile(r"[^A-Za-z0-9_.-]")

DEFAULT_FREE_BOND_BUCKETS = (8, 15, 24)      # UX_SPEC 4.4 effort bands: up to 8, 9 to 15, 16 to 24, 25 or more
DEFAULT_BATCH_SECONDS = 180.0                # a batch should last about 2 to 5 minutes (UX_SPEC 4.7, managed)
MIN_BATCH, MAX_BATCH = 10, 1000
RATE_WINDOW_S = 60.0                         # measured rate over the last minute (UX_SPEC 6.1)
ETA_MIN_SAMPLES, ETA_MIN_SECONDS = 20, 30.0  # an ETA is shown only after 20 samples or 30 s
_HOST_TTL_S = 60.0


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
            return {"done": self.done, "total": self.total, "rate": rate, "eta_s": eta, "elapsed_s": round(elapsed, 1)}


class BatchPlanner:
    """Batch sizes so a batch lasts about `target` seconds: from the plan's estimate, else measured on the way."""

    def __init__(self, target: float, estimate: Optional[float], fixed: Optional[int]):
        self.target, self.estimate, self.fixed = target, estimate, fixed
        self._measured: Dict[int, float] = {}        # bucket -> seconds per ligand
        self._any: Optional[float] = None

    def size(self, bucket: int, remaining: int) -> int:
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
    except Exception as exc:                                     # noqa: BLE001  detection never blocks a run
        doc = {"error": f"host detection failed: {exc}"}
    _host_cache.update({"at": now, "info": doc})
    return doc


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


class Campaign:
    def __init__(self, store: RunStore, run_id: str, receptor: Path, ligands: List[Ligand],
                 engines: List[EngineRun], prefix: Path, workdir: Path, box: Optional[Box] = None,
                 backend: Optional[Backend] = None, on_event: Optional[Callable[[Event], None]] = None,
                 plan_id: Optional[str] = None, audits: Optional[Dict[str, Dict[str, Any]]] = None):
        self.store, self.run_id, self.receptor = store, run_id, Path(receptor)
        self.ligands, self.back = sanitize_ligand_names(ligands)
        self.engines, self.prefix, self.workdir, self.box = engines, Path(prefix), Path(workdir), box
        self.backend = backend or LocalBackend()
        self.on_event = on_event or (lambda e: None)
        self.plan_id = plan_id
        self.audits: Dict[str, Dict[str, Any]] = dict(audits or {})      # original name -> flexibility audit (plan)
        self.grid_spacing, self.ph = 0.375, 7.4          # AutoGrid spacing (A) and receptor protonation pH
        self.ligand_errors: Dict[str, str] = {}          # filled by _prepare: ligand -> why it could not be prepared
        self.engine_errors: Dict[str, str] = {}          # filled by _prepare: engine -> why it cannot run
        self.engine_inputs: Dict[str, EngineInputs] = {}
        self.free_bonds: Dict[str, Optional[int]] = {}   # safe name -> BRANCH lines of the prepared PDBQT
        self.seeds: Dict[str, Dict[str, Any]] = {}
        self.versions: Dict[str, Any] = {}
        self.commands: Dict[str, List[str]] = {}
        self.stopped_batch: Optional[Dict[str, Any]] = None
        self._supplied = {l.name for l in self.ligands if "pdbqt" in l.files}   # user-prepared files (I7)
        self._counts: Dict[str, Dict[str, int]] = {}
        self._cancel = threading.Event()
        self._running = threading.Event()
        self._running.set()                # cleared while paused
        self._pause_lock = threading.Lock()
        self._paused_announced = False
        self._waiting_for = "the molecule in progress"

    # ---- control -----------------------------------------------------------------------------
    def stop(self) -> None:
        self._emit("run.stopping", waiting_for=self._waiting_for)
        self.store.set_stage(self.run_id, "stopping")
        self._cancel.set()
        self._running.set()                # release paused workers so they can exit

    def pause(self) -> None:
        self._running.clear()
        self._emit("run.pausing", waiting_for=self._waiting_for)

    def resume(self) -> None:
        self._running.set()
        self.store.set_paused(self.run_id, False)
        self._emit("run.resumed")

    @property
    def paused(self) -> bool:
        return not self._running.is_set() and not self._cancel.is_set()

    def _emit(self, type_: str, **data: Any) -> None:
        self.on_event({"type": type_, "run_id": self.run_id, **data})

    def _gate(self) -> None:
        """Block while paused. The paused state is announced once and stored, so it is queryable (UX_SPEC 6.1)."""
        if self._running.is_set() or self._cancel.is_set():
            return
        with self._pause_lock:
            if not self._paused_announced:
                self._paused_announced = True
                self.store.set_paused(self.run_id, True)
                self._emit("run.paused")
        while not self._running.wait(0.1):
            if self._cancel.is_set():
                return
        with self._pause_lock:
            self._paused_announced = False

    # ---- execution ---------------------------------------------------------------------------
    def run(self) -> str:
        expected = {e.engine_id: len(self.ligands) - len(e.skip) for e in self.engines}
        self.store.set_status(self.run_id, "running")
        self.store.set_stage(self.run_id, "prepare")
        self.store.update_meta(self.run_id, names=self.back, plan_id=self.plan_id, started=time.time(),
                               host=host_info(), expected=expected, total=len(self.ligands),
                               engines={e.engine_id: {"state": "waiting", "done": 0, "failed": 0, "skipped": 0,
                                                      "expected": expected[e.engine_id]} for e in self.engines},
                               funnel={"input": len(self.ligands)})
        self._emit("run.started", plan_id=self.plan_id, engines=[e.engine_id for e in self.engines],
                   total=len(self.ligands), expected=expected)
        try:
            self._prepare()
            for er in self.engines:
                if self._cancel.is_set():
                    break
                self._run_engine(er)
        except Exception as exc:                                     # noqa: BLE001
            self.store.set_status(self.run_id, "failed")
            self.store.set_stage(self.run_id, "failed")
            self._emit("run.finished", status="failed", counts=self.store.counts(self.run_id), error=str(exc))
            raise
        status = "stopped" if self._cancel.is_set() else "done"
        extra: Dict[str, Any] = {}
        counts = self.store.counts(self.run_id)
        if status == "done" and counts["failed"] and not counts["done"]:
            status, extra = "failed", {"error": "no ligand succeeded"}      # every engine failed on every ligand
        self._emit("run.stage", stage="rank", state="done", counts=counts)
        self.store.update_meta(self.run_id, finished=time.time(), stopped_batch=self.stopped_batch)
        self.store.set_stage(self.run_id, status)
        self.store.set_status(self.run_id, status)
        self._emit("run.finished", status=status, counts=counts, **extra)
        return status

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
        self._emit("run.stage", stage="prepare", state="running", counts={"input": len(self.ligands)})
        t0 = time.monotonic()
        prepared = prepare_inputs(pairs, self.receptor, self.ligands, self.box, self.prefix, self.workdir,
                                  log=lambda m: self._emit("log", engine="prep", ligand="", line=m),
                                  spacing=self.grid_spacing, ph=self.ph)
        self.ligands = prepared.ligands
        self.ligand_errors, self.engine_errors = prepared.ligand_errors, prepared.engine_errors
        self.engine_inputs = prepared.engine_inputs
        self._collect_audits(prepared)
        for lig in self.ligands:
            self.free_bonds[lig.name] = count_branches(lig.files["pdbqt"]) if "pdbqt" in lig.files else None
            original = self.back[lig.name]
            error = self.ligand_errors.get(lig.name)
            audit = self.audits.get(original) or {}
            self._emit("prep.ligand", name=original, free_bonds=self.free_bonds[lig.name], flags=list(audit.get("flags", [])),
                       seconds=None, ok=error is None, error=error)
        by_reason: Dict[str, int] = {}
        for reason in self.ligand_errors.values():
            by_reason[reason] = by_reason.get(reason, 0) + 1
        self.versions["tools"] = tool_versions(self.prefix)
        self._record_grid_provenance()
        counts = {"input": len(self.ligands), "prepared": len(self.ligands) - len(self.ligand_errors),
                  "prep_failed": len(self.ligand_errors)}
        self.store.update_meta(self.run_id, funnel=counts, versions=self.versions,
                               prep={"seconds": round(time.monotonic() - t0, 2), "engine_errors": dict(self.engine_errors)})
        self._emit("prep.finished", by_reason=by_reason, ligand_errors=len(self.ligand_errors),
                   engine_errors=dict(self.engine_errors))
        self._emit("run.stage", stage="prepare", state="done", counts=counts)

    def _collect_audits(self, prepared: Any) -> None:
        """Flexibility audits: from the plan, from the preparation layer when it returns them, or from `<name>.flex.json`."""
        for name, audit in (getattr(prepared, "audits", None) or {}).items():
            self.audits.setdefault(self.back.get(name, name), audit)
        for lig in self.ligands:
            original = self.back[lig.name]
            if original in self.audits:
                continue
            path = self.workdir / "prep" / "ligands" / f"{lig.name}.flex.json"
            if path.is_file():
                try:
                    self.audits[original] = json.loads(path.read_text())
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
        flex = self._flex(res)
        original = self.back.get(res.ligand, res.ligand)
        row = self.store.save_result(self.run_id, replace(res, ligand=original), batch=batch, flex=flex)
        tally = self._counts.setdefault(res.engine, {"done": 0, "failed": 0, "skipped": 0})
        tally[row["status"]] = tally.get(row["status"], 0) + 1
        for notice in (row["meta"].get("notices") or []):
            notice = {**notice, "subject": {"kind": "ligand", "id": original}}
            self.store.add_notice(self.run_id, notice, engine=res.engine)
            self._emit("notice", id=notice["id"], severity=notice["severity"], subject=notice["subject"],
                       text=notice.get("title"), raw=notice.get("raw"), engine=res.engine)
        if not flex["valid"]:
            self._emit("notice", id="ENGINE_DISAGREES", severity="invalid", subject={"kind": "ligand", "id": original},
                       text=f"The engine used {flex['engine_confirmed']['value']} free bonds; Ligandry wrote {flex['free_bonds']}. "
                            "This score is not valid.", engine=res.engine)
        self._emit("result", engine=res.engine, ligand=original, status=row["status"], score=res.score, error=res.error,
                   code=row["code"], flex={"free_bonds": flex["free_bonds"], "engine_confirmed": flex["engine_confirmed"],
                                            "flags": flex["flags"]})

    def _fail_all(self, engine_id: str, ligands: List[Ligand], msg: str, code: str = "ENGINE_FAILED",
                  batch: Optional[int] = None) -> None:
        for lig in ligands:
            self._save(Result(lig.name, engine_id, error=msg, extras={"_details": {"code": code}}), batch=batch)

    def _engine_state(self, engine_id: str, state: str, progress: Optional[Dict[str, Any]] = None, **more: Any) -> None:
        tally = self._counts.get(engine_id, {"done": 0, "failed": 0, "skipped": 0})
        doc = {"state": state, **tally, **more}
        if progress is not None:
            doc["progress"] = progress
        self.store.update_meta(self.run_id, engines={engine_id: doc})

    # ---- engines -----------------------------------------------------------------------------
    def _seed(self, engine: Any, er: EngineRun) -> None:
        """A concrete seed for every engine that takes one, recorded whether the user gave it or not (L9)."""
        if "seed" not in (engine.schema().get("properties") or {}):
            self.seeds[er.engine_id] = {"value": None, "source": "engine_has_no_seed_parameter"}
            return
        if er.params.get("seed") is None:
            er.params["seed"] = random.SystemRandom().randrange(1, 2 ** 31 - 1)
            self.seeds[er.engine_id] = {"value": er.params["seed"], "source": "generated"}
        else:
            self.seeds[er.engine_id] = {"value": er.params["seed"], "source": "given"}

    def _run_engine(self, er: EngineRun) -> None:
        engine = REGISTRY.get(er.engine_id)
        if engine is None:
            raise ValueError(f"Unknown engine '{er.engine_id}'")
        self._counts.setdefault(er.engine_id, {"done": 0, "failed": 0, "skipped": 0})
        self.store.set_stage(self.run_id, f"dock:{er.engine_id}")
        self._seed(engine, er)
        settled = self.store.settled_pairs(self.run_id)
        for lig in self.ligands:
            original = self.back[lig.name]
            if original in er.skip and (original, er.engine_id) not in settled:
                self.store.mark_skipped(self.run_id, original, er.engine_id, er.skip[original], code="SKIPPED_BY_CHOICE")
                self._counts[er.engine_id]["skipped"] += 1
                settled.add((original, er.engine_id))
        pending = [l for l in self.ligands if (self.back[l.name], er.engine_id) not in settled]
        total = len(self.ligands) - len(er.skip)
        meter = ProgressMeter(total, done=total - len(pending))
        self.store.update_meta(self.run_id, seeds=self.seeds)
        self._engine_state(er.engine_id, "running", expected=total, pending=len(pending))
        self._emit("run.stage", stage=er.engine_id, state="running", counts={"done": meter.done, "total": total})
        self._emit("engine.started", engine=er.engine_id, total=total, pending=len(pending), seed=self.seeds[er.engine_id])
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
            self.store.update_meta(self.run_id, versions=self.versions)
            if not health.ok:
                msg = f"engine not runnable: {health.message}"
                self._fail_all(er.engine_id, pending, msg, code="ENGINE_UNHEALTHY")
                self._finish_engine(er.engine_id, "unhealthy", meter, message=msg)
                return
            env = engine.environment(self.prefix) or None
        inputs = self.engine_inputs.get(er.engine_id) or EngineInputs(self.receptor, dict(er.params))
        if self.seeds[er.engine_id]["value"] is not None:          # the prepared params predate the generated seed
            inputs.params["seed"] = er.params["seed"]
        runnable: List[Ligand] = []
        for lig in pending:                                          # each engine reads its own preparation of a ligand
            if "needs_smiles" in engine.capabilities and not lig.smiles:
                why = self.ligand_errors.get(lig.name, "no SMILES available")
                self._save(Result(lig.name, er.engine_id, error=f"ligand preparation failed: {why}",
                                  extras={"_details": {"code": "PREP_FAILED"}}))
                continue
            if engine.ligand_formats:
                path = lig.file_for(engine.ligand_formats)
                if path is None:
                    why = self.ligand_errors.get(lig.name, f"no {engine.ligand_formats[0]} structure available")
                    self._save(Result(lig.name, er.engine_id, error=f"ligand preparation failed: {why}",
                                      extras={"_details": {"code": "PREP_FAILED"}}))
                    continue
                lig = replace(lig, path=path)
            runnable.append(lig)
        if len(pending) - len(runnable):                             # failed preparations count as settled work
            meter.add(len(pending) - len(runnable))
            self._progress(er.engine_id, meter, "batch" if isinstance(engine, BatchEngine) else "molecule")
        device = {"index": er.params.get("device"), "all": bool(er.params.get("all_devices")),
                  "index_base": getattr(engine, "device_index_base", None)}
        self.store.update_meta(self.run_id, devices={er.engine_id: device})

        if isinstance(engine, BatchEngine):
            self._run_batches(engine, er, exe, runnable, env, inputs, meter)
        else:
            def job(lig: Ligand) -> None:
                self._gate()
                if self._cancel.is_set():
                    return
                self._run_one(engine, er, exe, lig, env, inputs)
                meter.add(1)
                self._progress(er.engine_id, meter, "molecule")

            with ThreadPoolExecutor(max_workers=max(1, er.workers)) as pool:
                list(pool.map(job, runnable))
        status = "stopped" if self._cancel.is_set() else "done"
        message = None
        if status == "stopped" and self.stopped_batch and self.stopped_batch["engine"] == er.engine_id:
            sb = self.stopped_batch
            message = (f"kept {sb['kept']} finished molecule(s) of the batch in progress; "
                       f"{sb['discarded']} will be redone on resume")
        self._finish_engine(er.engine_id, status, meter, message=message)

    def _finish_engine(self, engine_id: str, status: str, meter: ProgressMeter, message: Optional[str] = None) -> None:
        self._engine_state(engine_id, status, progress=meter.payload())
        self._emit("run.stage", stage=engine_id, state=status, counts={"done": meter.done, "total": meter.total})
        self._emit("engine.finished", engine=engine_id, status=status, message=message)

    def _progress(self, engine_id: str, meter: ProgressMeter, source: str, **more: Any) -> None:
        payload = meter.payload()
        self._engine_state(engine_id, "running", progress=payload, **more)
        self._emit("engine.progress", engine=engine_id, source=source, **payload, **more)

    def _logger(self, engine_id: str, tag: str, tail: deque, reader: Any = None,
                on_event: Optional[Callable[[Any], None]] = None) -> Callable[[str], None]:
        def log(line: str) -> None:
            tail.append(line)
            self._emit("log", engine=engine_id, ligand=tag, line=line)
            if reader is not None:
                for ev in reader.feed(line):
                    if on_event:
                        on_event(ev)
        return log

    def _run_one(self, engine, er: EngineRun, exe: Path, lig: Ligand, env: Optional[Dict[str, str]],
                 inputs: EngineInputs) -> None:
        wdir = self.workdir / er.engine_id / lig.name
        tail: deque = deque(maxlen=15)
        self._waiting_for = f"{er.engine_id}: {self.back.get(lig.name, lig.name)}"
        try:
            wdir.mkdir(parents=True, exist_ok=True)
            job = JobSpec(inputs.receptor, lig, wdir, self.box, dict(inputs.params))
            engine.prepare(job)
            cmd = engine.build_command(job, exe)
            self.commands.setdefault(er.engine_id, cmd)
            self.store.update_meta(self.run_id, commands=self.commands)
            rc = self.backend.run(cmd, engine.working_directory(job, exe), env,
                                  self._logger(er.engine_id, lig.name, tail), self._cancel, er.timeout)
            if rc != 0:
                self._save(Result(lig.name, er.engine_id, error=f"exit {rc}: " + " | ".join(list(tail)[-3:]),
                                  extras={"_details": {"code": "ENGINE_EXIT", "exit_code": rc}}))
                return
            self._save(engine.parse(job, "\n".join(tail)))
        except CancelledError:
            self.stopped_batch = {"engine": er.engine_id, "batch": None, "kept": 0, "discarded": 1}
            return
        except Exception as exc:                                    # noqa: BLE001  one bad ligand must not kill the run
            self._save(Result(lig.name, er.engine_id, error=f"{type(exc).__name__}: {exc}",
                              extras={"_details": {"code": "ENGINE_EXCEPTION"}}))

    def _bucket(self, engine: Any, er: EngineRun, lig: Ligand) -> int:
        """Free-bond band of a ligand for engines that read the prepared PDBQT; one band for every other engine."""
        if "pdbqt" not in (engine.ligand_formats or ()):
            return 0
        free = self.free_bonds.get(lig.name)
        return 0 if free is None else bisect_left(list(er.buckets), free)

    def _run_batches(self, engine: BatchEngine, er: EngineRun, exe: Path, pending: List[Ligand],
                     env: Optional[Dict[str, str]], inputs: EngineInputs, meter: ProgressMeter) -> None:
        groups: Dict[int, List[Ligand]] = {}
        for lig in pending:
            groups.setdefault(self._bucket(engine, er, lig), []).append(lig)
        planner = BatchPlanner(er.batch_seconds, er.seconds_per_ligand, er.batch_size)
        planned = sum(-(-len(g) // planner.size(b, len(g))) for b, g in groups.items()) if pending else 0
        batches = {"done": 0, "planned": planned, "buckets": {str(b): len(g) for b, g in sorted(groups.items())}}
        self._engine_state(er.engine_id, "running", batches=batches)
        idx = 0
        for bucket in sorted(groups):
            group, pos = groups[bucket], 0
            while pos < len(group):
                if self._cancel.is_set():
                    return
                self._gate()
                if self._cancel.is_set():
                    return
                chunk = group[pos:pos + planner.size(bucket, len(group) - pos)]
                self._waiting_for = f"{er.engine_id} batch {idx + 1} ({len(chunk)} molecules)"
                seconds = self._run_batch(engine, er, exe, chunk, idx, env, inputs, meter, bucket)
                if seconds is None:                                  # stopped inside this batch
                    return
                planner.observe(bucket, len(chunk), seconds)
                pos += len(chunk)
                idx += 1
                remaining = (len(group) - pos) + sum(len(groups[b]) for b in groups if b > bucket)
                batches = {**batches, "done": idx, "planned": idx + (-(-remaining // planner.size(bucket, remaining)) if remaining else 0)}
                self._progress(er.engine_id, meter, "batch", batches=batches)

    def _run_batch(self, engine: BatchEngine, er: EngineRun, exe: Path, chunk: List[Ligand], idx: int,
                   env: Optional[Dict[str, str]], inputs: EngineInputs, meter: ProgressMeter,
                   bucket: int) -> Optional[float]:
        """Dock one batch; returns the wall time in seconds, or None when the run was stopped during it."""
        wdir = self.workdir / er.engine_id / f"batch_{idx:05d}"
        tail: deque = deque(maxlen=15)
        reader = engine.log_reader() if hasattr(engine, "log_reader") else None
        done_before = meter.done

        def on_log_event(ev: Any) -> None:
            if ev.kind == "finished":
                meter.add(1)
                self._progress(er.engine_id, meter, "engine_log", batch=idx)
            elif ev.kind == "notice" and ev.notice:
                pass                                                 # stored with the result when the batch is parsed

        try:
            batch = BatchSpec(inputs.receptor, chunk, wdir, self.box, {**inputs.params, "header": f"batch_{idx:05d}"})
            self._clear_stale_outputs(wdir, chunk)
            engine.prepare_batch(batch)
            job_like = JobSpec(inputs.receptor, chunk[0], wdir, self.box, batch.params)
            cmd = engine.build_batch_command(batch, exe)
            self.commands.setdefault(er.engine_id, cmd)
            self.store.update_meta(self.run_id, commands=self.commands)
            t0 = time.monotonic()
            rc = self.backend.run(cmd, engine.working_directory(job_like, exe), env,
                                  self._logger(er.engine_id, f"batch_{idx:05d}", tail, reader, on_log_event),
                                  self._cancel, er.timeout)
            seconds = time.monotonic() - t0
            if rc != 0:
                self._fail_all(er.engine_id, chunk, f"exit {rc}: " + " | ".join(list(tail)[-3:]), code="ENGINE_EXIT", batch=idx)
            else:
                results = (engine.parse_batch(batch, "\n".join(tail), log=reader) if reader is not None   # type: ignore[call-arg]
                           else engine.parse_batch(batch, "\n".join(tail)))
                for res in results:
                    self._save(res, batch=idx)
            meter.done = done_before + len(chunk)                     # the batch is the unit of truth once it ends
            return seconds
        except CancelledError:
            kept = engine.parse_partial(batch, reader) if hasattr(engine, "parse_partial") else []   # type: ignore[attr-defined]
            for res in kept:
                self._save(res, batch=idx)
            self.stopped_batch = {"engine": er.engine_id, "batch": idx, "kept": len(kept), "discarded": len(chunk) - len(kept)}
            meter.done = done_before + len(kept)
            return None
        except Exception as exc:                                    # noqa: BLE001
            self._fail_all(er.engine_id, chunk, f"{type(exc).__name__}: {exc}", code="ENGINE_EXCEPTION", batch=idx)
            meter.done = done_before + len(chunk)
            return 0.0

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
