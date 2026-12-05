"""The install job: components in order, every step streamed as events, pause, cancel and skip, verification, journal.

One job produces one event stream (UX_SPEC 3.11, API_CONTRACT 11.1) that the terminal and the browser render
identically. Failure is per component and per step (I-7): a component that fails is reported with a stable code and
the others continue; the result is rolled back only when it is corrupt or unusable (a failed build, a damaged
download), never after a network blink. Every event is appended to `<prefix>/.install/<id>.jsonl`, so a killed
server can report what happened and resume (S32). "Installed" means the component's check ran (I-6); a component
whose check fails is "installed but not working" (S35), never "installed". Log lines go to the log file and reach
the stream as `step.log` batches with an `offset` into it, so the journal never fills with compiler output.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from ..components import Catalog, Component
from ..runtime import cuda_environment, cudart_probe, driver_too_old, probe_report
from ..system import SystemInfo, detect, display_path
from .download import RETRY_DELAYS
from .errors import InstallError
from .messages import error_object, fix
from pathlib import Path

from .plan import as_range, variant_of, with_ranges
from .state import Prefix, host_fingerprint, now_iso, read_controls, unique_install_id
from .steps import StepContext, component_paths, execute_step, step_applies, step_signature, subst

Log = Callable[[str], None]
EventSink = Callable[[dict], None]
Verifier = Callable[[Component, Prefix, SystemInfo], dict]
VERIFIERS: Dict[str, Verifier] = {}          # selftest name -> a real tiny job (engines register theirs; UX_SPEC SETUP.TEST)
STALL_SECONDS = 45.0                         # no bytes and no output for this long: `step.stalled` (SETUP.INSTALL)
LOG_BATCH_LINES = 40
LOG_BATCH_SECONDS = 0.5
PROGRESS_EVERY = 1.0                         # `install.progress` at most once a second while a step runs
RESUMABLE_TYPES = ("download", "github_release", "git")
PHASES = {"venv": ["resolving", "downloading", "linking"], "conda_env": ["resolving", "downloading", "extracting", "linking"],
          "download": ["downloading", "verifying", "extracting"], "github_release": ["downloading", "verifying", "extracting"],
          "git": ["cloning"], "run": ["compiling"], "copy": ["writing"], "copy_bundled": ["writing"], "verify": ["testing"]}
STARTER_PARTS = ("core", "rdkit-meeko", "autogrid4", "autodock-gpu", "sample-data")   # 'Start before the tail'
SMOKE_TITLES = {"core": "The server answers and the web interface is present",
                "rdkit-meeko": "Prepare two test molecules and count their free bonds",
                "autogrid4": "Build scoring maps for the 81-atom test fragment",
                "pose-validity": "Import the checks and read their versions",
                "autodock-gpu": "Dock a test molecule and probe the limits",
                "gnina": "Dock one molecule against the test fragment",
                "boltz2": "Check that PyTorch has kernels for this GPU", "dynamicbind": "Check that PyTorch has kernels for this GPU",
                "cellgemma": "Check that PyTorch has kernels for this GPU"}

_SECRETS = (re.compile(r"(gh[pousr]_[A-Za-z0-9]{20,})"), re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._-]{10,}"),
            re.compile(r"(?i)(token[=:]\s*)[A-Za-z0-9._-]{8,}"), re.compile(r"(://[^/@:\s]+:)[^/@\s]+(@)"))


def redact(text: str) -> str:
    """Tokens and proxy credentials never reach the log file, the event stream or a support report (AC-SETUP.INSTALL-05)."""
    for pattern in _SECRETS:
        text = pattern.sub(lambda m: (m.group(1) if m.lastindex else "") + "***" + (m.group(2) if m.lastindex and m.lastindex >= 2 else ""), text)
    return text


def smoke_test_for(comp: Component) -> Dict[str, str]:
    """Which real test proves a component works, and its plain title (the `smoke_test` of the plan and the state)."""
    if comp.selftest:
        return {"id": comp.selftest, "title": SMOKE_TITLES.get(comp.id, f"Run {comp.display_title}'s self-test")}
    if comp.check:
        return {"id": f"check:{comp.id}", "title": SMOKE_TITLES.get(comp.id, f"Start {comp.display_title} and read its answer")}
    return {"id": f"files:{comp.id}", "title": f"Confirm that {comp.display_title}'s files are in place"}


class Control:
    """Pause (at step boundaries), stop (kill the running step), cancel-after-this-part and skip, from any thread."""

    def __init__(self) -> None:
        self._resume = threading.Event()
        self._resume.set()
        self.cancel = threading.Event()
        self.step_cancel = threading.Event()         # the running step only (a skip); `stop()` sets both
        self.cancel_after_component = False
        self.paused = False
        self.skip: Set[str] = set()
        self.retry: List[str] = []                   # components to run again after the plan (retry-step on a live job)

    def pause(self) -> None:
        self._resume.clear()

    def resume(self) -> None:
        self._resume.set()

    def stop(self) -> None:
        self.cancel.set()
        self.step_cancel.set()
        self._resume.set()

    def cancel_after(self) -> None:
        self.cancel_after_component = True

    def skip_component(self, cid: str, running: Optional[str]) -> None:
        self.skip.add(cid)
        if running == cid:
            self.step_cancel.set()
            self._resume.set()

    def retry_component(self, cid: str) -> None:
        self.skip.discard(cid)
        if cid not in self.retry:
            self.retry.append(cid)

    @property
    def pause_requested(self) -> bool:
        return not self._resume.is_set()

    def wait(self, on_pause: Callable[[], None], on_resume: Callable[[], None]) -> bool:
        """Block while paused; False when cancelled meanwhile."""
        if self._resume.is_set():
            return True
        self.paused = True
        on_pause()
        while not self._resume.wait(0.1):
            if self.cancel.is_set():
                self.paused = False
                return False
        self.paused = False
        on_resume()
        return not self.cancel.is_set()


class RealExecutor:
    """Runs manifest steps for real (the simulator in `ligandry._testing` is the other executor)."""

    def run_step(self, step: dict, ctx: StepContext) -> None:
        execute_step(step, ctx)


@dataclass
class ComponentResult:
    id: str
    status: str                     # installed | installed_not_working | failed | skipped | not_attempted | cancelled
    code: Optional[str] = None
    message: str = ""
    version: Optional[str] = None
    duration_s: float = 0.0
    steps: List[dict] = field(default_factory=list)
    error: Optional[dict] = None


def verify_component(comp: Component, prefix: Prefix, system: SystemInfo) -> dict:
    """Run the component's check command and, for CUDA components, the cudart probe (I-6: installed means verified)."""
    result: Dict[str, Any] = {"ok": True, "kind": "none", "message": "no check defined", "version": None, "code": None}
    if comp.check:
        cmd = subst(list(comp.check), prefix, comp, system)
        report = probe_report(cmd, cuda_environment(prefix.root), timeout=120, have_glibc=system.glibc or None)
        result = {"ok": report.health.ok, "kind": "check_command", "command": cmd, "message": report.health.message,
                  "version": report.health.version, "code": report.problem.code if report.problem else None, "raw": report.tail}
        if report.problem:
            result.update(need=report.problem.need, have=report.problem.have, library=report.problem.library)
        elif not report.health.ok:
            result["code"] = "E_INTERNAL"
    if result["ok"] and comp.cuda_min and system.gpus:
        probe = cudart_probe(prefix.root)
        have = probe.driver_cuda or system.driver_cuda_version
        problem = driver_too_old(have, comp.cuda_min, comp.display_title)
        if problem:
            result.update(ok=False, kind="cudart_probe", code=problem.code, message=problem.detail, need=problem.need, have=problem.have)
        elif probe.ok:
            result["cudart"] = {"driver_cuda": probe.driver_cuda, "runtime_cuda": probe.runtime_cuda, "devices": probe.devices, "source": probe.source}
    if result["ok"] and comp.selftest and comp.selftest in VERIFIERS:
        extra = VERIFIERS[comp.selftest](comp, prefix, system)
        result["selftest"] = extra
        if not extra.get("ok", True):
            result.update(ok=False, kind="selftest", code=extra.get("code") or "E_INTERNAL", message=extra.get("message", "self-test failed"))
    return result


