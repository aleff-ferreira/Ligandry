"""Wave 3, robustness of the stores: two first opens of one database file must not race (N019, N110).

A run store and a molecule-set store each check what a file lacks and then change it: the journal mode, the tables, the columns an
older file does not have yet. Two openers of one fresh or older file (a request thread and a job, each with its own store object; a
plan reading a set while an upload creates it) both see the work undone and both do it. The loser used to fail with
`database is locked` (journal mode) or `duplicate column name` (ALTER) although the file was exactly as wanted by then.
"""

from __future__ import annotations

import sqlite3
import threading
import time

import pytest

from ligandry import libstore
from ligandry.libstore import LibStore
from ligandry.runstore import RunStore

ROUNDS, THREADS = 40, 8


def _open_together(opener, path, threads=THREADS):
    """Every thread opens (and closes) a store of `path` at the same moment; the errors they met."""
    gate, errors = threading.Barrier(threads), []

    def go():
        gate.wait()
        try:
            opener(path).close()
        except Exception as exc:                                          # noqa: BLE001  whatever it is, the open failed
            errors.append(repr(exc))

    pool = [threading.Thread(target=go) for _ in range(threads)]
    for t in pool:
        t.start()
    for t in pool:
        t.join(60)
    assert not any(t.is_alive() for t in pool), "an opener never came back"
    return errors


def _older_set_schema(path):
    """A set file as the first store wrote it: every table, but the `ligands` table lacks the columns added later."""
    old = (libstore.SCHEMA.replace(" record INTEGER,", "").replace(" atoms INTEGER,", "").replace(" longest_A REAL,", "")
           .replace("pdbqt_audit TEXT, salt_choice TEXT, elements TEXT)", "pdbqt_audit TEXT)"))
    for later in (" record INTEGER", " atoms INTEGER", " longest_A REAL", " salt_choice TEXT", " elements TEXT"):
        assert later not in old, later
    con = sqlite3.connect(path)
    con.executescript(old)
    con.commit()
    con.close()


def _columns(path, table):
    con = sqlite3.connect(path)
    try:
        return {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
    finally:
        con.close()


# ---- threads that open a file at the same moment ---------------------------------------------------------------------------------
def test_threads_opening_a_fresh_run_database_together_all_succeed(tmp_path):
    for n in range(ROUNDS):
        db = tmp_path / f"runs{n}.db"
        assert _open_together(RunStore, db) == [], f"round {n}"
        assert {"plan_id", "meta", "interrupted", "started"} <= _columns(db, "runs")


def test_threads_opening_a_fresh_molecule_set_together_all_succeed(tmp_path):
    for n in range(ROUNDS):
        db = tmp_path / f"set{n}.sqlite"
        assert _open_together(LibStore, db) == [], f"round {n}"
        assert {"record", "atoms", "longest_A", "salt_choice", "elements"} <= _columns(db, "ligands")


def test_threads_opening_an_older_molecule_set_together_all_succeed(tmp_path):
    for n in range(ROUNDS):
        db = tmp_path / f"old{n}.sqlite"
        _older_set_schema(db)
        assert _open_together(LibStore, db) == [], f"round {n}"
        assert {"record", "atoms", "longest_A", "salt_choice", "elements"} <= _columns(db, "ligands")


# ---- the lost race, replayed (deterministic) ------------------------------------------------------------------------------------
class _Stale:
    """A connection that answers as it did before another opener got there: no column is there yet and the journal mode is
    busy for the first `busy` attempts to change it."""

    def __init__(self, con, busy=0):
        object.__setattr__(self, "_con", con)
        object.__setattr__(self, "busy", busy)
        object.__setattr__(self, "attempts", 0)

    def __getattr__(self, name):
        return getattr(self._con, name)

    def __setattr__(self, name, value):
        setattr(self._con, name, value)

    def execute(self, sql, *args):
        head = sql.lstrip().upper()
        if head.startswith("PRAGMA TABLE_INFO"):
            return self._con.execute("SELECT 0, '' WHERE 0")              # an empty answer that is a real cursor
        if head.startswith("PRAGMA JOURNAL_MODE=WAL"):
            object.__setattr__(self, "attempts", self.attempts + 1)
            if self.attempts <= self.busy:
                raise sqlite3.OperationalError("database is locked")
        return self._con.execute(sql, *args)


def test_a_set_column_added_by_another_opener_between_the_check_and_the_alter_is_not_an_error(tmp_path, monkeypatch):
    db = tmp_path / "set.sqlite"
    LibStore(db).close()                                                   # every column is there now ...
    real_connect = sqlite3.connect
    monkeypatch.setattr("ligandry.libstore.sqlite3.connect", lambda *a, **k: _Stale(real_connect(*a, **k)))
    reopened = LibStore(db)                                                # ... but this opener's check says none is: each ALTER hits a duplicate
    assert reopened.count() == 0
    reopened.close()


def test_a_set_alter_that_fails_for_another_reason_is_still_an_error(tmp_path, monkeypatch):
    db = tmp_path / "set.sqlite"
    _older_set_schema(db)
    monkeypatch.setitem(libstore.LATER_COLUMNS, "1bad", "TEXT")           # a name SQLite refuses: not a duplicate
    with pytest.raises(sqlite3.OperationalError):
        LibStore(db)


def test_a_busy_journal_mode_is_retried_for_a_set_and_any_other_error_is_raised_at_once(tmp_path, monkeypatch):
    real_connect = sqlite3.connect
    seen = []

    def connect(*a, **k):
        stale = _Stale(real_connect(*a, **k), busy=3)
        seen.append(stale)
        return stale

    monkeypatch.setattr("ligandry.libstore.sqlite3.connect", connect)
    store = LibStore(tmp_path / "busy.sqlite")                             # the 4th attempt gets through
    store.close()
    assert seen[0].attempts == 4

    from ligandry import dbopen
    broken = sqlite3.connect(tmp_path / "broken.sqlite")
    broken.close()
    with pytest.raises(sqlite3.ProgrammingError):                          # a closed connection: not "locked", so no retry
        dbopen.enable_wal(broken)


# ---- one process lock per file ---------------------------------------------------------------------------------------------------
def test_one_lock_serves_every_spelling_of_a_file_and_another_file_has_its_own(tmp_path):
    from ligandry import dbopen
    (tmp_path / "sub").mkdir()
    one = dbopen.open_lock(tmp_path / "a.sqlite")
    assert dbopen.open_lock(tmp_path / "sub" / ".." / "a.sqlite") is one
    assert dbopen.open_lock(str(tmp_path / "a.sqlite")) is one
    assert dbopen.open_lock(tmp_path / "b.sqlite") is not one


def test_the_first_opens_of_one_file_never_overlap_inside_a_process(tmp_path, monkeypatch):
    inside, peak, guard = [0], [0], threading.Lock()
    real = LibStore._migrate

    def slow_migrate(self):
        with guard:
            inside[0] += 1
            peak[0] = max(peak[0], inside[0])
        time.sleep(0.02)                                                   # a wide window for a second opener to walk in
        try:
            return real(self)
        finally:
            with guard:
                inside[0] -= 1

    monkeypatch.setattr(LibStore, "_migrate", slow_migrate)
    assert _open_together(LibStore, tmp_path / "set.sqlite") == []
    assert peak[0] == 1, "two openers ran their first-open steps on one file at the same time"
