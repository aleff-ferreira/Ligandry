"""Process-wide run state shared by the run, results, pose and export routers.

One `RunStore` per database path, the campaigns this process is running, one event ring and one persisted log per
run, and the helpers every router needs: the run snapshot or a 404, where a run's files live, and the redaction of
server paths out of anything public (UX_SPEC 11.1 rule 3). Opening a store reconciles runs that a previous process
left `running` to `interrupted`, so a snapshot never claims work that no process is doing (11.6).
"""

from __future__ import annotations

import re
import sqlite3
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..backends.local import PROCESSES
from ..paths import get_data, get_home
from ..runner import Campaign
from ..runstore import RunStore
from .errors import Fix, LigandryError, Subject
from .events import EventBuffer, EventJournal, LogStore

_LOCK = threading.RLock()
_REGISTRY_LOCK = threading.Lock()            # registering and unregistering a campaign: a check and the change that follows are one step
_STORES: Dict[Path, RunStore] = {}
_ACTIVE: Dict[str, Campaign] = {}
_EVENTS: "OrderedDict[str, EventBuffer]" = OrderedDict()     # oldest ring first
_LOGS: Dict[str, LogStore] = {}
_JOURNALS: Dict[str, EventJournal] = {}
LAUNCH_LOCK = threading.RLock()              # check-then-launch is atomic under it (11.2 restart)
MAX_RETAINED_RINGS = 4                       # event rings kept in memory besides those of running screens: the journal has the rest
_SHUTDOWN_LOCK = threading.Lock()
SHUTDOWN_WAIT_S = 6.0                        # how long the screens get to stop and write what they kept; `ligandry stop` kills the server after 10 s
ENGINE_TERM_GRACE_S = 2.0                    # then each engine group that is left gets SIGTERM and, after this long, SIGKILL
_RUN_ID = re.compile(r"[0-9a-f]{12}")


def data_dir() -> Path:
    """The data folder (API_CONTRACT 1.9, UX_SPEC 3.14): screens and their database, molecule sets, drafts, plans, exports.

    It is `LIGANDRY_DATA`, else the prefix when an install from before the two were separated keeps its data there
    (S39), else `~/.local/share/ligandry`. It used to be the install prefix whatever the setting said, so a fresh
    install wrote its first screen into the prefix and `get_data()` then flipped to the prefix, orphaning targets and
    settings (found by the PROVE run); every store now asks `paths.get_data()` and only tools and engines ask the prefix."""
    return get_data()


def prefix_dir() -> Path:
    """The install prefix: engines, tool environments and the map cache. Never where user data goes."""
    return get_home()


def run_dir(run_id: str) -> Path:
    return data_dir() / "runs" / run_id


def _unreadable(db: Path, detail: str) -> LigandryError:
    return LigandryError(503, "E_DB_UNREADABLE", "Ligandry cannot read its database of screens.",
                         cause=f"{redact(str(db))} is not a usable database: {detail}.",
                         effect="No screen can be listed, opened or started until this is fixed. The folders of your screens "
                                "and your molecule sets are not touched.",
                         fixes=[Fix(id="retry", label="Restore ligandry.db from a backup, or move it away so Ligandry makes a "
                                                      "new one, then try again", kind="retry")])


def _open(db: Path) -> RunStore:
    """Open the database of screens, or say plainly that it cannot be read: a damaged file used to answer every request with
    a generic 500 that claimed nothing was wrong, and the file is never moved or repaired here (its owner decides)."""
    try:
        opened = RunStore(db)
    except sqlite3.DatabaseError as exc:
        raise _unreadable(db, str(exc)) from exc
    try:
        problems = opened.integrity_problems()
    except sqlite3.DatabaseError as exc:
        problems = [str(exc)]
    if problems:
        opened.close()
        raise _unreadable(db, f"its integrity check says {problems[0]}")
    return opened


def store() -> RunStore:
    db = data_dir() / "ligandry.db"
    with _LOCK:
        if db not in _STORES:
            opened = _open(db)                 # a store that failed to open is not kept: the next request tries again
            opened.reconcile_interrupted(active=list(_ACTIVE))
            _STORES[db] = opened
        return _STORES[db]


def not_found(run_id: str) -> LigandryError:
    return LigandryError(404, "E_NOT_FOUND", "That screen does not exist.",            # the catalogue's 404 code (errors.NOT_FOUND)
                         cause=f"No screen has the id '{run_id}'.", effect="Nothing was changed.",
                         subject=Subject(kind="run", id=run_id))


def reconcile_running() -> RunStore:
    """Check ownership after any launch in progress has registered its campaign."""
    with LAUNCH_LOCK:
        db = store()
        db.reconcile_interrupted(active=list(_ACTIVE), recover_exports=False)
        return db


def get_run(run_id: str) -> Dict[str, Any]:
    """The run row, or a 404 error object. A `running` row without a process in this one is reconciled first."""
    if not _RUN_ID.fullmatch(run_id):
        raise not_found(run_id)
    run = store().get_run(run_id)
    if run is None:
        raise not_found(run_id)
    if run["status"] in ("running", "queued") and run_id not in _ACTIVE:
        run = reconcile_running().get_run(run_id) or run
    return run


def active() -> Dict[str, Campaign]:
    return _ACTIVE


