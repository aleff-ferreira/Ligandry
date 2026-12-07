"""Install jobs as the API sees them: a detached process per install, its journal as the truth, a control file to drive it.

`POST /api/install` writes a job file and starts `python -m ligandry.installer --job <file>` in its own session and
process group (UX_SPEC I-5): closing the browser or the terminal never stops it. Everything the job does lands in
`<prefix>/.install/<id>.jsonl` (the journal); the API rebuilds the `InstallState` of API_CONTRACT 4.10 from it,
serves the stream of 4.11 from it, and notices an install that died without `install.finished` (S32, `interrupted`).
Pause, resume, stop, cancel-after, skip and retry are lines appended to `<id>.control.jsonl`, which the job polls.
A dry run has nothing to journal into the prefix, so it runs in a thread of this process and keeps its events in
memory; the same state builder reads both.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from ..components import Catalog
from ..paths import get_data
from ..system import SystemInfo, display_path
from .errors import InstallError
from .state import Prefix, now_iso, pid_alive, read_controls, read_journal, unique_install_id, write_control

TERMINAL = "install.finished"
RUNNING_STATES = ("running", "paused", "needs_input", "cancelling")
STEP_DONE = ("ok", "failed", "skipped", "cancelled")
START_TIMEOUT_S = 15.0


# ---- reading a journal incrementally ----------------------------------------------------------------------------------------
class JournalTail:
    """The events of the newest epoch in a journal, kept up to date by reading only what was appended.

    `_offset` counts the bytes already taken from the file, whatever their state: complete lines are parsed, and the
    bytes after the last newline wait in `_partial` until the job finishes writing that line. The offset advances by
    what was actually read, never by a size taken before the read: the job appends while this reads, and a stale size
    makes the next read take the same lines twice (every event of the overlap delivered twice to a client)."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._offset = 0
        self._partial = b""
        self.events: List[dict] = []
        self.epoch: Optional[int] = None
        self.all_events: List[dict] = []
        self._lock = threading.Lock()

    def refresh(self) -> List[dict]:
        with self._lock:
            try:
                size = self.path.stat().st_size
            except OSError:
                return self.events
            if size < self._offset:                      # truncated or replaced: start again
                self._offset, self._partial, self.events, self.all_events, self.epoch = 0, b"", [], [], None
            try:
                with open(self.path, "rb") as fh:
                    fh.seek(self._offset)
                    chunk = fh.read()
            except OSError:
                return self.events
            if not chunk:
                return self.events
            self._offset += len(chunk)
            lines = (self._partial + chunk).split(b"\n")
            self._partial = lines.pop()                  # bytes after the last newline: a torn line, completed on a later read
            for raw in lines:
                line = raw.decode("utf-8", "replace").strip()
                if not line:
                    continue
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                self.all_events.append(event)
                epoch = int(event.get("epoch", 1))
                if self.epoch is None or epoch > self.epoch:
                    self.epoch, self.events = epoch, []
                if epoch == self.epoch:
                    self.events.append(event)
            return self.events

    def since(self, seq: int) -> List[dict]:
        events = self.refresh()
        return [e for e in events if int(e.get("seq", -1)) >= seq]

    @property
    def finished(self) -> bool:
        return any(e.get("type") == TERMINAL for e in self.events)


class MemoryTail:
    """The same surface for a dry run that keeps its events in this process."""

    def __init__(self) -> None:
        self.events: List[dict] = []
        self.all_events = self.events
        self.epoch = 1
        self._lock = threading.Lock()

    def append(self, event: dict) -> None:
        with self._lock:
            self.events.append(event)
            self.epoch = int(event.get("epoch", 1))

    def refresh(self) -> List[dict]:
        with self._lock:
            return list(self.events)

    def since(self, seq: int) -> List[dict]:
        return [e for e in self.refresh() if int(e.get("seq", -1)) >= seq]

    @property
    def finished(self) -> bool:
        return any(e.get("type") == TERMINAL for e in self.refresh())


# ---- the InstallState of API_CONTRACT 4.10 from the events -----------------------------------------------------------------
def _step_entry(index: int, title: str) -> dict:
    return {"index": index, "title": title, "status": "waiting", "phase": None, "started_at": None, "finished_at": None, "duration_s": None,
            "progress": {"bytes_done": None, "bytes_total": None, "rate_bps": None, "eta_s": None, "indeterminate": False, "elapsed_s": 0.0,
                         "lines": 0, "last_line": None, "attempt": 1}}


