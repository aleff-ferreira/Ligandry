"""Where an installation lives: the prefix, its install record, lock, journal and remembered durations.

`state.json` is written atomically (temp file, fsync, rename) with a `.bak` of the previous version, because a kill
or a full disk during a plain write produced a half file that crashed every command (install-map 1.4). A damaged
record is restored from the backup, or rebuilt from what is on disk, and the recovery is reported (UX_SPEC S34).
User data (screens, molecule sets, maps) lives outside the software prefix; whatever legacy data still sits inside
it is never touched by repair or removal (UX_SPEC 3.14).
"""

from __future__ import annotations

import fcntl
import json
import os
import secrets
import shutil
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional

from ..system import SystemInfo, display_path
from .errors import InstallError

DEFAULT_PREFIX = Path(os.environ.get("LIGANDRY_HOME", Path.home() / ".ligandry"))
DATA_IN_PREFIX = ("libraries", "runs", "cache/grids", "ligandry.db")      # legacy user data that may sit in the prefix


def get_home() -> Path:
    """Prefix resolved at call time so tests and the API honour LIGANDRY_HOME changes."""
    return Path(os.environ.get("LIGANDRY_HOME", Path.home() / ".ligandry"))


def absolute_path(text: str) -> Path:
    """A folder the user typed (`--prefix`, LIGANDRY_HOME) as an absolute path: `~` expanded and a relative path taken from where the
    user is. The detached server starts in the data folder, so a relative prefix handed to it names another folder (F120)."""
    return Path(os.path.abspath(os.path.expanduser(str(text))))


def get_data_home() -> Path:
    """Where screens, molecule sets, targets and the map cache belong (LIGANDRY_DATA; UX_SPEC 3.14, OD6)."""
    return Path(os.environ.get("LIGANDRY_DATA", Path.home() / ".local" / "share" / "ligandry"))


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def boot_id() -> str:
    """Identifies this boot of the machine (empty where the kernel does not say): a lock written in another boot belongs to nobody."""
    try:
        return Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    except OSError:
        return ""


def process_start(pid: int) -> Optional[int]:
    """When a process started, in clock ticks since boot (field 22 of /proc/<pid>/stat); None where /proc cannot say. A pid is handed out again
    after a crash or a restart, its start time is not."""
    try:
        return int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[19])
    except (OSError, ValueError, IndexError):
        return None


@dataclass
class LockInfo:
    pid: int
    install_id: str
    started_at: str
    face: str = "browser"
    stale: bool = False
    start: Optional[int] = None          # the holder's start time (process_start); with `boot` it tells the holder from a later owner of its pid
    boot: str = ""

    def to_dict(self) -> dict:
        return {"pid": self.pid, "install_id": self.install_id, "started_at": self.started_at, "face": self.face, "stale": self.stale}