def smoke_test_doc(comp: Component, verdict: Optional[dict], seconds: Optional[float], gpu: Optional[str]) -> dict:
    """The contract's SmokeTest from a verification verdict (None when the test did not run)."""
    test = smoke_test_for(comp)
    if verdict is None:
        return {**test, "status": "not_run", "seconds": None, "detail": "", "limits": None, "decoded": None, "log_tail": [], "at": None, "gpu": gpu}
    selftest = verdict.get("selftest") or {}
    decoded = None
    if verdict.get("code") in ("E_LIB_MISSING", "E_GLIBC_TOO_OLD", "E_GLIBCXX_TOO_OLD", "E_WRONG_ARCH", "E_DRIVER_TOO_OLD"):
        decoded = {"code": verdict["code"], "library": verdict.get("library"), "need": verdict.get("need"), "have": verdict.get("have")}
    detail = selftest.get("message") or verdict.get("message") or ""
    return {**test, "status": "ok" if verdict.get("ok") else "failed", "seconds": selftest.get("seconds", seconds),
            "detail": detail, "limits": selftest.get("limits"), "decoded": decoded,
            "log_tail": (verdict.get("raw") or "").splitlines()[-40:], "at": now_iso(), "gpu": gpu}


class _LogBatcher:
    """Collects `step.log` lines and hands them over in batches that carry the offset into the log file."""

    def __init__(self, flush: Callable[[str, int, List[str]], None]):
        self._flush = flush
        self._lines: List[str] = []
        self._stream = "stdout"
        self._offset = 0
        self._last = time.monotonic()
        self._lock = threading.Lock()

    def add(self, stream: str, text: str, offset: int) -> None:
        with self._lock:
            if self._lines and (stream != self._stream or len(self._lines) >= LOG_BATCH_LINES or time.monotonic() - self._last >= LOG_BATCH_SECONDS):
                self._emit_locked()
            if not self._lines:
                self._stream, self._offset = stream, offset
            self._lines.append(text)

    def flush(self) -> None:
        with self._lock:
            self._emit_locked()

    def _emit_locked(self) -> None:
        if self._lines:
            self._flush(self._stream, self._offset, self._lines)
        self._lines, self._last = [], time.monotonic()


