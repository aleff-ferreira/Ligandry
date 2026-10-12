"""Campaign runner: executes engines over a ligand library on a backend, with pause/stop/resume."""

from __future__ import annotations

import re
import threading
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .backends import Backend, CancelledError, LocalBackend
from .engines import REGISTRY, BatchEngine, BatchSpec, Box, JobSpec, Ligand, Result
from .runstore import RunStore

Event = Dict[str, Any]
_SAFE = re.compile(r"[^A-Za-z0-9_.-]")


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
    batch_size: int = 500                  # ligands per call for batch engines
    executable: Optional[Path] = None      # override auto-detected executable
    timeout: Optional[float] = None        # seconds per job / batch


class Campaign:
    def __init__(self, store: RunStore, run_id: str, receptor: Path, ligands: List[Ligand],
                 engines: List[EngineRun], prefix: Path, workdir: Path, box: Optional[Box] = None,
                 backend: Optional[Backend] = None, on_event: Optional[Callable[[Event], None]] = None):
        self.store, self.run_id, self.receptor = store, run_id, Path(receptor)
        self.ligands, self.back = sanitize_ligand_names(ligands)
        self.engines, self.prefix, self.workdir, self.box = engines, Path(prefix), Path(workdir), box
        self.backend = backend or LocalBackend()
        self.on_event = on_event or (lambda e: None)
        self._cancel = threading.Event()
        self._running = threading.Event()
        self._running.set()                # cleared while paused

    # ---- control -----------------------------------------------------------------------------
    def stop(self) -> None:
        self._cancel.set()
        self._running.set()                # release paused workers so they can exit

    def pause(self) -> None:
        self._running.clear()
        self._emit("paused")

    def resume(self) -> None:
        self._running.set()
        self._emit("resumed")

    def _emit(self, type_: str, **data: Any) -> None:
        self.on_event({"type": type_, "run_id": self.run_id, **data})

    def _gate(self) -> None:
        while not self._running.wait(0.1):
            if self._cancel.is_set():
                return

    # ---- execution ---------------------------------------------------------------------------
    def run(self) -> str:
        self.store.set_status(self.run_id, "running")
        self._emit("run_started", engines=[e.engine_id for e in self.engines], total=len(self.ligands))
        try:
            for er in self.engines:
                if self._cancel.is_set():
                    break
                self._run_engine(er)
        except Exception as exc:                                     # noqa: BLE001
            self.store.set_status(self.run_id, "failed")
            self._emit("run_finished", status="failed", error=str(exc))
            raise
        status = "stopped" if self._cancel.is_set() else "done"
        self.store.set_status(self.run_id, status)
        self._emit("run_finished", status=status)
        return status

    def _save(self, res: Result) -> None:
        res = replace(res, ligand=self.back.get(res.ligand, res.ligand))
        self.store.save_result(self.run_id, res)
        self._emit("result", engine=res.engine, ligand=res.ligand, score=res.score, error=res.error)

    def _fail_all(self, engine_id: str, ligands: List[Ligand], msg: str) -> None:
        for lig in ligands:
            self._save(Result(lig.name, engine_id, error=msg))

    def _run_engine(self, er: EngineRun) -> None:
        engine = REGISTRY.get(er.engine_id)
        if engine is None:
            raise ValueError(f"Unknown engine '{er.engine_id}'")
        done = self.store.done_pairs(self.run_id)
        pending = [l for l in self.ligands if (self.back[l.name], er.engine_id) not in done]
        total = len(self.ligands)
        self._emit("engine_started", engine=er.engine_id, total=total, pending=len(pending))
        exe = er.executable or engine.detect(self.prefix).executable
        if exe is None:
            self._fail_all(er.engine_id, pending, "engine not installed")
            self._emit("engine_finished", engine=er.engine_id, status="not_installed")
            return
        counter = {"done": total - len(pending)}
        lock = threading.Lock()

        def progress(n: int) -> None:
            with lock:
                counter["done"] += n
                self._emit("progress", engine=er.engine_id, done=counter["done"], total=total)

        if isinstance(engine, BatchEngine):
            for i in range(0, len(pending), er.batch_size):
                if self._cancel.is_set():
                    break
                self._gate()
                chunk = pending[i:i + er.batch_size]
                self._run_batch(engine, er, exe, chunk, i // er.batch_size)
                progress(len(chunk))
        else:
            def job(lig: Ligand) -> None:
                self._gate()
                if self._cancel.is_set():
                    return
                self._run_one(engine, er, exe, lig)
                progress(1)

            with ThreadPoolExecutor(max_workers=max(1, er.workers)) as pool:
                list(pool.map(job, pending))
        status = "stopped" if self._cancel.is_set() else "done"
        self._emit("engine_finished", engine=er.engine_id, status=status)

    def _logger(self, engine_id: str, tag: str, tail: deque) -> Callable[[str], None]:
        def log(line: str) -> None:
            tail.append(line)
            self._emit("log", engine=engine_id, ligand=tag, line=line)
        return log

    def _run_one(self, engine, er: EngineRun, exe: Path, lig: Ligand) -> None:
        wdir = self.workdir / er.engine_id / lig.name
        tail: deque = deque(maxlen=15)
        try:
            wdir.mkdir(parents=True, exist_ok=True)
            job = JobSpec(self.receptor, lig, wdir, self.box, dict(er.params))
            engine.prepare(job)
            rc = self.backend.run(engine.build_command(job, exe), engine.working_directory(job, exe), None,
                                  self._logger(er.engine_id, lig.name, tail), self._cancel, er.timeout)
            if rc != 0:
                self._save(Result(lig.name, er.engine_id, error=f"exit {rc}: " + " | ".join(list(tail)[-3:])))
                return
            self._save(engine.parse(job, "\n".join(tail)))
        except CancelledError:
            return
        except Exception as exc:                                    # noqa: BLE001  one bad ligand must not kill the run
            self._save(Result(lig.name, er.engine_id, error=f"{type(exc).__name__}: {exc}"))

    def _run_batch(self, engine: BatchEngine, er: EngineRun, exe: Path, chunk: List[Ligand], idx: int) -> None:
        wdir = self.workdir / er.engine_id / f"batch_{idx:05d}"
        tail: deque = deque(maxlen=15)
        try:
            batch = BatchSpec(self.receptor, chunk, wdir, self.box, {**er.params, "header": f"batch_{idx:05d}"})
            engine.prepare_batch(batch)
            job_like = JobSpec(self.receptor, chunk[0], wdir, self.box, batch.params)
            rc = self.backend.run(engine.build_batch_command(batch, exe), engine.working_directory(job_like, exe),
                                  None, self._logger(er.engine_id, f"batch_{idx:05d}", tail), self._cancel, er.timeout)
            if rc != 0:
                self._fail_all(er.engine_id, chunk, f"exit {rc}: " + " | ".join(list(tail)[-3:]))
                return
            for res in engine.parse_batch(batch, "\n".join(tail)):
                self._save(res)
        except CancelledError:
            return
        except Exception as exc:                                    # noqa: BLE001
            self._fail_all(er.engine_id, chunk, f"{type(exc).__name__}: {exc}")