@dataclass
class Prefix:
    root: Path
    recovery: Optional[dict] = field(default=None, compare=False)   # set when read_state had to restore the record

    @property
    def state_file(self) -> Path:
        return self.root / "state.json"

    @property
    def backup_file(self) -> Path:
        return self.root / "state.json.bak"

    @property
    def lock_file(self) -> Path:
        return self.root / ".install.lock"

    @property
    def install_dir(self) -> Path:
        return self.root / ".install"

    @property
    def logs_dir(self) -> Path:
        return self.root / "logs"

    @property
    def cache_dir(self) -> Path:
        return self.root / "cache"

    @property
    def downloads_dir(self) -> Path:
        return self.cache_dir / "downloads"

    @property
    def tmp_dir(self) -> Path:
        return self.root / "tmp"

    @property
    def durations_file(self) -> Path:
        return self.install_dir / "durations.json"

    @property
    def recovery_file(self) -> Path:
        return self.install_dir / "recovered.json"

    @property
    def display(self) -> str:
        return display_path(self.root)

    def component_dir(self, cid: str) -> Path:
        return self.root / "components" / cid

    def env_dir(self, cid: str, name: str = "") -> Path:
        return self.root / "envs" / (f"{cid}-{name}" if name else cid)

    def journal_file(self, install_id: str) -> Path:
        return self.install_dir / f"{install_id}.jsonl"

    def control_file(self, install_id: str) -> Path:
        """Commands the API writes for a detached job (pause, resume, stop, skip, retry), one JSON line each."""
        return self.install_dir / f"{install_id}.control.jsonl"

    def job_file(self, install_id: str) -> Path:
        """What the detached job was started with: the plan, the selection, the source (read by `ligandry.installer.cli`)."""
        return self.install_dir / f"{install_id}.job.json"

    def output_file(self, install_id: str) -> Path:
        return self.install_dir / f"{install_id}.out"

    def log_file(self, install_id: str) -> Path:
        return self.logs_dir / f"install-{install_id}.log"

    # ---- the install record -----------------------------------------------------------------------------------
    def read_state(self) -> Dict[str, dict]:
        if not self.state_file.exists():
            return {}
        try:
            data = json.loads(self.state_file.read_text())
            if not isinstance(data, dict):
                raise ValueError("state.json is not an object")
            return data
        except (ValueError, OSError):
            return self._recover()

    def _recover(self) -> Dict[str, dict]:
        """Restore a damaged state.json from `.bak`, else rebuild it from the component directories on disk."""
        source = "backup"
        try:
            data = json.loads(self.backup_file.read_text())
            if not isinstance(data, dict):
                raise ValueError
        except (ValueError, OSError):
            source = "scan"
            comps = self.root / "components"
            data = {p.name: {"name": p.name, "group": "unknown", "rebuilt_from_disk": True}
                    for p in sorted(comps.iterdir())} if comps.is_dir() else {}
        self.recovery = {"code": "E_STATE_CORRUPT", "from": source, "at": now_iso()}
        try:
            damaged = self.state_file.read_bytes()[:400].decode("utf-8", "replace")
        except OSError:
            damaged = ""
        self.recovery["raw"] = damaged
        self.write_state(data)
        try:
            self.install_dir.mkdir(parents=True, exist_ok=True)
            self.recovery_file.write_text(json.dumps(self.recovery))
        except OSError:
            pass
        return data

    def write_state(self, state: Dict[str, dict]) -> None:
        """Atomic: temp file, fsync, backup of the previous record, rename."""
        self.root.mkdir(parents=True, exist_ok=True)
        tmp = self.root / "state.json.tmp"
        with open(tmp, "w") as fh:
            fh.write(json.dumps(state, indent=2, sort_keys=True))
            fh.flush()
            os.fsync(fh.fileno())
        if self.state_file.exists():
            try:
                json.loads(self.state_file.read_text())
                shutil.copy2(self.state_file, self.backup_file)   # only a readable record is worth keeping
            except (ValueError, OSError):
                pass
        os.replace(tmp, self.state_file)
        try:
            fd = os.open(self.root, os.O_RDONLY)
            os.fsync(fd)
            os.close(fd)
        except OSError:
            pass

    @contextmanager
    def _flock(self, name: str) -> Iterator[None]:
        self.root.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.root / name, os.O_CREAT | os.O_RDWR, 0o644)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
            except OSError:
                pass                       # a folder that cannot lock (some network mounts): the change is as unprotected as it was before, but it happens
            yield
        finally:
            os.close(fd)

    def state_lock(self):
        """Serialises changes to the record across processes (the install job, the API's remove job, the CLI): an flock on a sidecar file,
        released by the kernel if its holder dies. Readers never take it: `write_state` replaces the file whole."""
        return self._flock("state.json.lock")

    def update_state(self, change: Callable[[Dict[str, dict]], None]) -> Dict[str, dict]:
        """Read the record as it is now, apply `change` to it and write it back, all under `state_lock`: a change made by someone else in
        between is kept, never overwritten by a copy read earlier (F127). Returns the record as written."""
        with self.state_lock():
            state = self.read_state()
            change(state)
            self.write_state(state)
            return state

    def installed(self) -> List[str]:
        return sorted(self.read_state())

    def exists(self) -> bool:
        return self.state_file.exists()

    def pending_recovery(self) -> Optional[dict]:
        try:
            return json.loads(self.recovery_file.read_text())
        except (OSError, ValueError):
            return None

    def clear_recovery(self) -> None:
        try:
            self.recovery_file.unlink()
        except OSError:
            pass

    # ---- user data that must never be touched ------------------------------------------------------------------
    def data_paths_present(self) -> List[str]:
        return [rel for rel in DATA_IN_PREFIX if (self.root / rel).exists()]

    def has_user_data(self) -> bool:
        return bool(self.data_paths_present())

    def size_bytes(self) -> int:
        total = 0
        for root, _dirs, files in os.walk(self.root):
            for name in files:
                try:
                    total += os.lstat(os.path.join(root, name)).st_size
                except OSError:
                    continue
        return total

    # ---- lock ------------------------------------------------------------------------------------------------------
    def read_lock(self) -> Optional[LockInfo]:
        try:
            data = json.loads(self.lock_file.read_text())
            start = data.get("start")
            info = LockInfo(int(data["pid"]), str(data.get("install_id", "")), str(data.get("started_at", "")), str(data.get("face", "browser")),
                            start=int(start) if start is not None else None, boot=str(data.get("boot") or ""))
        except (OSError, ValueError, KeyError, TypeError):
            return None
        info.stale = not pid_alive(info.pid) or self._pid_was_reused(info)
        return info

    @staticmethod
    def _pid_was_reused(info: LockInfo) -> bool:
        """The lock's pid lives, but is it the process that took the lock? A lock left by a crash or a WSL restart names a pid that something else
        may hold now, and trusting the bare pid made it live for ever (F135). A lock an older version wrote has no start time: its pid is all there is."""
        here = boot_id()
        if info.boot and here and info.boot != here:
            return True
        if info.start is not None:
            now = process_start(info.pid)
            return now is not None and now != info.start
        return False

    def acquire_lock(self, install_id: str, face: str) -> Optional[LockInfo]:
        """Take the lock; returns the stale lock it replaced (if any); raises E_LOCKED when another install is alive. Checking and taking over
        happen under a guard, so two starters that both found the same stale lock cannot both take it (F135)."""
        with self._flock(".install.lock.guard"):
            existing = self.read_lock()
            if existing and not existing.stale:
                raise InstallError("Another installation is running", "E_LOCKED",
                                   subject={"kind": "install", "id": existing.install_id}, data=existing.to_dict())
            payload = json.dumps({"pid": os.getpid(), "install_id": install_id, "started_at": now_iso(), "face": face,
                                  "start": process_start(os.getpid()), "boot": boot_id()})
            pending = self.lock_file.with_name(".install.lock.new")
            pending.write_text(payload)
            os.replace(pending, self.lock_file)
        return existing

    def release_lock(self, install_id: str) -> None:
        held = self.read_lock()
        if held and held.install_id == install_id:
            self.lock_file.unlink(missing_ok=True)

    # ---- remembered durations (build times measured on this machine) -----------------------------------------------
    def remembered_durations(self) -> Dict[str, dict]:
        try:
            return json.loads(self.durations_file.read_text())
        except (OSError, ValueError):
            return {}

    def remember_duration(self, key: str, seconds: float, extra: Optional[dict] = None) -> None:
        data = self.remembered_durations()
        data[key] = {"seconds": round(seconds, 1), "at": now_iso(), **(extra or {})}
        self.install_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.durations_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, sort_keys=True))
        os.replace(tmp, self.durations_file)

    def forget_durations(self, cid: str) -> None:
        """Drop what was measured for a part's steps (a rebuild measures them again); the other parts' times stay."""
        data = self.remembered_durations()
        keep = {key: value for key, value in data.items() if not key.startswith(cid + ":")}
        if len(keep) == len(data):
            return
        self.install_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.durations_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(keep, indent=2, sort_keys=True))
        os.replace(tmp, self.durations_file)

    # ---- journals ----------------------------------------------------------------------------------------------------
    def journals(self) -> List[Path]:
        if not self.install_dir.is_dir():
            return []
        return sorted(self.install_dir.glob("*.jsonl"), key=lambda p: p.stat().st_mtime)


