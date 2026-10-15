"""The install job: components in order, every step streamed as events, pause and cancel, verification, journal.

One job produces one event stream (UX_SPEC 3.11) that the terminal and the browser render identically. Failure is
per component and per step (I-7): a component that fails is reported with a stable code and the others continue;
the result is rolled back only when it is corrupt or unusable (a failed build, a damaged download), never after a
network blink. Every event is appended to `<prefix>/.install/<id>.jsonl`, so a killed server can report what
happened and resume (S32). "Installed" means the component's check ran (I-6); a component whose check fails is
"installed but not working" (S35), never "installed".
"""

from __future__ import annotations

import os
import re
import shutil
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional

from ..components import Catalog, Component
from ..runtime import cuda_environment, cudart_probe, driver_too_old, probe_report
from ..system import SystemInfo, detect, display_path
from .download import RETRY_DELAYS
from .errors import InstallError
from .messages import error_object, fix
from .state import Prefix, host_fingerprint, now_iso, unique_install_id
from .steps import StepContext, component_paths, execute_step, step_applies, step_signature, subst

Log = Callable[[str], None]
EventSink = Callable[[dict], None]
Verifier = Callable[[Component, Prefix, SystemInfo], dict]
VERIFIERS: Dict[str, Verifier] = {}          # selftest name -> a real tiny job (engines register theirs; UX_SPEC SETUP.TEST)

_SECRETS = (re.compile(r"(gh[pousr]_[A-Za-z0-9]{20,})"), re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._-]{10,}"),
            re.compile(r"(?i)(token[=:]\s*)[A-Za-z0-9._-]{8,}"), re.compile(r"(://[^/@:\s]+:)[^/@\s]+(@)"))


def redact(text: str) -> str:
    """Tokens and proxy credentials never reach the log file, the event stream or a support report (AC-SETUP.INSTALL-05)."""
    for pattern in _SECRETS:
        text = pattern.sub(lambda m: (m.group(1) if m.lastindex else "") + "***" + (m.group(2) if m.lastindex and m.lastindex >= 2 else ""), text)
    return text


class Control:
    """Pause (at step boundaries), stop (kill the running step) and cancel-after-this-part, from any thread."""

    def __init__(self) -> None:
        self._resume = threading.Event()
        self._resume.set()
        self.cancel = threading.Event()
        self.cancel_after_component = False
        self.paused = False

    def pause(self) -> None:
        self._resume.clear()

    def resume(self) -> None:
        self._resume.set()

    def stop(self) -> None:
        self.cancel.set()
        self._resume.set()

    def cancel_after(self) -> None:
        self.cancel_after_component = True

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


