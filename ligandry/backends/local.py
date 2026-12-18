"""Run engine commands on this machine, and keep account of the process groups they start.

Every engine command runs in a process group of its own (`start_new_session`), so a cancel ends the engine and whatever it
started. That is also what let engines outlive the server: SIGTERM (`ligandry stop`, Quit) ended the server and left the
groups running, with the screen's work folder still open and nothing recording that they existed, so Continue started a second
copy next to the first (F289, F138). `PROCESSES` is the account:

* every group is added when it starts and removed when it ends;
* `terminate_all()` ends them all, for the server's shutdown;
* once a folder is attached (`ligandry serve` does), each group also has a small file there, naming the process by its start
  time and the machine's boot id (a pid alone can be reused, this pair cannot) and the server that started it;
* `reconcile()` at the next start ends the groups whose server is no longer running, and only those.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from .base import Backend, BackendError, CancelledError, LogFn

TERM_GRACE_S = 5.0                 # SIGTERM first; what is still running after this long is killed
POLL_S = 0.05


# ---- who a process is ---------------------------------------------------------------------------------------------------
def _stat_fields(pid: int) -> Optional[List[str]]:
    """The fields of /proc/<pid>/stat after the command name (state first), or None when there is no such process."""
    try:
        text = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return None
    try:
        return text.rsplit(")", 1)[1].split()
    except IndexError:
        return None


def _start_time(pid: int) -> Optional[int]:
    """The process's start time in clock ticks since boot (field 22 of /proc/<pid>/stat). With the boot id it names one process for
    good: a pid number can be given to another process later, this pair cannot."""
    fields = _stat_fields(pid)
    try:
        return int(fields[19]) if fields else None
    except (IndexError, ValueError):
        return None


def _is_zombie(pid: int) -> bool:
    fields = _stat_fields(pid)
    return bool(fields) and fields[0] == "Z"


def _boot_id() -> Optional[str]:
    try:
        return Path("/proc/sys/kernel/random/boot_id").read_text().strip() or None
    except OSError:
        return None


# ---- ending a group -----------------------------------------------------------------------------------------------------
def _signal_group(pgid: int, sig: int) -> None:
    try:
        os.killpg(pgid, sig)
    except (ProcessLookupError, PermissionError):
        pass


def _group_alive(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _wait_group_gone(pgid: int, leader: Optional[subprocess.Popen], seconds: float) -> bool:
    """Wait until no process is left in the group. The leader is reaped here when it is our child (a group whose leader is a zombie
    is not gone); a group nobody can reap counts as gone when only zombies are left in it."""
    deadline = time.monotonic() + seconds
    while True:
        if leader is not None:
            leader.poll()
        if not _group_alive(pgid) or (leader is None and _only_zombies(pgid)):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.02)


def _end_group(pgid: int, leader: Optional[subprocess.Popen] = None, grace: float = TERM_GRACE_S) -> None:
    """SIGTERM to the whole group, SIGKILL to what is left after `grace` seconds, and wait until the group is gone."""
    _signal_group(pgid, signal.SIGTERM)
    if _wait_group_gone(pgid, leader, grace):
        return
    _signal_group(pgid, signal.SIGKILL)
    _wait_group_gone(pgid, leader, grace)                         # SIGKILL cannot be caught or ignored: this waits for the system to finish


def _only_zombies(pgid: int) -> bool:
    """A group nobody can reap (its leader's parent is gone and nothing adopted it) that has only zombies left is over."""
    try:
        for entry in Path("/proc").iterdir():
            if entry.name.isdigit():
                fields = _stat_fields(int(entry.name))
                if fields and int(fields[2]) == pgid and fields[0] != "Z":
                    return False
    except OSError:
        return False
    return True


# ---- the account --------------------------------------------------------------------------------------------------------
class EngineProcesses:
    """The process groups this process started for engines and has not seen end (see the module's docstring)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._live: Dict[int, Dict[str, Any]] = {}              # pgid -> {"proc", "entry"}
        self._folder: Optional[Path] = None
        self.closed = False                                      # shutting down: no new group may start

    def attach(self, folder: Optional[Path]) -> None:
        """Keep a file per live group in `folder` (created), so a later server can find what this one left behind. A folder that
        cannot be made leaves the account in memory only: the server must start on a data folder it cannot write to as well."""
        with self._lock:
            self._folder = Path(folder) if folder is not None else None
            if self._folder is not None:
                try:
                    self._folder.mkdir(parents=True, exist_ok=True)
                except OSError:
                    self._folder = None

    def close(self) -> None:
        with self._lock:
            self.closed = True

    def reopen(self) -> None:
        """For tests: a process that shut down does not run engines again."""
        with self._lock:
            self.closed = False

    # -- groups we started
    def add(self, proc: subprocess.Popen, cmd: List[str], owner: Optional[str]) -> None:
        """Account for a group that has just started. Raises BackendError when the server began to shut down meanwhile: the shutdown
        has already taken its list of groups, so this one must be ended by its starter, never left running."""
        entry = {"pid": proc.pid, "pgid": proc.pid, "start": _start_time(proc.pid), "boot": _boot_id(),
                 "cmd": str(cmd[0]) if cmd else "", "owner": owner, "at": time.time(),
                 "server": {"pid": os.getpid(), "start": _start_time(os.getpid())}}
        with self._lock:
            if self.closed:
                raise BackendError("Ligandry is shutting down: nothing new is started.")
            self._live[proc.pid] = {"proc": proc, "entry": entry}
            folder = self._folder
        if folder is not None:
            self._write(folder / f"{proc.pid}.json", entry)

    def remove(self, pid: int) -> None:
        with self._lock:
            self._live.pop(pid, None)
            folder = self._folder
        if folder is not None:
            try:
                (folder / f"{pid}.json").unlink()
            except OSError:
                pass

    def live(self) -> List[Dict[str, Any]]:
        with self._lock:
            return [dict(item["entry"]) for item in self._live.values()]

    def terminate_all(self, grace: float = TERM_GRACE_S) -> int:
        """End every group at once (they are signalled together, so the time is one grace period, not one each). Returns how many."""
        with self._lock:
            items = list(self._live.values())
        workers = [threading.Thread(target=_end_group, args=(item["entry"]["pgid"], item["proc"], grace), daemon=True) for item in items]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join(grace + 5.0)
        return len(items)

    @staticmethod
    def _write(path: Path, entry: Dict[str, Any]) -> None:
        tmp = path.with_name(f".{path.name}.tmp")
        try:
            tmp.write_text(json.dumps(entry))
            os.replace(tmp, path)
        except OSError:
            pass                                                  # the account on disk is a safety net; the run must not fail for it

    # -- groups an earlier server left
    def reconcile(self, grace: float = TERM_GRACE_S) -> List[Dict[str, Any]]:
        """End the groups recorded in the attached folder whose server is no longer running, and forget their files. A group is ended
        only when the process at its pid is the one that was recorded (same start time, same boot) and still leads that group, so
        a pid the system gave to something else is never touched. Returns what was ended (the recorded entries)."""
        with self._lock:
            folder = self._folder
        if folder is None or not folder.is_dir():
            return []
        ended: List[Dict[str, Any]] = []
        boot = _boot_id()
        for path in sorted(folder.glob("*.json")):
            try:
                entry = json.loads(path.read_text())
                pid, pgid, server = int(entry["pid"]), int(entry["pgid"]), entry.get("server") or {}
            except (OSError, ValueError, KeyError, TypeError):
                path.unlink(missing_ok=True)                      # damaged: nothing it says can be trusted
                continue
            if server.get("pid") and server.get("start") is not None and _start_time(int(server["pid"])) == server["start"]:
                continue                                          # its server is running (this one, or another on this folder): not an orphan
            same = entry.get("start") is not None and _start_time(pid) == entry["start"] and entry.get("boot") == boot
            if same and not _is_zombie(pid) and _safe_pgid(pid) == pgid:
                _end_group(pgid, None, grace)
                ended.append(entry)
            path.unlink(missing_ok=True)
        return ended


def _safe_pgid(pid: int) -> Optional[int]:
    try:
        return os.getpgid(pid)
    except OSError:
        return None


PROCESSES = EngineProcesses()


# ---- the backend --------------------------------------------------------------------------------------------------------
class LocalBackend(Backend):
    name = "local"
    local = True

    def __init__(self, owner: Optional[str] = None, term_grace: float = TERM_GRACE_S) -> None:
        self.owner = owner                  # the screen these commands belong to, written beside each group's record
        self.term_grace = term_grace
        self.placement = ""

    def run(self, cmd: List[str], cwd: Optional[Path], env: Optional[Dict[str, str]], log: LogFn,
            cancel: Optional[threading.Event] = None, timeout: Optional[float] = None) -> int:
        if PROCESSES.closed:
            raise BackendError("Ligandry is shutting down: nothing new is started.")
        # `errors="replace"`: a byte that is not UTF-8 (a file name with an accent, a library's banner) must not end the reading
        launch = cmd
        inherited = ()
        if os.environ.get("LIGANDRY_HOSTED") == "1":
            # Per-run environment only. Concurrent screens must never exchange
            # preferences through process-global environment variables.
            env = {**(env or {}), "LIGANDRY_JOB_PLACEMENT": self.placement}
            launch = [sys.executable, "-IB", os.environ["LIGANDRY_GPU_CLIENT"], *cmd]
            inherited = (int(os.environ["LIGANDRY_GPU_FD"]),)
        proc = subprocess.Popen(launch, cwd=cwd, env={**os.environ, **(env or {})}, text=True, encoding="utf-8", errors="replace", bufsize=1,
                                pass_fds=inherited,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                start_new_session=True)           # own process group => clean cancel
        try:
            PROCESSES.add(proc, cmd, self.owner)
        except BackendError:
            _end_group(proc.pid, proc, self.term_grace)
            if proc.stdout is not None:
                proc.stdout.close()
            raise
        failures: List[BaseException] = []
        seen = [0]

        def pump() -> None:
            assert proc.stdout is not None
            for line in proc.stdout:
                seen[0] += 1
                if failures:
                    continue                                      # keep draining: an engine whose pipe is full blocks for ever
                try:
                    log(line.rstrip("\n"))
                except Exception as exc:                          # noqa: BLE001  the first failure is remembered and ends the run below
                    failures.append(exc)

        reader = threading.Thread(target=pump, daemon=True)
        reader.start()
        deadline = time.monotonic() + timeout if timeout else None
        try:
            while True:
                rc = proc.poll()
                if cancel is not None and cancel.is_set() and (rc is None or rc < 0):
                    if rc is None:
                        self._kill(proc)
                    raise CancelledError("cancelled")             # also a process that a shutdown ended while the cancel was in flight
                if rc is not None:
                    break
                if failures:
                    self._kill(proc)
                    break
                if deadline and time.monotonic() > deadline:
                    self._kill(proc)
                    log(f"timed out after {timeout:.0f}s")
                    return 124
                time.sleep(POLL_S)
        finally:
            reader.join(timeout=2)
            PROCESSES.remove(proc.pid)
        if failures:
            exc = failures[0]
            raise BackendError(f"The output of {Path(str(cmd[0])).name} could not be handled ({type(exc).__name__}: {exc}); "
                               f"it was stopped after {seen[0]:,} lines.") from exc
        return proc.returncode

    def _kill(self, proc: subprocess.Popen) -> None:
        _end_group(proc.pid, proc, self.term_grace)