def read_journal(path: Path) -> List[dict]:
    events: List[dict] = []
    try:
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    events.append(json.loads(line))
                except ValueError:
                    continue                      # a torn last line after a crash
    except OSError:
        pass
    return events


def follow_journal(path: Path, start_seq: int = 0) -> Iterator[dict]:
    """Yield events with seq >= start_seq, then keep reading as the file grows (the caller decides when to stop)."""
    position = 0
    while True:
        try:
            with open(path) as fh:
                fh.seek(position)
                for line in fh:
                    if not line.endswith("\n"):
                        break                       # torn line: read it again when complete
                    position += len(line.encode("utf-8"))
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if event.get("seq", 0) >= start_seq:
                        yield event
        except OSError:
            pass
        yield {}                                    # a tick so the caller can check for the end or sleep


def summarize_journal(events: List[dict]) -> dict:
    """What a journal says happened: per component and step, so a resume can skip what finished."""
    summary: Dict[str, Any] = {"install_id": None, "started_at": None, "finished": None, "selected": [], "components": {},
                               "last_component": None, "last_step": None, "status": "unknown", "face": "browser", "pid": None,
                               "plan_hash": None}
    for ev in events:
        t = ev.get("type")
        summary["install_id"] = summary["install_id"] or ev.get("install_id")
        if t == "install.started":
            summary.update(started_at=ev.get("ts"), selected=ev.get("selected", []), face=ev.get("face", "browser"),
                           pid=ev.get("pid"), plan_hash=ev.get("plan_hash"), status="running")
        elif t == "component.started":
            summary["components"].setdefault(ev["component"], {"status": "running", "steps_done": [], "steps": {}})
            summary["last_component"] = ev["component"]
        elif t == "step.started":
            comp = summary["components"].setdefault(ev["component"], {"status": "running", "steps_done": [], "steps": {}})
            comp["steps"][str(ev["step"])] = {"status": "running", "title": ev.get("title"), "signature": ev.get("signature")}
            summary["last_step"] = {"component": ev["component"], "step": ev["step"], "title": ev.get("title")}
        elif t == "step.finished":
            comp = summary["components"].setdefault(ev["component"], {"status": "running", "steps_done": [], "steps": {}})
            entry = comp["steps"].setdefault(str(ev["step"]), {})
            entry.update(status=ev.get("status"), duration_s=ev.get("duration_s"), signature=ev.get("signature", entry.get("signature")))
            if ev.get("status") == "ok":
                comp["steps_done"].append(ev["step"])
        elif t == "component.finished":
            comp = summary["components"].setdefault(ev["component"], {"status": "running", "steps_done": [], "steps": {}})
            comp["status"] = ev.get("status")
            comp["code"] = ev.get("code")
        elif t == "install.finished":
            summary["finished"] = ev.get("ts")
            summary["status"] = ev.get("status")
            summary["result"] = {k: ev.get(k, []) for k in ("installed", "failed", "skipped", "not_attempted")}
    return summary