def closing() -> bool:
    """The server is shutting down (`shutdown()` was called): no screen may start."""
    return PROCESSES.closed


def shutdown(wait: float = SHUTDOWN_WAIT_S) -> Dict[str, Any]:
    """The server is going down (SIGTERM from `ligandry stop`, Quit, a service manager, Ctrl+C): stop every screen it runs and
    end every engine process group it started. A screen is stopped the way the Stop button stops it, so the molecules the engine
    finished are kept and the others are redone on Continue, and its status is written (`stopped`); only then are the groups that
    are still running ended. The engines used to outlive the server, still writing into the screen's folder, and Continue started
    a second one beside them (F289, F138). Safe to call again: a second call finds nothing left to do."""
    with _SHUTDOWN_LOCK:
        with LAUNCH_LOCK:                                   # a start that is registering its campaign finishes first (and is stopped below)
            PROCESSES.close()                               # nothing new starts from here on: a later start is refused (`E_SHUTTING_DOWN`)
            screens = list(_ACTIVE.items())
        for run_id, camp in screens:
            try:
                camp.stop(keep_partial=True)
            except Exception:                                # noqa: BLE001  one screen that cannot stop must not keep the others running
                pass
        deadline = time.monotonic() + wait
        while _ACTIVE and time.monotonic() < deadline:
            time.sleep(0.05)                                 # `work()` removes its screen once the status is written
        ended = PROCESSES.terminate_all(ENGINE_TERM_GRACE_S)
        return {"stopped": [run_id for run_id, _ in screens], "still_running": sorted(_ACTIVE), "processes_ended": ended}


def campaign(run_id: str) -> Optional[Campaign]:
    return _ACTIVE.get(run_id)


def register(run_id: str, camp: Campaign) -> None:
    with _REGISTRY_LOCK:
        _ACTIVE[run_id] = camp


def release(run_id: str, camp: Campaign) -> bool:
    """Unregister `camp`, but only while it is still the screen's registered campaign. The thread of a campaign that has
    finished unregisters itself last; a screen that was launched again in the meantime has a new campaign registered, and
    the old thread must not take it away (the new run would be unstoppable and reported as interrupted)."""
    with _REGISTRY_LOCK:
        if _ACTIVE.get(run_id) is camp:
            del _ACTIVE[run_id]
            return True
        return False


def events_for(run_id: str, create: bool = False, epoch: Optional[int] = None) -> Optional[EventBuffer]:
    with _LOCK:
        if run_id not in _EVENTS and create:
            _EVENTS[run_id] = EventBuffer(epoch=epoch)
            _trim_rings(keep=run_id)
        return _EVENTS.get(run_id)


def new_events(run_id: str, epoch: int) -> EventBuffer:
    """A fresh ring for a (re)started run: numbering restarts, so the epoch changes (10.6)."""
    with _LOCK:
        _EVENTS.pop(run_id, None)                       # the newest ring goes last
        _EVENTS[run_id] = EventBuffer(epoch=epoch)
        _trim_rings(keep=run_id)
        return _EVENTS[run_id]


def _trim_rings(keep: str) -> None:
    """A ring holds up to 20,000 events (about 22 MB), and every launch made one that lived until the screen was deleted.
    The journal on disk has every event and a v2 stream replays from it, so only the newest few rings of screens that are
    not running stay in memory; a running screen's ring is never dropped."""
    for old in list(_EVENTS):
        if len(_EVENTS) <= MAX_RETAINED_RINGS:
            return
        if old != keep and old not in _ACTIVE:
            del _EVENTS[old]


def log_for(run_id: str) -> LogStore:
    with _LOCK:
        if run_id not in _LOGS:
            _LOGS[run_id] = LogStore(run_dir(run_id) / "log.jsonl")
        return _LOGS[run_id]


def journal_for(run_id: str) -> EventJournal:
    """The persisted non-log events of a run (`<run dir>/events.jsonl`), replayed by a v2 stream after a restart."""
    with _LOCK:
        if run_id not in _JOURNALS:
            _JOURNALS[run_id] = EventJournal(run_dir(run_id) / "events.jsonl")
        return _JOURNALS[run_id]


def forget(run_id: str) -> None:
    with _LOCK:
        _EVENTS.pop(run_id, None)
        _LOGS.pop(run_id, None)
        _JOURNALS.pop(run_id, None)
        _ACTIVE.pop(run_id, None)


def redact(value: Any) -> Any:
    """Replace server paths with stable placeholders in strings, lists and dicts (nothing public names a folder)."""
    roots = sorted({(str(data_dir()), "<ligandry>"), (str(prefix_dir()), "<ligandry>"), (str(Path.home()), "<home>")},
                   key=lambda pair: -len(pair[0]))                      # the longest folder first: a data folder inside the prefix reads whole
    if isinstance(value, str):
        for root, placeholder in roots:
            if root and root in value:
                value = value.replace(root, placeholder)
        return value
    if isinstance(value, list):
        return [redact(v) for v in value]
    if isinstance(value, dict):
        return {k: redact(v) for k, v in value.items()}
    return value


def public_commands(commands: Dict[str, List[str]]) -> Dict[str, List[str]]:
    return {engine: [redact(part) for part in cmd] for engine, cmd in (commands or {}).items()}
