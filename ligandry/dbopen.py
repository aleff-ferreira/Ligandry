"""What a SQLite store does the first time it opens a file, done so that two openers of one file cannot fail each other.

A store checks what the file lacks and then changes it: the journal mode, the tables, the columns an older file does not have yet.
SQLite has no `ADD COLUMN IF NOT EXISTS`, and two openers of one fresh or older file (a request thread and a job, each with its own
store object; a plan reading a set while an upload creates it) both see the work undone and both do it. The one that lost got
`database is locked` from the journal-mode pragma, or `duplicate column name` from the ALTER, although the file was exactly as wanted
by then. So the steps are idempotent (a column that is there is not an error; a busy journal mode is tried again), and the openers
of one file in this process take turns (`open_lock`). A second process (another server, a command-line tool) is not held by that
lock: the idempotent steps are what keep it safe. Used by `RunStore` and `LibStore`.
"""

from __future__ import annotations

import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Dict, Union

_GUARD = threading.Lock()
_LOCKS: Dict[str, "threading.RLock"] = {}


def open_lock(path: Union[str, Path]) -> "threading.RLock":
    """The lock of one database file, the same for every spelling of its path. A store holds it while its first-open steps run."""
    key = os.path.realpath(os.fspath(path))
    with _GUARD:
        lock = _LOCKS.get(key)
        if lock is None:
            lock = _LOCKS[key] = threading.RLock()
        return lock


def enable_wal(conn: sqlite3.Connection) -> None:
    """Switch the file to WAL, which stays in the file: the first opener does it, and several first openers racing to do so get
    'database is locked' from this pragma without the busy timeout waiting for them. Retry briefly; once WAL is on, the pragma only
    reads it. Any other failure is raised at once."""
    for attempt in range(40):
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            return
        except sqlite3.OperationalError as exc:
            if "locked" not in str(exc).lower() or attempt == 39:
                raise
            time.sleep(0.05)


def add_missing_columns(conn: sqlite3.Connection, table: str, columns: Dict[str, str]) -> None:
    """Add the columns an older database lacks (`{name: declaration}`). Two openers of the same older file both see a column missing:
    the one that loses the race gets 'duplicate column name', which only means the column is there now. Any other failure is still
    an error."""
    present = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
    for name, decl in columns.items():
        if name not in present:
            try:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
            except sqlite3.OperationalError as exc:
                if "duplicate column name" not in str(exc).lower():
                    raise