# ---- host fingerprint: hardware-bound builds must notice when the machine changed (UX_SPEC S42) ----------------------
def host_fingerprint(system: SystemInfo, prefix: Prefix) -> dict:
    """What a hardware-bound build depends on. `gpus` is the contract's list (API_CONTRACT 2.8); `gpu_ccs` and
    `gpu_names` stay for `fingerprint_changes` and for records written by earlier versions."""
    ccs = sorted({g.compute_cap for g in system.gpus if g.compute_cap})
    names = sorted({g.name for g in system.gpus})
    return {"glibc": system.glibc or None, "arch": system.arch, "gpu_ccs": ccs, "gpu_names": names,
            "gpus": [f"{g.name} (compute capability {g.compute_cap})" if g.compute_cap else g.name for g in system.gpus],
            "driver": system.nvidia_smi.get("driver") or (system.gpus[0].driver if system.gpus else "") or None,
            "prefix": str(prefix.root), "distro_version": system.distro_version or None}


def contract_fingerprint(fp: Optional[dict]) -> Optional[dict]:
    """The `HostFingerprint` of API_CONTRACT 2.8 from a stored or fresh fingerprint (older records lack `gpus`)."""
    if not fp:
        return None
    gpus = fp.get("gpus")
    if gpus is None:
        names, ccs = fp.get("gpu_names") or [], fp.get("gpu_ccs") or []
        gpus = [f"{n} (compute capability {c})" for n, c in zip(names, ccs)] if len(names) == len(ccs) else (names or ccs)
    return {"glibc": fp.get("glibc") or None, "arch": fp.get("arch") or "", "gpus": list(gpus), "driver": fp.get("driver") or None,
            "prefix": fp.get("prefix") or "", "distro_version": fp.get("distro_version") or None}