def _component_entry(cid: str, title: str) -> dict:
    return {"id": cid, "title": title, "status": "waiting", "waiting_for": None, "step_index": None, "steps": [], "error": None,
            "smoke_test": None, "duration_s": None}


def state_from_events(events: List[dict], *, install_id: str, prefix: Prefix, alive: Optional[bool] = None,
                      controls: Optional[List[dict]] = None) -> Optional[dict]:
    """Fold a journal (one epoch) into the state document. `alive` says whether the job's process still runs."""
    if not events:
        return None
    comps: Dict[str, dict] = {}
    order: List[str] = []
    plan: Optional[dict] = None
    doc: Dict[str, Any] = {"id": install_id, "plan_hash": None, "status": "running", "result": None, "source": "browser", "pid": None,
                           "started_at": None, "finished_at": None, "prefix": prefix.display, "dry_run": False,
                           "progress": {"fraction": None, "indeterminate": True, "eta_s": None, "label": "Starting", "weighted_by": "bytes_and_duration"},
                           "needs_input": None, "stall": None, "can_run_example": False, "last_event_seq": -1, "epoch": 1,
                           "log_path": display_path(prefix.log_file(install_id))}
    paused = False
    needs_input_component: Optional[str] = None
    verify_index: Dict[str, int] = {}

    def comp(cid: str, title: Optional[str] = None) -> dict:
        if cid not in comps:
            comps[cid] = _component_entry(cid, title or cid)
            order.append(cid)
        elif title:
            comps[cid]["title"] = title
        return comps[cid]

    def step(cid: str, index: int, title: Optional[str] = None) -> dict:
        c = comp(cid)
        for s in c["steps"]:
            if s["index"] == index:
                if title:
                    s["title"] = title
                return s
        entry = _step_entry(index, title or f"step {index + 1}")
        c["steps"].append(entry)
        c["steps"].sort(key=lambda s: s["index"])
        return entry

    for ev in events:
        t = ev.get("type")
        doc["last_event_seq"] = int(ev.get("seq", doc["last_event_seq"]))
        doc["epoch"] = int(ev.get("epoch", doc["epoch"]))
        cid = ev.get("component")
        if t == "install.plan":
            plan = ev.get("plan") or {}
            for pc in plan.get("components", []):
                if pc.get("status") in ("planned", "installed"):
                    c = comp(pc["id"], pc.get("title"))
                    for ps in pc.get("steps", []):
                        if ps.get("applies") and ps.get("manifest_step") is not None:
                            step(pc["id"], int(ps["manifest_step"]), ps.get("title"))
                    if pc.get("status") == "installed":
                        c["status"] = "installed"
                elif pc.get("status") == "deferred":
                    comp(pc["id"], pc.get("title"))["status"] = "deferred"
        elif t == "install.started":
            doc.update(plan_hash=ev.get("plan_hash") or doc["plan_hash"], source=ev.get("source") or ev.get("face") or "browser", pid=ev.get("pid"),
                       started_at=ev.get("ts"), dry_run=bool(ev.get("dry_run")), status="running", result=None, finished_at=None)
            if ev.get("prefix"):
                doc["prefix"] = ev["prefix"]
            for c_id in ev.get("components") or []:
                comp(c_id)
            paused = False
        elif t == "component.started":
            c = comp(cid, ev.get("title"))
            c.update(status="running", waiting_for=None, error=None)
        elif t == "step.started":
            s = step(cid, int(ev["step"]), ev.get("title"))
            s.update(status="running", phase=(ev.get("phases") or [None])[0], started_at=ev.get("ts"), finished_at=None)
            s["progress"].update(indeterminate=bool(ev.get("indeterminate")), attempt=1, elapsed_s=0.0)
            comp(cid)["step_index"] = int(ev["step"])
            doc["stall"] = None
        elif t == "step.skipped":
            if str(ev.get("reason", "")).startswith("not for this computer"):
                c = comp(cid)
                c["steps"] = [s for s in c["steps"] if s["index"] != int(ev["step"])]      # a branch for another host is not a row
            else:
                s = step(cid, int(ev["step"]), ev.get("title"))
                s.update(status="skipped", finished_at=ev.get("ts"))
        elif t == "step.progress":
            s = step(cid, int(ev["step"]))
            s["phase"] = ev.get("phase") or s["phase"]
            # a phase that has no byte count (unpacking, linking) does not erase what the download reported
            s["progress"].update({k: ev[k] for k in ("indeterminate", "elapsed_s") if ev.get(k) is not None})
            s["progress"].update({k: ev[k] for k in ("bytes_done", "bytes_total", "rate_bps", "eta_s", "lines", "last_line") if ev.get(k) is not None})
            doc["stall"] = None
        elif t == "step.log":
            s = step(cid, int(ev["step"]))
            s["progress"]["lines"] = max(s["progress"].get("lines") or 0, int(ev.get("offset", 0)) + len(ev.get("lines") or []))
            if ev.get("lines"):
                s["progress"]["last_line"] = ev["lines"][-1]
            doc["stall"] = None
        elif t == "step.retrying":
            s = step(cid, int(ev["step"]))
            s["status"] = "retrying"
            s["progress"]["attempt"] = int(ev.get("attempt") or s["progress"]["attempt"])
            doc["stall"] = None
        elif t == "step.stalled":
            doc["stall"] = {"since_s": ev.get("since_s", 0), "attempt": ev.get("attempt", 1), "max_attempts": ev.get("max_attempts", 5),
                            "next_retry_s": ev.get("next_retry_s", 0)}
        elif t == "step.finished":
            s = step(cid, int(ev["step"]))
            s.update(status=ev.get("status", "ok"), finished_at=ev.get("ts"), duration_s=ev.get("duration_s"))
            doc["stall"] = None
        elif t == "component.verifying":
            c = comp(cid)
            index = max([s["index"] for s in c["steps"]] + [-1]) + 1
            verify_index[cid] = index
            s = step(cid, index, ev.get("title") or "Check that it really works")
            s.update(status="running", phase="testing", started_at=ev.get("ts"))
            s["progress"]["indeterminate"] = True
        elif t == "component.finished":
            c = comp(cid)
            status = ev.get("status", "failed")
            c.update(status=status, waiting_for=ev.get("waiting_for"), smoke_test=ev.get("smoke_test"), error=ev.get("error") or c["error"],
                     duration_s=ev.get("duration_s"), step_index=None)
            if cid in verify_index:
                s = step(cid, verify_index[cid])
                s.update(status="ok" if status == "installed" else "failed" if status == "installed_not_working" else s["status"],
                         finished_at=ev.get("ts"))
            if needs_input_component == cid:
                needs_input_component, doc["needs_input"] = None, None
        elif t == "rollback.finished":
            if comp(cid)["status"] not in ("installed",):
                comp(cid)["status"] = "rolled_back" if ev.get("removed") else comp(cid)["status"]
        elif t == "needs_input":
            doc["needs_input"] = ev.get("system_step")
            needs_input_component = cid
            if cid:
                comp(cid)["status"] = "paused"
        elif t == "install.paused":
            paused = True
            at = ev.get("at") or {}
            if at.get("component"):
                comp(at["component"])["status"] = "paused"
        elif t == "install.resumed":
            paused = False
            if cid and comp(cid)["status"] == "paused":
                comp(cid)["status"] = "running"
        elif t == "install.progress":
            doc["progress"] = {"fraction": ev.get("fraction"), "indeterminate": bool(ev.get("indeterminate")), "eta_s": ev.get("eta_s"),
                               "label": ev.get("label") or "", "weighted_by": "bytes_and_duration"}
            doc["can_run_example"] = bool(ev.get("can_run_example"))
        elif t == "error" and cid:
            comp(cid)["error"] = ev.get("error") or comp(cid)["error"]
        elif t == TERMINAL:
            doc.update(status="finished", result=ev.get("status"), finished_at=ev.get("ts"))
            if ev.get("log_path"):
                doc["log_path"] = ev["log_path"]
            for c in comps.values():
                if c["status"] in ("waiting", "running", "paused"):
                    c["status"] = "not_attempted" if ev.get("status") != "cancelled" else "cancelled"
    if doc["status"] != "finished":
        if alive is False:
            doc["status"] = "interrupted"
            for c in comps.values():
                if c["status"] == "running":
                    for s in c["steps"]:
                        if s["status"] == "running":
                            s["status"] = "cancelled"
        else:
            stop_requested = any(c.get("cmd") in ("stop",) for c in (controls or []))
            if stop_requested:
                doc["status"] = "cancelling"
            elif paused:
                doc["status"] = "paused"                       # a pause is answered by Resume, whatever else the install waits for (`needs_input` still says what)
            elif needs_input_component is not None and doc["needs_input"]:
                doc["status"] = "needs_input"
    doc["components"] = [comps[c] for c in order]
    return doc