class Installer:
    """One install job. `run()` blocks; `control` is driven from other threads (the API) or signal handlers (the CLI)."""

    def __init__(self, catalog: Catalog, prefix: Prefix, system: Optional[SystemInfo] = None, *, install_id: Optional[str] = None,
                 face: str = "browser", on_event: Optional[EventSink] = None, log: Optional[Log] = None, dry_run: bool = False,
                 executor: Optional[Any] = None, delay_scale: float = 1.0, resume: Optional[dict] = None,
                 plan_hash: Optional[str] = None, selection: Optional[dict] = None, plan_doc: Optional[dict] = None,
                 epoch: int = 1, stall_seconds: float = STALL_SECONDS, skip: Optional[Set[str]] = None,
                 control_file: Optional[Path] = None, control_poll_s: float = 0.2, repair: Optional[dict] = None):
        self.catalog, self.prefix = catalog, prefix
        # An installed part that this job runs again (`{"component": id, "mode": "repair" | "rebuild"}`, F124). Its record stays in
        # state.json until a check replaces it; here it only counts as not satisfied, so its steps run.
        repair = repair or {}
        self.repair_id: Optional[str] = (repair.get("component") or None) if not dry_run else None
        self.repair_mode: str = repair.get("mode") or "repair"
        self.system = system or detect(prefix.root)
        self.install_id = install_id or unique_install_id()
        self.face, self.dry_run, self.delay_scale = face, dry_run, delay_scale
        self.on_event, self.log = on_event, log
        self.executor = executor or RealExecutor()
        self.resume_from = resume
        self.plan_hash, self.selection, self.plan_doc = plan_hash, selection or {}, plan_doc
        self.epoch, self.stall_seconds = epoch, stall_seconds
        self.control = Control()
        self.control.skip.update(skip or ())
        self.seq = 0
        self.events: List[dict] = []
        self.results: Dict[str, ComponentResult] = {}
        self.current: Optional[str] = None
        self.finished: Optional[dict] = None
        self.started_at: Optional[float] = None
        self._journal = None
        self._logfile = None
        self._log_lines = 0
        self._lock = threading.Lock()
        self._weights: Dict[Tuple[str, int], float] = {}
        self._done_weight = 0.0
        self._current_step: Optional[Tuple[str, int]] = None
        self._current_fraction: Optional[float] = None
        self._last_progress_event = 0.0
        self._plan_components: List[Component] = []
        self.control_file = Path(control_file) if control_file else None
        self._control_poll_s = control_poll_s
        self._controls_seen = 0
        self._control_stop = threading.Event()

    # ---- events -----------------------------------------------------------------------------------------------------
    def _emit(self, type_: str, **payload: Any) -> dict:
        with self._lock:
            event = {"seq": self.seq, "epoch": self.epoch, "ts": now_iso(), "install_id": self.install_id, "scope": "install",
                     "v": 2, "type": type_, **payload}
            self.seq += 1
            self.events.append(event)
            if self._journal is not None:
                self._journal.write(json.dumps(event, default=str) + "\n")
                self._journal.flush()
        if self.on_event:
            self.on_event(event)
        if self.log:
            from .render import plain_line
            line = plain_line(event)
            if line:
                self.log(line)
        return event

    def _open_files(self) -> None:
        if self.dry_run:
            return
        self.prefix.install_dir.mkdir(parents=True, exist_ok=True)
        self.prefix.logs_dir.mkdir(parents=True, exist_ok=True)
        self._journal = open(self.prefix.journal_file(self.install_id), "a")
        log_path = self.prefix.log_file(self.install_id)
        if log_path.exists():
            with open(log_path, "rb") as fh:
                self._log_lines = sum(1 for _ in fh)
        self._logfile = open(log_path, "a")

    def _close_files(self) -> None:
        for fh in (self._journal, self._logfile):
            if fh is not None:
                fh.close()
        self._journal = self._logfile = None

    def _write_log(self, component: str, stream: str, line: str) -> int:
        """Append one line to the log file; returns its offset (line index)."""
        offset = self._log_lines
        if self._logfile is not None:
            self._logfile.write(f"{now_iso()} {component} {stream} {line}\n")
            self._logfile.flush()
        self._log_lines += 1
        return offset

    def _satisfied(self, cid: str, state: Dict[str, dict]) -> bool:
        """Installed according to the record, except the part this job repairs or rebuilds: that one runs again."""
        return cid != self.repair_id and self.catalog.satisfied(cid, state)

    def _keeps_files(self, comp: Component) -> bool:
        """A repair runs over an install that worked, so rollback must never delete it, whatever the repair does or fails to do.
        A rebuild starts from nothing, and what it made is rolled back like any other part's."""
        return comp.id == self.repair_id and self.repair_mode != "rebuild"

    def _begin_rebuild(self) -> None:
        """A rebuild starts the part again from nothing (S42): its files and its remembered build times go. This is done inside the
        install lock, and only by the job that began the rebuild, never by one that resumes it (what its journal says finished is kept)."""
        comp = self.catalog.components.get(self.repair_id or "")
        if comp is None or self.repair_mode != "rebuild" or self.resume_from is not None:
            return
        for path in component_paths(self.prefix, comp):
            shutil.rmtree(path, ignore_errors=True)
        self.prefix.forget_durations(comp.id)

    # ---- weighted progress (SETUP.INSTALL: transfer steps by bytes, builds by remembered duration) ----------------------
    def _weigh(self, plan: List[Component], state: Dict[str, dict]) -> None:
        caps = self.system.capabilities
        remembered = self.prefix.remembered_durations() if not self.dry_run else {}
        planned = {c["id"]: c for c in (self.plan_doc or {}).get("components", [])}
        for comp in plan:
            if self._satisfied(comp.id, state):
                continue
            for i, step in enumerate(comp.install):
                if not step_applies(step, caps):
                    continue
                weight = None
                entry = next((s for s in planned.get(comp.id, {}).get("steps", []) if s.get("manifest_step", s.get("index")) == i), None)
                if entry and entry.get("seconds"):
                    weight = (entry["seconds"][0] + entry["seconds"][1]) / 2
                elif remembered.get(f"{comp.id}:{i}:{step['type']}"):
                    weight = remembered[f"{comp.id}:{i}:{step['type']}"]["seconds"]
                elif step.get("est_seconds"):
                    weight = (step["est_seconds"][0] + step["est_seconds"][1]) / 2
                elif step.get("size"):
                    weight = step["size"] / 2e6
                self._weights[(comp.id, i)] = max(float(weight or 10.0), 1.0)

    def _progress_doc(self, label: str) -> dict:
        total = self._done_weight + sum(self._weights.values())
        done = self._done_weight
        indeterminate = self._current_step is not None and self._current_fraction is None
        if self._current_step is not None and self._current_fraction is not None:
            done += self._weights.get(self._current_step, 0.0) * min(max(self._current_fraction, 0.0), 1.0)
        fraction = round(min(done / total, 1.0), 4) if total else None
        remaining = max(total - done, 0.0) if total else None
        return {"fraction": fraction, "indeterminate": indeterminate or not total, "eta_s": round(remaining) if remaining is not None else None,
                "label": label, "weighted_by": "bytes_and_duration", "can_run_example": self.can_run_example()}

    def _emit_progress(self, label: str, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_progress_event < PROGRESS_EVERY:
            return
        self._last_progress_event = now
        self._emit("install.progress", **self._progress_doc(label))

    def can_run_example(self) -> bool:
        """The Starter parts are installed and their checks passed (UX_SPEC 'Start before the tail')."""
        if self.dry_run:
            return False
        try:
            state = self.prefix.read_state()
        except Exception:        # noqa: BLE001
            return False
        for cid in STARTER_PARTS:
            if cid == "autodock-gpu" and not (self.system.capabilities & {"gpu:nvidia", "opencl"}):
                continue
            if not self.catalog.satisfied(cid, state):
                return False
            entry = state.get(cid) or {}
            if cid in state and (entry.get("health") or {}).get("state") == "cannot_start":
                return False
        return True

    # ---- the control file: the API (another process) drives this job through it (UX_SPEC I-5) -----------------------------
    def apply_control(self, record: dict) -> None:
        """One command: pause | resume | stop | cancel_after | skip {component} | retry {component}."""
        cmd = record.get("cmd")
        if cmd == "pause":
            self.pause()
        elif cmd == "resume":
            self.resume()
        elif cmd == "stop":
            self.cancel()
        elif cmd == "cancel_after":
            self.cancel(after_component=True)
        elif cmd == "skip" and record.get("component"):
            self.skip(record["component"])
        elif cmd == "retry" and record.get("component"):
            self.control.retry_component(record["component"])

    def poll_controls(self) -> int:
        """Apply the commands appended since the last poll; returns how many were applied."""
        if self.control_file is None:
            return 0
        records = read_controls(self.control_file)
        new = records[self._controls_seen:]
        self._controls_seen = len(records)
        for record in new:
            self.apply_control(record)
        return len(new)

    def _control_loop(self) -> None:
        while not self._control_stop.wait(self._control_poll_s):
            try:
                self.poll_controls()
            except Exception:        # noqa: BLE001  a torn control line must never take the job down
                continue

    # ---- the job -------------------------------------------------------------------------------------------------------
    def run(self, selected: List[str]) -> dict:
        caps = self.system.capabilities
        plan = [c for c in self.catalog.resolve(selected, caps) if not c.hidden]
        self._plan_components = plan
        stale = None
        self.started_at = time.monotonic()
        if not self.dry_run:
            stale = self.prefix.acquire_lock(self.install_id, self.face)
        poller = None
        try:                                      # from here on the lock is given back whatever fails, a full disk opening the journal included (F135)
            if not self.dry_run:
                self._open_files()
            if self.control_file is not None:
                self._controls_seen = len(read_controls(self.control_file))      # commands for an earlier run of this id are history
                poller = threading.Thread(target=self._control_loop, daemon=True, name=f"install-control-{self.install_id}")
                poller.start()
            if self.plan_doc is not None:
                self._emit("install.plan", plan=with_ranges(self.plan_doc))      # clients read time estimates as Ranges (F254); the job keeps the lists
            self._emit("install.started", selected=list(selected), components=[c.id for c in plan], dry_run=self.dry_run,
                       prefix=self.prefix.display, face=self.face, source=self.face, pid=os.getpid(), plan_hash=self.plan_hash,
                       cleared_stale_lock=stale.to_dict() if stale else None, resumed_from=self.resume_from.get("install_id") if self.resume_from else None)
            state = self.prefix.read_state() if not self.dry_run else {}
            if self.prefix.recovery:
                self._emit_error(None, None, error_object("E_STATE_CORRUPT", rebuilt=" and rebuilt it from what is on disk" if self.prefix.recovery["from"] == "scan" else "",
                                                          raw=self.prefix.recovery.get("raw", ""), subject={"kind": "install", "id": self.install_id}))
            self._begin_rebuild()
            self._weigh(plan, state)
            self._emit_progress("Starting", force=True)
            for index, comp in enumerate(plan):
                if self.control.cancel.is_set():
                    self.results[comp.id] = ComponentResult(comp.id, "not_attempted", message="cancelled before it started")
                    self._emit("component.finished", component=comp.id, status="not_attempted", reason="cancelled", waiting_for=None,
                               version=None, sha256=None, smoke_test=None, error=None, duration_s=0.0)
                    continue
                if comp.id in self.control.skip:
                    self.results[comp.id] = ComponentResult(comp.id, "not_attempted", message="skipped by you")
                    self._emit("component.finished", component=comp.id, status="not_attempted", reason="skipped", waiting_for=None,
                               version=None, sha256=None, smoke_test=None, error=None, duration_s=0.0)
                    continue
                if not self.dry_run and self._satisfied(comp.id, state):
                    self.results[comp.id] = ComponentResult(comp.id, "skipped", message="already installed")
                    self._emit("component.finished", component=comp.id, status="skipped", reason="already installed", waiting_for=None,
                               version=(state.get(comp.id) or {}).get("version"), sha256=None, smoke_test=None, error=None, duration_s=0.0)
                    continue
                waiting = [d for d in self.catalog.deps_of(comp, caps) if d in self.results and self.results[d].status in ("failed", "installed_not_working", "cancelled", "not_attempted")]
                if waiting:
                    self.results[comp.id] = ComponentResult(comp.id, "not_attempted", message=f"waiting for {waiting[0]}")
                    self._emit("component.finished", component=comp.id, status="not_attempted", reason=f"waiting for {waiting[0]}", waiting_for=waiting[0],
                               version=None, sha256=None, smoke_test=None, error=None, duration_s=0.0)
                    continue
                self._run_component(comp, index, len(plan), state)
                if self.control.cancel_after_component and index < len(plan) - 1:
                    self.control.stop()
            self.poll_controls()                     # a retry asked for while the last part ran is not lost
            self._run_retries(plan, state)
            return self._finish()
        finally:
            self._control_stop.set()
            if poller is not None:
                poller.join(timeout=2)
            if not self.dry_run:
                self.prefix.release_lock(self.install_id)
            self._close_files()

    def _run_retries(self, plan: List[Component], state: Dict[str, dict]) -> None:
        """Components a `retry` command named while the job ran: run them again (and the parts that waited for them)."""
        seen: Set[str] = set()
        while self.control.retry and not self.control.cancel.is_set():
            cid = self.control.retry.pop(0)
            if cid in seen:
                continue
            seen.add(cid)
            comp = next((c for c in plan if c.id == cid), None)
            if comp is None or self.results.get(cid) is None or self.results[cid].status not in ("failed", "installed_not_working", "not_attempted", "cancelled"):
                continue
            waiting_on_it = [c for c in plan if c.id != cid and self.results.get(c.id) is not None
                             and self.results[c.id].status == "not_attempted" and self.results[c.id].message == f"waiting for {cid}"]
            self.control.step_cancel.clear()
            self._run_component(comp, plan.index(comp), len(plan), state)
            for dep in waiting_on_it:
                if self.results[cid].status == "installed":
                    self._run_component(dep, plan.index(dep), len(plan), state)

    def _finish(self) -> dict:
        installed = [r.id for r in self.results.values() if r.status == "installed"]
        failed = [r.id for r in self.results.values() if r.status in ("failed", "installed_not_working")]
        skipped = [r.id for r in self.results.values() if r.status == "skipped"]
        not_attempted = [r.id for r in self.results.values() if r.status in ("not_attempted", "cancelled")]
        if self.control.cancel.is_set():
            status = "cancelled"
        elif failed and (installed or skipped):
            status = "partial"
        elif failed:
            status = "failed"
        else:
            status = "success"
        errors = {r.id: {"code": r.code, "message": r.message, "status": r.status} for r in self.results.values() if r.status in ("failed", "installed_not_working")}
        next_actions = []
        if failed:
            next_actions.append(fix("retry", "Retry the failed parts", "retry"))
        if status == "cancelled":
            next_actions += [fix("resume", "Resume", "apply"), fix("remove", "Remove what was installed", "apply")]
        duration = round(time.monotonic() - (self.started_at or time.monotonic()), 1)
        self._emit_progress("Finished" if status == "success" else status.capitalize(), force=True)
        self.finished = self._emit("install.finished", status=status, installed=installed, failed=failed, skipped=skipped,
                                   not_attempted=not_attempted, errors=errors, next=next_actions, dry_run=self.dry_run, duration_s=duration,
                                   log_path=display_path(self.prefix.log_file(self.install_id)) if not self.dry_run else None,
                                   lock_path=display_path(self.prefix.lock_file) if not self.dry_run else None)
        if not self.dry_run and status in ("success", "partial"):
            self.prefix.clear_recovery()
        return self.finished

    # ---- one component ------------------------------------------------------------------------------------------------
    def _run_component(self, comp: Component, index: int, count: int, state: Dict[str, dict]) -> None:
        caps = self.system.capabilities
        self.current = comp.id
        self.control.step_cancel.clear()
        started = time.monotonic()
        result = ComponentResult(comp.id, "running")
        self.results[comp.id] = result
        self._emit("component.started", component=comp.id, index=index, count=count, title=comp.display_title, name=comp.name)
        self._emit_progress(f"Installing {index + 1} of {count}: {comp.display_title}", force=True)
        done_before = self._steps_done_before(comp.id)
        try:
            steps = list(enumerate(comp.install))
            applicable = [(i, s) for i, s in steps if step_applies(s, caps)]
            for i, step in steps:
                if not step_applies(step, caps):
                    which = [t for t in step.get("when", []) if t not in caps] + [t for t in step.get("unless", []) if t in caps]
                    self._emit("step.skipped", component=comp.id, step=i, title=step.get("title", step["type"]),
                               reason=f"not for this computer ({', '.join(which)})", token=which[0] if which else None)
            for n, (i, step) in enumerate(applicable):
                if str(i) in done_before and done_before[str(i)] == step_signature(step):
                    self._emit("step.skipped", component=comp.id, step=i, title=step.get("title", step["type"]), reason="finished before the interruption", token=None)
                    self._done_weight += self._weights.pop((comp.id, i), 0.0)
                    continue
                if comp.id in self.control.skip:
                    raise InstallError("skipped", "E_SKIPPED")
                if not self.control.wait(lambda: self._emit("install.paused", reason="requested", component=comp.id, step=i, at={"component": comp.id, "step": i}),
                                         lambda: self._emit("install.resumed", component=comp.id, step=i)):
                    raise InstallError("cancelled", "E_CANCELLED")
                result.steps.append(self._run_step(comp, i, n, len(applicable), step))
            self._verify(comp, result, state, started)
        except InstallError as err:
            self._fail(comp, result, err, started)
        except Exception as exc:      # noqa: BLE001  anything unexpected is reported, never a traceback to the user
            self._fail(comp, result, InstallError(f"{type(exc).__name__}: {exc}", "E_INTERNAL", data={"reason": str(exc)}), started)
        finally:
            self.current = None
            self._current_step, self._current_fraction = None, None
            self._emit_progress(f"Installing {index + 1} of {count}", force=True)

    def _steps_done_before(self, cid: str) -> Dict[str, str]:
        if not self.resume_from:
            return {}
        comp = self.resume_from.get("components", {}).get(cid) or {}
        return {k: v.get("signature", "") for k, v in comp.get("steps", {}).items() if v.get("status") == "ok"}

    def _step_estimate(self, comp: Component, index: int, step: dict) -> Tuple[Optional[List[float]], str]:
        planned = next((s for c in (self.plan_doc or {}).get("components", []) if c["id"] == comp.id
                        for s in c.get("steps", []) if s.get("manifest_step", s.get("index")) == index), None)
        if planned:
            return planned.get("seconds"), planned.get("evidence", "unverified")
        remembered = (self.prefix.remembered_durations() if not self.dry_run else {}).get(f"{comp.id}:{index}:{step['type']}")
        if remembered:
            return [round(remembered["seconds"] * 0.8), round(remembered["seconds"] * 1.2) + 1], "your_history"
        if step.get("est_seconds"):
            return list(step["est_seconds"]), "estimate"
        return None, "unverified"

    def _run_step(self, comp: Component, index: int, n: int, of: int, step: dict) -> dict:
        title = step.get("title", step["type"])
        shown = subst({k: v for k, v in step.items() if k in ("cmd", "url", "repo", "tag", "asset", "packages", "dest")}, self.prefix, comp, self.system)
        est, evidence = self._step_estimate(comp, index, step)
        command = [redact(part) for part in shown.get("cmd", [])] if shown.get("cmd") else None
        self._emit("step.started", component=comp.id, step=index, n=n, of=of, count=of, step_type=step["type"], title=title,
                   why=step.get("why", ""), command=command, indeterminate=bool(step.get("indeterminate")), signature=step_signature(step),
                   hosts=comp.hosts, phases=PHASES.get(step["type"], []), est_seconds=as_range(est), evidence=evidence,
                   resumable=step["type"] in RESUMABLE_TYPES)
        self._current_step, self._current_fraction = (comp.id, index), None
        started = time.monotonic()
        attempt = 0
        paused_s = 0.0                            # how long the user kept this step waiting (the disk was full): not its work (F133)
        bytes_seen = {"n": 0, "activity": time.monotonic(), "attempt": 1, "stalled": False, "stop": False, "waiting": False}
        batcher = _LogBatcher(lambda stream, offset, lines: self._emit("step.log", component=comp.id, step=index, stream=stream, lines=lines, offset=offset))

        def on_progress(payload: dict) -> None:
            bytes_seen["n"] = payload.get("bytes_done") or bytes_seen["n"]
            bytes_seen["activity"] = time.monotonic()
            bytes_seen["stalled"] = False
            fraction = None
            if payload.get("bytes_total") and payload.get("bytes_done") is not None:
                fraction = payload["bytes_done"] / payload["bytes_total"]
            elif payload.get("phase") == "linking" and payload.get("items_total") and payload.get("items_done") is not None:
                fraction = payload["items_done"] / payload["items_total"]
            elif payload.get("percent") is not None:
                fraction = payload["percent"] / 100.0
            self._current_fraction = fraction
            payload = {"elapsed_s": round(time.monotonic() - started, 1), "lines": 0, "last_line": None, "fraction": None if fraction is None else round(fraction, 4),
                       "bytes_done": None, "bytes_total": None, "items_done": None, "items_total": None, "rate_bps": None, "eta_s": None, **payload}
            self._emit("step.progress", component=comp.id, step=index, **payload)
            self._emit_progress(f"{payload.get('phase', 'running').capitalize()} {comp.display_title}")

        def on_log(stream: str, text: str) -> None:
            text = redact(text)
            bytes_seen["activity"] = time.monotonic()
            bytes_seen["stalled"] = False
            batcher.add(stream, text, self._write_log(comp.id, stream, text))

        def on_retry(info: dict) -> None:
            bytes_seen["attempt"] = info["attempt"]
            bytes_seen["activity"] = time.monotonic()
            self._emit("step.retrying", component=comp.id, step=index, attempt=info["attempt"], of=info.get("of"), max_attempts=info.get("of"),
                       delay_s=info.get("delay_s"),
                       error=error_object(info["code"], cause=info.get("error", ""), effect="", subject={"kind": "component", "id": comp.id}))

        def watchdog() -> None:
            while not bytes_seen["stop"]:
                time.sleep(0.2)
                if bytes_seen["waiting"]:                 # the step waits for the person (a full disk): that is not the step's silence (N095)
                    continue
                quiet = time.monotonic() - bytes_seen["activity"]
                if quiet >= self.stall_seconds and not bytes_seen["stalled"]:
                    bytes_seen["stalled"] = True
                    self._emit("step.stalled", component=comp.id, step=index, since_s=round(quiet), attempt=bytes_seen["attempt"],
                               max_attempts=5, next_retry_s=RETRY_DELAYS[min(bytes_seen["attempt"] - 1, len(RETRY_DELAYS) - 1)] * self.delay_scale)

        guard = threading.Thread(target=watchdog, daemon=True)
        guard.start()
        ctx = StepContext(self.prefix, comp, self.system, self.log or (lambda _: None), self.dry_run, index, self.control.step_cancel,
                          on_progress, on_log, on_retry, self.delay_scale)
        try:
            while True:
                attempt += 1
                bytes_seen["attempt"] = attempt
                try:
                    self.executor.run_step(step, ctx)
                    break
                except InstallError as err:
                    if err.code == "E_CANCELLED" and not self.control.cancel.is_set() and comp.id in self.control.skip:
                        err = InstallError("skipped", "E_SKIPPED")
                    if err.pause and not self.dry_run:
                        self._emit_error(comp, index, error_object(err.code, component=comp.display_title, raw=err.raw_tail, subject={"kind": "component", "id": comp.id},
                                                                   fixes=[fix("continue", "Continue", "apply"), fix("stop", "Stop", "apply")], **err.data))
                        self.control.pause()
                        waiting_since = time.monotonic()
                        bytes_seen["waiting"] = True
                        try:
                            resumed = self.control.wait(lambda: self._emit("install.paused", reason=err.code, component=comp.id, step=index, at={"component": comp.id, "step": index}),
                                                        lambda: self._emit("install.resumed", component=comp.id, step=index))
                        finally:
                            bytes_seen["activity"], bytes_seen["waiting"] = time.monotonic(), False     # the silence is counted from the moment the step goes on
                        paused_s += time.monotonic() - waiting_since
                        if not resumed:
                            raise InstallError("cancelled", "E_CANCELLED")
                        continue
                    if err.retryable and attempt < 3 and not self.control.cancel.is_set():
                        delay = RETRY_DELAYS[min(attempt - 1, len(RETRY_DELAYS) - 1)] * self.delay_scale
                        on_retry({"attempt": attempt + 1, "of": 3, "delay_s": delay, "code": err.code, "error": str(err)})
                        time.sleep(delay)
                        continue
                    duration = time.monotonic() - started - paused_s
                    batcher.flush()
                    status = "cancelled" if err.code in ("E_CANCELLED", "E_SKIPPED") else "failed"
                    self._emit("step.finished", component=comp.id, step=index, status=status, duration_s=round(duration, 1), bytes=bytes_seen["n"],
                               bytes_transferred=bytes_seen["n"] or None, sha256=step.get("sha256"), signature=step_signature(step), code=err.code)
                    err.data.setdefault("duration_s", round(duration, 1))
                    raise
        finally:
            bytes_seen["stop"] = True
        batcher.flush()
        duration = time.monotonic() - started - paused_s
        self._emit("step.finished", component=comp.id, step=index, status="ok", duration_s=round(duration, 1), bytes=bytes_seen["n"],
                   bytes_transferred=bytes_seen["n"] or None, sha256=step.get("sha256"), signature=step_signature(step))
        self._done_weight += self._weights.pop((comp.id, index), 0.0)
        self._current_step, self._current_fraction = None, None
        if not self.dry_run and attempt == 1:     # a step that was paused or tried again is not a measurement of how long this machine takes (F133)
            self.prefix.remember_duration(f"{comp.id}:{index}:{step['type']}", duration, {"title": title, "targets": self.system.cuda_targets})
        return {"index": index, "type": step["type"], "title": title, "duration_s": round(duration, 1), "sha256": step.get("sha256"),
                "url": step.get("url"), "commit": step.get("commit"), "tag": step.get("tag"), "asset": step.get("asset"),
                "repo": step.get("repo"), "packages": step.get("packages")}

    def _gpu_name(self) -> Optional[str]:
        return self.system.gpus[0].name if self.system.gpus else None

    def _verify(self, comp: Component, result: ComponentResult, state: Dict[str, dict], started: float) -> None:
        test = smoke_test_for(comp)
        self._emit("component.verifying", component=comp.id, check=bool(comp.check), selftest=comp.selftest, test=test["id"], title=test["title"])
        if self.dry_run:
            result.status = "installed"
            self._emit("component.finished", component=comp.id, status="installed", dry_run=True, version=None, sha256=None,
                       smoke_test=smoke_test_doc(comp, None, None, self._gpu_name()), error=None, duration_s=0.0, waiting_for=None)
            return
        t0 = time.monotonic()
        verify = getattr(self.executor, "verify", None)
        verdict = verify(comp, self.prefix, self.system) if verify else verify_component(comp, self.prefix, self.system)
        test_seconds = round(time.monotonic() - t0, 2)
        duration = time.monotonic() - started
        health = {"state": "verified" if verdict["ok"] and verdict["kind"] != "none" else ("unverified" if verdict["ok"] else "cannot_start"),
                  "kind": verdict["kind"], "message": verdict.get("message"), "code": verdict.get("code"), "checked_at": now_iso()}
        smoke = smoke_test_doc(comp, verdict, test_seconds, self._gpu_name())
        sha = next((s.get("sha256") for s in result.steps if s.get("sha256")), None)
        entry = {"name": comp.name, "group": comp.group, "title": comp.display_title, "version": verdict.get("version") or comp.version or None,
                 "installed_at": now_iso(), "install_id": self.install_id, "duration_s": round(duration, 1),
                 "host": host_fingerprint(self.system, self.prefix), "steps": result.steps, "health": health, "smoke_test": smoke,
                 "relocatable": comp.relocatable, "rebuild_on": comp.rebuild_on, "selftest": comp.selftest, "sha256": sha,
                 "cudart": verdict.get("cudart"), "variant": variant_of(comp, self.system.capabilities)}
        merged = self.prefix.update_state(lambda current: current.__setitem__(comp.id, entry))       # only this part's entry: the rest is read now (F127)
        state.clear()
        state.update(merged)                                                                           # what later parts check against is what is on disk
        result.version = entry["version"]
        result.duration_s = round(duration, 1)
        if verdict["ok"]:
            result.status = "installed"
            self._emit("component.finished", component=comp.id, status="installed", version=entry["version"], sha256=sha, duration_s=result.duration_s,
                       smoke_test=smoke, error=None, waiting_for=None)
            return
        result.status, result.code, result.message = "installed_not_working", verdict.get("code"), verdict.get("message", "")
        result.error = error_object(result.code or "E_INTERNAL", component=comp.display_title, raw=verdict.get("raw", ""),
                                    subject={"kind": "component", "id": comp.id}, fixes=self._fixes_for(result.code, comp),
                                    need=verdict.get("need"), have=verdict.get("have"), library=verdict.get("library"), provider="a GPU library component",
                                    reason=verdict.get("message", ""))
        self._emit_error(comp, None, result.error)
        self._emit("component.finished", component=comp.id, status="installed_not_working", version=entry["version"], sha256=sha, code=result.code,
                   duration_s=result.duration_s, smoke_test=smoke, error=result.error, waiting_for=None, message=result.message)

    def _fixes_for(self, code: Optional[str], comp: Component) -> List[dict]:
        if code in ("E_GLIBC_TOO_OLD", "E_GLIBCXX_TOO_OLD"):
            return [fix("remove", f"Remove {comp.display_title}", "apply"), fix("remote", "Use it on another computer later", "navigate", to="/engines")]
        if code == "E_WRONG_ARCH":
            return [fix("rebuild", "Rebuild for this computer", "apply")]
        if code == "E_DRIVER_TOO_OLD":
            return [fix("recheck", "Check again after updating", "recheck", check_ids=["P14"]), fix("skip", f"Skip {comp.display_title}", "apply")]
        if code == "E_LIB_MISSING":
            return [fix("repair", "Repair", "apply")]
        return [fix("retry", "Retry this step", "retry"), fix("report", "Copy support report", "apply")]

    def _emit_error(self, comp: Optional[Component], step: Optional[int], error: dict) -> dict:
        raw_tail = (error.get("raw") or "").splitlines()[-40:]
        return self._emit("error", component=comp.id if comp else None, step=step, error=error, raw_tail=raw_tail, code=error["code"], title=error["title"])

    def _system_step(self, comp: Component, err: InstallError) -> Optional[dict]:
        commands = [f["command"] for f in err.fixes if f.get("kind") == "command"]
        if not commands:
            return None
        package = err.data.get("package") or err.data.get("tool") or "a system package"
        return {"id": f"needs:{package}", "title": f"{comp.display_title} needs {err.data.get('tool', package)}, which only an administrator can install",
                "lines": [{"package": package, "why": f"{comp.display_title} cannot continue without it", "needed_by": [comp.id]}],
                "command": {"text": "\n".join(c["text"] for c in commands), "needs_root": True},
                "message_for_admin": f"Please install the package {package} on this computer: {commands[0]['text']}. Ligandry ({comp.display_title}) needs it.",
                "check_ids": ["P12", "P13"], "leave_out": [{"component": comp.id, "loses": f"{comp.why or comp.display_title}"}], "wsl": bool(self.system.wsl)}

    def _fail(self, comp: Component, result: ComponentResult, err: InstallError, started: float) -> None:
        duration = time.monotonic() - started
        cancelled = err.code in ("E_CANCELLED", "E_SKIPPED")
        rolled_back = (cancelled or err.rollback) and not self._keeps_files(comp)
        if rolled_back:
            self._rollback(comp, reason="cancelled" if err.code == "E_CANCELLED" else ("skipped" if cancelled else err.code))
        result.status = "cancelled" if err.code == "E_CANCELLED" else ("not_attempted" if err.code == "E_SKIPPED" else "failed")
        result.code, result.message, result.duration_s = err.code, str(err), round(duration, 1)
        if not cancelled:
            values = {"component": comp.display_title, "tool": err.data.get("tool", "the tool"), "duration": f"{err.data.get('duration_s', duration):.0f} s",
                      "id": self.install_id, **{k: v for k, v in err.data.items() if k not in ("component", "tool", "duration")}}
            fixes = err.fixes or [fix("retry", "Retry this step", "retry"), fix("report", "Copy support report", "apply")]
            result.error = error_object(err.code, raw=redact(err.raw_tail), subject={"kind": "component", "id": comp.id}, fixes=fixes, **values)
            if err.code == "E_SUDO_NEEDED":
                self._emit("needs_input", component=comp.id, checks=["P12", "P13"], commands=[f["command"] for f in err.fixes if f.get("kind") == "command"],
                           system_step=self._system_step(comp, err))
            self._emit_error(comp, None, result.error)
        self._emit("component.finished", component=comp.id, status=result.status, code=result.code, duration_s=result.duration_s,
                   message=result.message, rolled_back=rolled_back, error=result.error, smoke_test=None, version=None, sha256=None,
                   waiting_for=None, reason="skipped" if err.code == "E_SKIPPED" else None)

    def _rollback(self, comp: Component, reason: str) -> None:
        paths = component_paths(self.prefix, comp)
        self._emit("rollback.started", component=comp.id, reason=reason, removing=[display_path(p) for p in paths if p.exists()],
                   removes=[display_path(p) for p in paths if p.exists()], keeps=["downloaded files in the cache"])
        if not self.dry_run:
            for path in paths:
                shutil.rmtree(path, ignore_errors=True)
        self._emit("rollback.finished", component=comp.id, removed=[display_path(p) for p in paths], kept=["downloaded files in the cache"])

    # ---- control from other threads -------------------------------------------------------------------------------------
    def pause(self) -> None:
        self.control.pause()

    def resume(self) -> None:
        self.control.resume()

    def cancel(self, after_component: bool = False) -> None:
        if after_component:
            self.control.cancel_after()
        else:
            self.control.stop()

    def skip(self, cid: str) -> None:
        self.control.skip_component(cid, self.current)


# ---- the plain functions the CLI and tests use ------------------------------------------------------------------------
def install(catalog: Catalog, selected: List[str], prefix: Prefix, log: Log = print,
            dry_run: bool = False, system: Optional[SystemInfo] = None, on_event: Optional[EventSink] = None,
            executor: Optional[Any] = None, face: str = "terminal") -> List[str]:
    """Install selected components (plus dependencies). Returns the ids installed by this call.

    Independent components continue after a failure; the first failure is raised at the end so callers that expect
    an exception (the CLI, tests) still get one. A component whose result is unusable is removed again so a retry
    starts clean; one that failed on the network keeps its files for a resume.
    """
    job = Installer(catalog, prefix, system, log=log, on_event=on_event, dry_run=dry_run, executor=executor, face=face)
    outcome = job.run(selected)
    failed = [job.results[c] for c in outcome["failed"]]
    if failed:
        first = failed[0]
        raise InstallError(f"{first.id}: {first.message}", first.code or "E_INTERNAL", subject={"kind": "component", "id": first.id})
    return list(outcome["installed"])


def _discard(prefix: Prefix, comp: Component) -> None:
    for path in component_paths(prefix, comp):
        shutil.rmtree(path, ignore_errors=True)


def _dir_bytes(path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.lstat(os.path.join(root, name)).st_size
            except OSError:
                continue
    return total


def removal_preview(catalog: Catalog, cid: str, prefix: Prefix) -> dict:
    """What removing a component would delete and keep, and which installed components need it (UX_SPEC 3.14)."""
    comp = catalog.get(cid)
    state = prefix.read_state()
    paths = [p for p in component_paths(prefix, comp) if p.exists()]
    sizes = [{"path": display_path(p), "bytes": _dir_bytes(p)} for p in paths]
    dependants = [d for d in catalog.dependents(cid) if d in state]
    return {"component": cid, "installed": cid in state, "removes": sizes, "bytes": sum(s["bytes"] for s in sizes),
            "dependants": dependants, "keeps": ["your screens, molecule sets and maps", "downloaded files in the cache"] + [f"data in {display_path(prefix.root / rel)}" for rel in prefix.data_paths_present()]}


def uninstall(catalog: Catalog, cid: str, prefix: Prefix, log: Log = print, force: bool = False) -> None:
    """Remove a part: its steps, its files and its record. It takes the install lock like an install does, so it never runs beside one (an
    install that is running would write the record back with the part in it, without its files) and none starts meanwhile (F127)."""
    lock_id = unique_install_id()
    prefix.acquire_lock(lock_id, "uninstall")          # E_LOCKED while an installation runs
    try:
        state = prefix.read_state()
        blockers = [d for d in catalog.dependents(cid) if d in state]
        if blockers and not force:
            raise InstallError(f"Cannot remove '{cid}': required by {', '.join(blockers)} (use --force)", "E_INVALID",
                               data={"dependants": blockers, "reason": f"{', '.join(blockers)} need it"})
        comp = catalog.get(cid)
        for step in comp.uninstall:
            from .steps import run_step
            run_step(step, comp, prefix, log)
        _discard(prefix, comp)                     # includes named envs such as dynamicbind-relax; never user data
        prefix.update_state(lambda current: current.pop(cid, None))
        log(f"[removed] {cid}")
    finally:
        prefix.release_lock(lock_id)