def fingerprint_changes(stored: dict, now: dict) -> List[str]:
    """Which rebuild triggers fired: gpu, prefix_moved, glibc, driver."""
    changes = []
    if stored.get("gpu_ccs") != now.get("gpu_ccs"):
        changes.append("gpu")
    if stored.get("prefix") and stored.get("prefix") != now.get("prefix"):
        changes.append("prefix_moved")
    if stored.get("glibc") and stored.get("glibc") != now.get("glibc"):
        changes.append("glibc")
    if stored.get("driver") and stored.get("driver") != now.get("driver"):
        changes.append("driver")
    return changes


def rebuild_reason(entry: dict, rebuild_on: List[str], relocatable: bool, now: dict) -> Optional[str]:
    """A sentence when a stored component was built for a different machine, else None."""
    stored = entry.get("host") or {}
    if not stored:
        return None
    triggers = set(rebuild_on) | ({"prefix_moved"} if not relocatable else set())
    fired = [c for c in fingerprint_changes(stored, now) if c in triggers]
    if not fired:
        return None
    if "gpu" in fired:
        old = ", ".join(stored.get("gpu_names") or stored.get("gpu_ccs") or ["another GPU"])
        new = ", ".join(now.get("gpu_names") or now.get("gpu_ccs") or ["no GPU"])
        return f"was built for {old} but this computer now has {new}"
    if "prefix_moved" in fired:
        return "this install was made somewhere else. Parts may not work"
    return f"the system changed since it was built ({', '.join(fired)})"


def unique_install_id() -> str:
    """An `Id` of API_CONTRACT 0.3: 12 lowercase hex characters, like every other resource."""
    return secrets.token_hex(6)


# ---- the control file: how the API drives a detached job (UX_SPEC I-5) ----------------------------------------------
def write_control(path: Path, command: str, **payload: Any) -> dict:
    """Append one command for the job (`pause`, `resume`, `stop`, `cancel_after`, `skip`, `retry`); returns the record."""
    path.parent.mkdir(parents=True, exist_ok=True)
    record = {"cmd": command, "at": now_iso(), **payload}
    with open(path, "a") as fh:
        fh.write(json.dumps(record) + "\n")
        fh.flush()
        os.fsync(fh.fileno())
    return record


def read_controls(path: Path) -> List[dict]:
    out: List[dict] = []
    try:
        with open(path) as fh:
            for line in fh:
                if not line.endswith("\n"):
                    break
                try:
                    out.append(json.loads(line))
                except ValueError:
                    continue
    except OSError:
        pass
    return out