# ---- the manager ------------------------------------------------------------------------------------------------------------
class InstallJobs:
    """What the API keeps per prefix: the tails of the journals it follows, the dry runs in memory, the spawn lock."""

    def __init__(self, prefix: Prefix):
        self.prefix = prefix
        self._tails: Dict[str, JournalTail] = {}
        self._memory: Dict[str, MemoryTail] = {}
        self._procs: Dict[str, subprocess.Popen] = {}
        self._lock = threading.Lock()
        self._spawning = False

    # ---- lookup ----------------------------------------------------------------------------------------------------------
    def tail(self, install_id: str) -> Optional[Any]:
        if install_id in self._memory:
            return self._memory[install_id]
        path = self.prefix.journal_file(install_id)
        if not path.is_file():
            return None
        with self._lock:
            if install_id not in self._tails:
                self._tails[install_id] = JournalTail(path)
            return self._tails[install_id]

    def known_ids(self) -> List[str]:
        ids = [p.name[:-len(".jsonl")] for p in self.prefix.journals()]
        return list(dict.fromkeys(ids + list(self._memory)))

    def alive(self, install_id: str, events: List[dict]) -> bool:
        if install_id in self._memory:
            thread = getattr(self._memory[install_id], "thread", None)
            return bool(thread and thread.is_alive())
        proc = self._procs.get(install_id)
        if proc is not None and proc.poll() is None:
            return True
        pid = next((e.get("pid") for e in reversed(events) if e.get("type") == "install.started" and e.get("pid")), None)
        if pid is None:
            return False
        lock = self.prefix.read_lock()
        if lock and lock.install_id == install_id:
            return not lock.stale
        return pid_alive(int(pid)) and pid != os.getpid()

    def state(self, install_id: str) -> Optional[dict]:
        tail = self.tail(install_id)
        if tail is None:
            return None
        events = tail.refresh()
        if not events:
            return None
        alive = self.alive(install_id, events)
        controls = read_controls(self.prefix.control_file(install_id)) if install_id not in self._memory else getattr(tail, "controls", [])
        return state_from_events(events, install_id=install_id, prefix=self.prefix, alive=alive, controls=controls)

    def current(self) -> Optional[dict]:
        """The running install, else the last one that was interrupted, else None (API_CONTRACT 4.10)."""
        interrupted: Optional[dict] = None
        for install_id in reversed(self.known_ids()):
            state = self.state(install_id)
            if state is None or state.get("dry_run"):
                continue
            if state["status"] in RUNNING_STATES:
                return state
            if state["status"] == "interrupted" and interrupted is None:
                interrupted = state
        return interrupted

    def running_id(self) -> Optional[str]:
        state = self.current()
        return state["id"] if state and state["status"] in RUNNING_STATES else None

    def is_running(self, install_id: str) -> bool:
        state = self.state(install_id)
        return bool(state and state["status"] in RUNNING_STATES)

    # ---- starting ---------------------------------------------------------------------------------------------------------
    def start(self, plan: dict, *, source: str = "browser", dry_run: bool = False, selected: Optional[List[str]] = None,
              skip: Optional[List[str]] = None, resume_id: Optional[str] = None, only: Optional[List[str]] = None,
              repair: Optional[dict] = None, epoch: Optional[int] = None) -> Tuple[str, List[dict]]:
        """Write the job file and start the detached job (a dry run runs in this process). Returns (id, notices)."""
        notices: List[dict] = []
        install_id = resume_id or unique_install_id()
        planned = selected if selected is not None else [c["id"] for c in plan.get("components", []) if c.get("status") == "planned"]
        deferred = [c["id"] for c in plan.get("components", []) if c.get("status") == "deferred"]
        job = {"install_id": install_id, "plan": plan, "selection": plan.get("selection") or {}, "prefix": str(self.prefix.root),
               "source": source, "dry_run": dry_run, "selected": planned, "skip": sorted(set(skip or []) | set(deferred)),
               "resume": bool(resume_id), "only": only, "repair": repair, "epoch": epoch or 1, "created_at": now_iso()}
        if dry_run:
            self._start_in_process(job)
            return install_id, notices
        with self._lock:
            if self._spawning:
                raise InstallError("Another installation is starting", "E_LOCKED", subject={"kind": "install", "id": ""})
            self._spawning = True
        try:
            lock = self.prefix.read_lock()
            if lock and not lock.stale:
                raise InstallError("Another installation is running", "E_LOCKED", subject={"kind": "install", "id": lock.install_id}, data=lock.to_dict())
            if lock and lock.stale:
                self.prefix.lock_file.unlink(missing_ok=True)
                notices.append({"id": f"S33_STALE:{lock.install_id}", "code": "S33_STALE", "severity": "heads_up",
                                "title": "A previous installation stopped without finishing", "cause": f"Its lock file was left over (process {lock.pid} no longer exists).",
                                "effect": "The lock was cleared.", "raw": None, "subject": {"kind": "install", "id": lock.install_id}, "fixes": [],
                                "evidence": None, "persistent": False, "group": None})
            self.prefix.install_dir.mkdir(parents=True, exist_ok=True)
            job_file = self.prefix.job_file(install_id)
            job_file.write_text(json.dumps(job, default=str))
            self._spawn(install_id, job_file)
        finally:
            with self._lock:
                self._spawning = False
        return install_id, notices

    def _spawn(self, install_id: str, job_file: Path) -> None:
        # The job reads Settings (proxy, certificate file, Work offline) from the data folder, and it finds that folder from its own environment: the
        # prefix it installs into can be one the person chose, which is not the prefix this server holds its data in, so it is told which folder.
        env = {**os.environ, "LIGANDRY_HOME": str(self.prefix.root), "LIGANDRY_DATA": str(get_data()), "PYTHONUNBUFFERED": "1"}
        out = open(self.prefix.output_file(install_id), "ab")
        try:
            proc = subprocess.Popen([sys.executable, "-m", "ligandry.installer", "--job", str(job_file), "--json"], stdin=subprocess.DEVNULL,
                                    stdout=out, stderr=subprocess.STDOUT, start_new_session=True, env=env, cwd=str(self.prefix.root))
        finally:
            out.close()
        self._procs[install_id] = proc
        journal = self.prefix.journal_file(install_id)
        deadline = time.monotonic() + START_TIMEOUT_S
        before = len(read_journal(journal)) if journal.exists() else 0
        while time.monotonic() < deadline:
            events = read_journal(journal) if journal.exists() else []
            if any(e.get("type") == "install.started" for e in events[before:]):
                return
            if proc.poll() is not None:
                break
            time.sleep(0.05)
        if proc.poll() is not None:
            tail = ""
            try:
                tail = self.prefix.output_file(install_id).read_text(errors="replace")[-2000:]
            except OSError:
                pass
            code = "E_LOCKED" if "E_LOCKED" in tail else "E_INTERNAL"
            raise InstallError(f"the install job stopped before it started (exit {proc.returncode})", code, raw_tail=tail,
                               subject={"kind": "install", "id": install_id})

    def _start_in_process(self, job: dict) -> None:
        from .cli import build_installer
        tail = MemoryTail()
        self._memory[job["install_id"]] = tail
        tail.controls = []                                                         # type: ignore[attr-defined]
        installer = build_installer(job, on_event=tail.append)
        tail.installer = installer                                                 # type: ignore[attr-defined]

        def run() -> None:
            try:
                installer.run(job["selected"])
            except InstallError as err:
                tail.append({"seq": installer.seq, "epoch": installer.epoch, "ts": now_iso(), "install_id": job["install_id"], "scope": "install", "v": 2,
                             "type": TERMINAL, "status": "failed", "installed": [], "failed": [], "skipped": [], "not_attempted": [], "next": [],
                             "duration_s": 0.0, "log_path": None, "lock_path": None, "errors": {"job": {"code": err.code, "message": str(err)}}})
        thread = threading.Thread(target=run, daemon=True, name=f"install-dry-{job['install_id']}")
        tail.thread = thread                                                       # type: ignore[attr-defined]
        thread.start()

    # ---- control ------------------------------------------------------------------------------------------------------------
    def control(self, install_id: str, command: str, **payload: Any) -> dict:
        if install_id in self._memory:
            tail = self._memory[install_id]
            record = {"cmd": command, "at": now_iso(), **payload}
            tail.controls.append(record)                                           # type: ignore[attr-defined]
            tail.installer.apply_control(record)                                   # type: ignore[attr-defined]
            return record
        return write_control(self.prefix.control_file(install_id), command, **payload)

    def wait_for(self, install_id: str, predicate, timeout: float = 5.0) -> Optional[dict]:
        """Poll the state until `predicate(state)` holds or the timeout passes; returns the last state seen."""
        deadline = time.monotonic() + timeout
        state = self.state(install_id)
        while time.monotonic() < deadline:
            state = self.state(install_id)
            if state is not None and predicate(state):
                return state
            time.sleep(0.05)
        return state

    def wait_finished(self, install_id: str, timeout: float = 60.0) -> Optional[dict]:
        return self.wait_for(install_id, lambda s: s["status"] in ("finished", "interrupted"), timeout)

    def resume(self, install_id: str, replan: Optional[Callable[[List[str]], dict]] = None) -> Tuple[str, List[dict]]:
        """Resume an interrupted install from its journal, skipping the finished steps (S32); a new epoch, same id.

        The job file the API wrote at the start carries the plan. When it is gone (deleted, or the install was made by
        another version) the selection is read from the journal's `install.started` event and `replan` plans it again
        for this computer; the finished steps are still skipped because the journal, not the plan, says what finished.
        """
        job_file = self.prefix.job_file(install_id)
        tail = self.tail(install_id)
        epoch = (tail.epoch or 1) + 1 if tail else 2
        if job_file.exists():
            job = json.loads(job_file.read_text())
            return self.start(job["plan"], source=job.get("source", "browser"), selected=job.get("selected"), skip=job.get("skip"),
                              resume_id=install_id, epoch=epoch, repair=job.get("repair"))     # a repair stays a repair: its record is still there (F124)
        started = next((e for e in (tail.all_events if tail else []) if e.get("type") == "install.started"), None)
        selected = [c for c in (started or {}).get("selected") or [] if c]
        if replan is None or not selected:
            raise InstallError("this installation cannot be resumed: its plan file is gone", "E_NOT_FOUND",
                               subject={"kind": "install", "id": install_id}, data={"what": "the install's plan"})
        return self.start(replan(selected), source=(started or {}).get("face", "browser"), resume_id=install_id, epoch=epoch)

    def cleanup(self, install_id: str) -> List[str]:
        """Remove the partial directories of an interrupted or cancelled install (never data, never finished parts; S28, S32)."""
        state = self.state(install_id)
        if state is None:
            return []
        installed = self.prefix.read_state()
        from ..components import Catalog as _Catalog
        catalog = _Catalog.load()
        removed: List[str] = []
        for comp in state["components"]:
            if comp["status"] in ("installed", "skipped") or comp["id"] in installed:
                continue
            spec = catalog.components.get(comp["id"])
            paths = [self.prefix.component_dir(comp["id"])] + ([self.prefix.env_dir(comp["id"])] if spec is None else [])
            if spec is not None:
                from .steps import component_paths
                paths = component_paths(self.prefix, spec)
            for path in paths:
                if path.exists():
                    shutil.rmtree(path, ignore_errors=True)
                    removed.append(display_path(path))
        if state["status"] == "interrupted":
            tail = self.tail(install_id)
            seq = (tail.events[-1].get("seq", -1) + 1) if tail and tail.events else 0
            event = {"seq": seq, "epoch": tail.epoch if tail else 1, "ts": now_iso(), "install_id": install_id, "scope": "install", "v": 2, "type": TERMINAL,
                     "status": "cancelled", "installed": [], "failed": [], "skipped": [], "not_attempted": [c["id"] for c in state["components"] if c["status"] not in ("installed",)],
                     "next": [], "duration_s": 0.0, "log_path": state.get("log_path"), "lock_path": display_path(self.prefix.lock_file), "cleaned_up": True}
            with open(self.prefix.journal_file(install_id), "a") as fh:
                fh.write(json.dumps(event) + "\n")
            lock = self.prefix.read_lock()
            if lock and lock.install_id == install_id and lock.stale:
                self.prefix.lock_file.unlink(missing_ok=True)
        return removed

    # ---- the log file -------------------------------------------------------------------------------------------------------
    def log_lines(self, install_id: str, offset: int = 0, limit: int = 1000, component: Optional[str] = None,
                  stream: Optional[str] = None) -> dict:
        """`{lines, offset, next_offset, total}` from `<prefix>/logs/install-<id>.log` (each line: ts component stream text)."""
        path = self.prefix.log_file(install_id)
        lines: List[str] = []
        total = 0
        nxt = offset
        if path.exists():
            with open(path, "r", errors="replace") as fh:
                for n, raw in enumerate(fh):
                    total += 1
                    if n < offset or len(lines) >= limit:
                        continue
                    parts = raw.rstrip("\n").split(" ", 3)
                    if len(parts) < 4:
                        continue
                    _ts, comp, strm, text = parts
                    nxt = n + 1
                    if component and comp != component:
                        continue
                    if stream and strm != stream:
                        continue
                    lines.append(text)
        return {"lines": lines, "offset": offset, "next_offset": nxt, "total": total}
