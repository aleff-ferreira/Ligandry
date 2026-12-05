"""Cluster B1 regression tests for the run store and its lifecycle bookkeeping (F005, F209, F305, F298, F015)."""

from __future__ import annotations

import json
import sqlite3
import threading
import time

import pytest

from ligandry import runstore as runstore_module
from ligandry.api import runs as R
from ligandry.api import runstate
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.runstore import RunStore


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    return tmp_path


# ---- F305: two first opens of an older database must not race to add the same column ------------------------------------------
def _old_schema(path):
    con = sqlite3.connect(path)
    con.executescript("CREATE TABLE runs (id TEXT PRIMARY KEY, name TEXT, status TEXT, config TEXT, created REAL, finished REAL);"
                      "CREATE TABLE results (run_id TEXT, ligand TEXT, engine TEXT, status TEXT, score REAL, direction TEXT,"
                      " extras TEXT, pose_path TEXT, error TEXT, updated REAL, PRIMARY KEY (run_id, ligand, engine));")
    con.commit()
    con.close()


def test_concurrent_first_opens_of_an_older_database_all_succeed(tmp_path):
    for round_no in range(6):
        db = tmp_path / f"old{round_no}.sqlite"
        _old_schema(db)
        gate, errors = threading.Barrier(6), []

        def open_store():
            gate.wait()
            try:
                RunStore(db).close()
            except Exception as exc:                                              # noqa: BLE001
                errors.append(repr(exc))

        threads = [threading.Thread(target=open_store) for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        assert errors == [], errors
        columns = {r[1] for r in sqlite3.connect(db).execute("PRAGMA table_info(runs)")}
        assert {"plan_id", "meta", "started", "replicate_group"} <= columns


class _StaleSchema:
    """A connection whose `PRAGMA table_info` answers as it did before another opener added the columns (a lost race, replayed)."""

    def __init__(self, con):
        object.__setattr__(self, "_con", con)

    def __getattr__(self, name):
        return getattr(self._con, name)

    def __setattr__(self, name, value):
        setattr(self._con, name, value)

    def execute(self, sql, *args):
        if sql.lstrip().upper().startswith("PRAGMA TABLE_INFO"):
            return []
        return self._con.execute(sql, *args)


def test_a_column_added_by_another_opener_between_the_check_and_the_alter_is_not_an_error(tmp_path, monkeypatch):
    db = tmp_path / "db.sqlite"
    RunStore(db).close()                                          # every column is there now ...
    real_connect = sqlite3.connect
    monkeypatch.setattr("ligandry.runstore.sqlite3.connect", lambda *a, **k: _StaleSchema(real_connect(*a, **k)))
    reopened = RunStore(db)                                       # ... but this opener's check says none is: each ALTER hits a duplicate
    assert reopened.create_run("still works", {})
    reopened.close()


def test_an_alter_that_fails_for_another_reason_is_still_an_error(tmp_path, monkeypatch):
    db = tmp_path / "db.sqlite"
    _old_schema(db)
    monkeypatch.setitem(runstore_module._RUN_COLUMNS, "1bad", "TEXT")               # a name SQLite refuses: not a duplicate
    with pytest.raises(sqlite3.OperationalError):
        RunStore(db)


# ---- F005: a continued screen is not "finished" until it ends again --------------------------------------------------------------
def test_a_continued_screen_has_no_finished_time_until_it_ends_again(data):
    st = runstate.store()
    rid = st.create_run("continued", {"engines": [{"engine_id": "vina"}]})
    st.set_status(rid, "running", when=1000.0)
    st.set_status(rid, "stopped", when=1100.0)
    assert st.get_run(rid)["finished"] == 1100.0
    st.set_status(rid, "running", when=900000.0)                              # continued two days later
    row = st.get_run(rid)
    assert row["status"] == "running" and row["started"] == 1000.0 and row["finished"] is None
    doc = R.run_document(row)
    assert doc["finished_at"] is None and doc["finished"] is None and doc["started_at"].startswith("1970-01-01T00:16:40")
    st.set_status(rid, "done", when=900300.0)
    assert st.get_run(rid)["finished"] == 900300.0


def test_a_run_interrupted_after_a_continue_is_stamped_with_the_time_it_was_found_not_the_old_finish(data):
    st = runstate.store()
    rid = st.create_run("z", {"engines": [{"engine_id": "vina"}]})
    st.set_status(rid, "running", when=1000.0)
    st.set_status(rid, "stopped", when=1100.0)
    st.set_status(rid, "running", when=900000.0)
    st.reconcile_interrupted(active=[])
    row = st.get_run(rid)
    assert row["status"] == "interrupted" and row["finished"] > 900000.0        # not the 1100.0 of the first session


def test_reconcile_wording_depends_on_what_the_screen_was(data):
    st = runstate.store()
    running = st.create_run("was running", {})
    st.set_status(running, "running")
    never = st.create_run("never started", {})
    st.reconcile_interrupted(active=[])
    assert "running" in st.get_run(running)["meta"]["reconciled"]["reason"]
    reason = st.get_run(never)["meta"]["reconciled"]["reason"]
    assert "running" not in reason and "never started" in reason


def test_the_duration_of_a_screen_is_the_time_it_worked_not_the_time_between_its_timestamps(data):
    st = runstate.store()
    rid = st.create_run("y", {"engines": [{"engine_id": "vina"}]})
    st.set_status(rid, "running", when=1000.0)
    st.set_status(rid, "stopped", when=1100.0)
    st.set_status(rid, "running", when=900000.0)
    st.set_status(rid, "done", when=900300.0)
    st.update_meta(rid, active_s=400.0)                                        # what the campaign measured with its monotonic clock
    assert R._run_row(st.get_run(rid))["duration_s"] == 400.0
    plain = st.create_run("legacy", {})                                        # a screen from before: only the timestamps are left
    st.set_status(plain, "running", when=2000.0)
    st.set_status(plain, "done", when=2600.0)
    assert R._run_row(st.get_run(plain))["duration_s"] == 600.0
    live = st.create_run("live", {})
    st.set_status(live, "running", when=3000.0)
    assert R._run_row(st.get_run(live))["duration_s"] is None


# ---- F298: an unreadable run database is said so, not blamed on "something unexpected" ----------------------------------------------
def test_an_unreadable_database_is_a_503_that_says_so_and_touches_nothing(data):
    db = data / "data" / "ligandry.db"
    db.parent.mkdir(parents=True, exist_ok=True)
    garbage = b"this is not a database file " * 200
    db.write_bytes(garbage)
    client = make_client(app)
    for path in ("/api/runs", "/api/runs/0123456789ab"):
        answer = client.get(path)
        assert answer.status_code == 503, (path, answer.text)
        error = answer.json()["error"]
        assert error["code"] == "E_DB_UNREADABLE" and "are safe" not in (error["effect"] or "")     # no reassurance the code cannot know
        assert "<ligandry>" in error["cause"] or "ligandry.db" in error["cause"]
        assert str(data) not in json.dumps(error)                                # no server path in a public answer
        assert error["fixes"] and error["request_id"]
    assert db.read_bytes() == garbage                                            # nothing was moved, repaired or rewritten
    assert not list(db.parent.glob("ligandry.db-*"))
    db.unlink()                                                                  # the owner fixed it: the next request just works
    assert client.get("/api/runs").status_code == 200


def test_a_database_that_opens_but_fails_its_integrity_check_is_unreadable_too(data):
    db = data / "data" / "ligandry.db"
    db.parent.mkdir(parents=True, exist_ok=True)
    store = RunStore(db)
    for i in range(300):
        store.create_run(f"screen {i}", {"padding": "x" * 400})
    store.close()
    raw = bytearray(db.read_bytes())
    assert len(raw) > 3 * 4096
    raw[4096 * 2: 4096 * 3] = b"\xff" * 4096                                      # a page of the middle of the file is destroyed
    db.write_bytes(bytes(raw))
    answer = make_client(app).get("/api/runs")
    assert answer.status_code == 503 and answer.json()["error"]["code"] == "E_DB_UNREADABLE"