class Installer:
    """One install job. `run()` blocks; `control` is driven from other threads (the API) or signal handlers (the CLI)."""

    def __init__(self, catalog: Catalog, prefix: Prefix, system: Optional[SystemInfo] = None, *, install_id: Optional[str] = None,
                 face: str = "browser", on_event: Optional[EventSink] = None, log: Optional[Log] = None, dry_run: bool = False,
                 executor: Optional[Any] = None, delay_scale: float = 1.0, resume: Optional[dict] = None,
                 plan_hash: Optional[str] = None, selection: Optional[dict] = None):
        self.catalog, self.prefix = catalog, prefix
        self.system = system or detect(prefix.root)
        self.install_id = install_id or unique_install_id()
        self.face, self.dry_run, self.delay_scale = face, dry_run, delay_scale
        self.on_event, self.log = on_event, log
        self.executor = executor or RealExecutor()
        self.resume_from = resume
        self.plan_hash, self.selection = plan_hash, selection or {}
        self.control = Control()
        self.seq = 0
        self.events: List[dict] = []
        self.results: Dict[str, ComponentResult] = {}
        self.current: Optional[str] = None
        self.finished: Optional[dict] = None
        self._journal = None
        self._logfile = None
        self._lock = threading.Lock()

    # ---- events -----------------------------------------------------------------------------------------------------
    def _emit(self, type_: str, **payload: Any) -> dict:
        with self._lock:
            event = {"seq": self.seq, "epoch": 1, "ts": now_iso(), "install_id": self.install_id, "type": type_, **payload}
            self.seq += 1
            self.events.append(event)
            if self._journal is not None:
                import json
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
        self._logfile = open(self.prefix.log_file(self.install_id), "a")

    def _close_files(self) -> None:
        for fh in (self._journal, self._logfile):
            if fh is not None:
                fh.close()
        self._journal = self._logfile = None

    def _write_log(self, component: str, stream: str, line: str) -> None:
        if self._logfile is not None:
            self._logfile.write(f"{now_iso()} {component} {stream} {line}\n")

    # ---- the job -------------------------------------------------------------------------------------------------------
    def run(self, selected: List[str]) -> dict:
        caps = self.system.capabilities
        plan = [c for c in self.catalog.resolve(selected, caps) if not c.hidden]
        stale = None
        if not self.dry_run:
            stale = self.prefix.acquire_lock(self.install_id, self.face)
            self._open_files()
        try:
            self._emit("install.started", selected=list(selected), components=[c.id for c in plan], dry_run=self.dry_run,
                       prefix=self.prefix.display, face=self.face, pid=os.getpid(), plan_hash=self.plan_hash,
                       cleared_stale_lock=stale.to_dict() if stale else None, resumed_from=self.resume_from.get("install_id") if self.resume_from else None)
            state = self.prefix.read_state() if not self.dry_run else {}
            if self.prefix.recovery:
                self._emit("error", **error_object("E_STATE_CORRUPT", rebuilt=" and rebuilt it from what is on disk" if self.prefix.recovery["from"] == "scan" else "",
                                                   raw=self.prefix.recovery.get("raw", ""), subject={"kind": "install", "id": self.install_id}))
            for index, comp in enumerate(plan):
                if self.control.cancel.is_set():
                    self.results[comp.id] = ComponentResult(comp.id, "not_attempted", message="cancelled before it started")
                    self._emit("component.finished", component=comp.id, status="not_attempted", reason="cancelled")
                    continue
                if not self.dry_run and self.catalog.satisfied(comp.id, state):
                    self.results[comp.id] = ComponentResult(comp.id, "skipped", message="already installed")
                    self._emit("component.finished", component=comp.id, status="skipped", reason="already installed")
                    continue
                waiting = [d for d in self.catalog.deps_of(comp, caps) if d in self.results and self.results[d].status in ("failed", "installed_not_working", "cancelled", "not_attempted")]
                if waiting:
                    self.results[comp.id] = ComponentResult(comp.id, "not_attempted", message=f"waiting for {waiting[0]}")
                    self._emit("component.finished", component=comp.id, status="not_attempted", reason=f"waiting for {waiting[0]}", waiting_for=waiting[0])
                    continue
                self._run_component(comp, index, len(plan), state)
                if self.control.cancel_after_component and index < len(plan) - 1:
                    self.control.stop()
            return self._finish()
        finally:
            if not self.dry_run:
                self.prefix.release_lock(self.install_id)
            self._close_files()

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
            next_actions.append(fix("retry", "Retry the failed parts", "apply"))
        if status == "cancelled":
            next_actions += [fix("resume", "Resume", "apply"), fix("remove", "Remove what was installed", "apply")]
        self.finished = self._emit("install.finished", status=status, installed=installed, failed=failed, skipped=skipped,
                                   not_attempted=not_attempted, errors=errors, next=next_actions, dry_run=self.dry_run)
        if not self.dry_run and status in ("success", "partial"):
            self.prefix.clear_recovery()
        return self.finished

    # ---- one component ------------------------------------------------------------------------------------------------
    def _run_component(self, comp: Component, index: int, count: int, state: Dict[str, dict]) -> None:
        caps = self.system.capabilities
        self.current = comp.id
        started = time.monotonic()
        result = ComponentResult(comp.id, "running")
        self.results[comp.id] = result
        self._emit("component.started", component=comp.id, index=index, count=count, title=comp.display_title, name=comp.name)
        done_before = self._steps_done_before(comp.id)
        try:
            steps = list(enumerate(comp.install))
            applicable = [(i, s) for i, s in steps if step_applies(s, caps)]
            for i, step in steps:
                if not step_applies(step, caps):
                    which = [t for t in step.get("when", []) if t not in caps] + [t for t in step.get("unless", []) if t in caps]
                    self._emit("step.skipped", component=comp.id, step=i, title=step.get("title", step["type"]), reason=f"not for this computer ({', '.join(which)})")
            for n, (i, step) in enumerate(applicable):
                if str(i) in done_before and done_before[str(i)] == step_signature(step):
                    self._emit("step.skipped", component=comp.id, step=i, title=step.get("title", step["type"]), reason="finished before the interruption")
                    continue
                if not self.control.wait(lambda: self._emit("install.paused", reason="requested", component=comp.id, step=i),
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

    def _steps_done_before(self, cid: str) -> Dict[str, str]:
        if not self.resume_from:
            return {}
        comp = self.resume_from.get("components", {}).get(cid) or {}
        return {k: v.get("signature", "") for k, v in comp.get("steps", {}).items() if v.get("status") == "ok"}

    def _run_step(self, comp: Component, index: int, n: int, of: int, step: dict) -> dict:
        title = step.get("title", step["type"])
        shown = subst({k: v for k, v in step.items() if k in ("cmd", "url", "repo", "tag", "asset", "packages", "dest")}, self.prefix, comp, self.system)
        self._emit("step.started", component=comp.id, step=index, n=n, of=of, type=step["type"], title=title, why=step.get("why", ""),
                   command=redact(" ".join(shown.get("cmd", []))) if shown.get("cmd") else None, indeterminate=bool(step.get("indeterminate")),
                   signature=step_signature(step), hosts=comp.hosts)
        started = time.monotonic()
        attempt = 0
        bytes_seen = {"n": 0}

        def on_progress(payload: dict) -> None:
            bytes_seen["n"] = payload.get("bytes_done") or bytes_seen["n"]
            self._emit("step.progress", component=comp.id, step=index, **payload)

        def on_log(stream: str, text: str) -> None:
            text = redact(text)
            self._write_log(comp.id, stream, text)
            self._emit("step.log", component=comp.id, step=index, stream=stream, lines=[text])

        def on_retry(info: dict) -> None:
            self._emit("step.retrying", component=comp.id, step=index, attempt=info["attempt"], of=info.get("of"), delay_s=info.get("delay_s"),
                       error=error_object(info["code"], cause=info.get("error", ""), effect="", subject={"kind": "component", "id": comp.id}))

        ctx = StepContext(self.prefix, comp, self.system, self.log or (lambda _: None), self.dry_run, index, self.control.cancel,
                          on_progress, on_log, on_retry, self.delay_scale)
        while True:
            attempt += 1
            try:
                self.executor.run_step(step, ctx)
                break
            except InstallError as err:
                if err.pause and not self.dry_run:
                    self._emit("error", **error_object(err.code, component=comp.display_title, raw=err.raw_tail, subject={"kind": "component", "id": comp.id},
                                                       fixes=[fix("continue", "Continue", "apply"), fix("stop", "Stop", "apply")], **err.data))
                    self.control.pause()
                    if not self.control.wait(lambda: self._emit("install.paused", reason=err.code, component=comp.id, step=index),
                                             lambda: self._emit("install.resumed", component=comp.id, step=index)):
                        raise InstallError("cancelled", "E_CANCELLED")
                    continue
                if err.retryable and attempt < 3 and not self.control.cancel.is_set():
                    delay = RETRY_DELAYS[min(attempt - 1, len(RETRY_DELAYS) - 1)] * self.delay_scale
                    on_retry({"attempt": attempt + 1, "of": 3, "delay_s": delay, "code": err.code, "error": str(err)})
                    time.sleep(delay)
                    continue
                duration = time.monotonic() - started
                self._emit("step.finished", component=comp.id, step=index, status="cancelled" if err.code == "E_CANCELLED" else "failed",
                           duration_s=round(duration, 1), bytes=bytes_seen["n"], signature=step_signature(step), code=err.code)
                err.data.setdefault("duration_s", round(duration, 1))
                raise
        duration = time.monotonic() - started
        self._emit("step.finished", component=comp.id, step=index, status="ok", duration_s=round(duration, 1), bytes=bytes_seen["n"], signature=step_signature(step))
        if not self.dry_run:
            self.prefix.remember_duration(f"{comp.id}:{index}:{step['type']}", duration, {"title": title, "targets": self.system.cuda_targets})
        return {"index": index, "type": step["type"], "title": title, "duration_s": round(duration, 1), "sha256": step.get("sha256"),
                "url": step.get("url"), "commit": step.get("commit"), "tag": step.get("tag"), "asset": step.get("asset")}

    def _verify(self, comp: Component, result: ComponentResult, state: Dict[str, dict], started: float) -> None:
        self._emit("component.verifying", component=comp.id, check=bool(comp.check), selftest=comp.selftest)
        if self.dry_run:
            result.status = "installed"
            self._emit("component.finished", component=comp.id, status="installed", dry_run=True, version=None, smoke_test=None)
            return
        verdict = verify_component(comp, self.prefix, self.system)
        duration = time.monotonic() - started
        health = {"state": "verified" if verdict["ok"] and verdict["kind"] != "none" else ("unverified" if verdict["ok"] else "cannot_start"),
                  "kind": verdict["kind"], "message": verdict.get("message"), "code": verdict.get("code"), "checked_at": now_iso()}
        entry = {"name": comp.name, "group": comp.group, "title": comp.display_title, "version": verdict.get("version") or comp.version or None,
                 "installed_at": now_iso(), "install_id": self.install_id, "duration_s": round(duration, 1),
                 "host": host_fingerprint(self.system, self.prefix), "steps": result.steps, "health": health,
                 "relocatable": comp.relocatable, "rebuild_on": comp.rebuild_on, "selftest": comp.selftest,
                 "cudart": verdict.get("cudart")}
        state[comp.id] = entry
        self.prefix.write_state(state)
        result.version = entry["version"]
        result.duration_s = round(duration, 1)
        if verdict["ok"]:
            result.status = "installed"
            self._emit("component.finished", component=comp.id, status="installed", version=entry["version"], duration_s=result.duration_s,
                       smoke_test={"kind": verdict["kind"], "ok": True, "message": verdict.get("message")})
            return
        result.status, result.code, result.message = "installed_not_working", verdict.get("code"), verdict.get("message", "")
        self._emit("error", **error_object(result.code or "E_INTERNAL", component=comp.display_title, raw=verdict.get("raw", ""),
                                           subject={"kind": "component", "id": comp.id}, fixes=self._fixes_for(result.code, comp),
                                           need=verdict.get("need"), have=verdict.get("have"), library=verdict.get("library"), provider="a GPU library component",
                                           reason=verdict.get("message", "")))
        self._emit("component.finished", component=comp.id, status="installed_not_working", version=entry["version"], code=result.code,
                   duration_s=result.duration_s, smoke_test={"kind": verdict["kind"], "ok": False, "message": verdict.get("message")})

    def _fixes_for(self, code: Optional[str], comp: Component) -> List[dict]:
        if code == "E_GLIBC_TOO_OLD":
            return [fix("remove", f"Remove {comp.display_title}", "apply"), fix("remote", "Use it on another computer later", "navigate", to="/engines")]
        if code == "E_WRONG_ARCH":
            return [fix("rebuild", "Rebuild for this computer", "apply")]
        if code == "E_DRIVER_TOO_OLD":
            return [fix("recheck", "Check again after updating", "recheck", check_ids=["P14"]), fix("skip", f"Skip {comp.display_title}", "apply")]
        if code == "E_LIB_MISSING":
            return [fix("repair", "Repair", "apply")]
        return [fix("retry", "Retry this step", "apply"), fix("report", "Copy support report", "apply")]

    def _fail(self, comp: Component, result: ComponentResult, err: InstallError, started: float) -> None:
        duration = time.monotonic() - started
        cancelled = err.code == "E_CANCELLED"
        if cancelled or err.rollback:
            self._rollback(comp, reason="cancelled" if cancelled else err.code)
        result.status = "cancelled" if cancelled else "failed"
        result.code, result.message, result.duration_s = err.code, str(err), round(duration, 1)
        if not cancelled:
            values = {"component": comp.display_title, "tool": err.data.get("tool", "the tool"), "duration": f"{err.data.get('duration_s', duration):.0f} s",
                      **{k: v for k, v in err.data.items() if k not in ("component", "tool", "duration")}}
            fixes = err.fixes or [fix("retry", "Retry this step", "apply"), fix("report", "Copy support report", "apply")]
            if err.code == "E_SUDO_NEEDED":
                self._emit("needs_input", component=comp.id, checks=["P12"], commands=[f["command"] for f in err.fixes if f.get("kind") == "command"])
            self._emit("error", **error_object(err.code, raw=redact(err.raw_tail), subject={"kind": "component", "id": comp.id}, fixes=fixes, **values))
        self._emit("component.finished", component=comp.id, status=result.status, code=result.code, duration_s=result.duration_s,
                   message=result.message, rolled_back=cancelled or err.rollback)

    def _rollback(self, comp: Component, reason: str) -> None:
        paths = component_paths(self.prefix, comp)
        self._emit("rollback.started", component=comp.id, reason=reason, removing=[display_path(p) for p in paths if p.exists()])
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


def removal_preview(catalog: Catalog, cid: str, prefix: Prefix) -> dict:
    """What removing a component would delete and keep, and which installed components need it (UX_SPEC 3.14)."""
    comp = catalog.get(cid)
    state = prefix.read_state()
    paths = [p for p in component_paths(prefix, comp) if p.exists()]
    sizes = []
    for p in paths:
        total = 0
        for root, _dirs, files in os.walk(p):
            for name in files:
                try:
                    total += os.lstat(os.path.join(root, name)).st_size
                except OSError:
                    continue
        sizes.append({"path": display_path(p), "bytes": total})
    dependants = [d for d in catalog.dependents(cid) if d in state]
    return {"component": cid, "installed": cid in state, "removes": sizes, "bytes": sum(s["bytes"] for s in sizes),
            "dependants": dependants, "keeps": ["your screens, molecule sets and maps", "downloaded files in the cache"] + [f"data in {display_path(prefix.root / rel)}" for rel in prefix.data_paths_present()]}


def uninstall(catalog: Catalog, cid: str, prefix: Prefix, log: Log = print, force: bool = False) -> None:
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
    state.pop(cid, None)
    prefix.write_state(state)
    log(f"[removed] {cid}")
