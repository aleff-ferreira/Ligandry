"""Cluster B1 regression tests for the run document and the screens list (F005, F008, F186, F209, F210)."""

from __future__ import annotations

import json
import sqlite3
import time

import pytest

from ligandry import targets
from ligandry.api import runs as R
from ligandry.api import runstate
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, Result, register
from ligandry.engines.base import Ligand
from ligandry.runner import EngineRun
from ligandry.runstore import RunStore
from test_api_runs import Broken, Fake, Slow, body, wait_done
from test_runner import FakeEngine, make


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    (tmp_path / "rec.pdb").write_text("")
    return tmp_path


@pytest.fixture
def client(data):
    for engine in (Fake(), Slow(), Broken()):
        register(engine)
    yield make_client(app), data
    for engine_id in ("apifake", "apislow", "apibroken"):
        REGISTRY.pop(engine_id, None)


# ---- F186: the Screens list names the protein, not the file the engine read ----------------------------------------------------------
def test_the_screens_list_names_the_target_not_its_receptor_file(data, monkeypatch):
    st = runstate.store()
    rid = st.create_run("s", {"engines": [{"engine_id": "vina"}], "receptor": "/x/original.pdbqt", "target_id": "t1"})
    monkeypatch.setattr(targets, "load", lambda tid: {"id": tid, "name": "MMP-1 (1HFC)"})
    assert R._run_row(st.get_run(rid))["target"] == {"id": "t1", "name": "MMP-1 (1HFC)"}


def test_the_name_a_screen_stored_at_start_wins_and_needs_no_lookup(data, monkeypatch):
    st = runstate.store()
    rid = st.create_run("s", {"engines": [{"engine_id": "vina"}], "receptor": "/x/cleaned.pdb", "target_id": "t1"},
                        meta={"target_name": "MMP-1 as it was called then"})

    def boom(tid):
        raise AssertionError("the target must not be read")

    monkeypatch.setattr(targets, "load", boom)
    assert R._run_row(st.get_run(rid))["target"]["name"] == "MMP-1 as it was called then"


def test_a_target_that_is_gone_falls_back_to_the_receptor_file_name_and_is_looked_up_once_per_list(data, monkeypatch):
    st = runstate.store()
    cfg = {"engines": [{"engine_id": "vina"}], "receptor": "/x/original.pdbqt", "target_id": "gone"}
    for name in ("a", "b", "c"):
        st.create_run(name, cfg)
    lookups = []

    def gone(tid):
        lookups.append(tid)
        raise targets.TargetError(404, "E_NOT_FOUND", "No target exists.")

    monkeypatch.setattr(targets, "load", gone)
    rows = make_client(app).get("/api/runs").json()
    assert {r["target"]["name"] for r in rows} == {"original.pdbqt"} and lookups == ["gone"]


# ---- F005, F209: a continued screen is running, not finished; its elapsed time is the server's -----------------------------------
def test_a_continued_screen_shows_no_finish_time_and_a_live_elapsed_time_from_the_server(client):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp, engines=[{"engine_id": "apislow"}])).json()["id"]
    first = c.get(f"/api/runs/{rid}").json()
    assert first["finished_at"] is None and isinstance(first["elapsed_s"], float) and first["elapsed_s"] >= 0.0
    time.sleep(0.3)
    assert c.post(f"/api/runs/{rid}/stop").status_code == 200
    stopped = wait_done(c, rid)
    assert stopped["status"] == "stopped" and stopped["finished_at"] is not None and stopped["elapsed_s"] > 0.2
    session_one = stopped["elapsed_s"]
    assert c.post(f"/api/runs/{rid}/restart").status_code == 202
    again = c.get(f"/api/runs/{rid}").json()
    assert again["status"] == "running" and again["finished_at"] is None and again["finished"] is None        # no stale finish time
    assert again["started_at"] == first["started_at"] and again["elapsed_s"] >= session_one                  # the work adds up
    listed = next(r for r in c.get("/api/runs").json() if r["id"] == rid)
    assert listed["duration_s"] is None and listed["finished_at"] is None                                     # a running screen has no duration
    assert c.post(f"/api/runs/{rid}/stop").status_code == 200
    ended = wait_done(c, rid)
    assert ended["finished_at"] is not None and ended["elapsed_s"] >= session_one
    row = next(r for r in c.get("/api/runs").json() if r["id"] == rid)
    assert row["duration_s"] == ended["elapsed_s"]                                                            # the list says what the page says


# ---- F210: the count on the run page is the Problems page's count ----------------------------------------------------------------------
def test_a_stopped_screen_counts_the_molecules_it_never_reached_as_problems(client):
    c, tmp = client
    ligands = [{"name": f"m{i}"} for i in range(4)]
    rid = c.post("/api/runs", json=body(tmp, engines=[{"engine_id": "apislow"}], ligands=ligands)).json()["id"]
    time.sleep(0.4)
    c.post(f"/api/runs/{rid}/stop")
    doc = wait_done(c, rid)
    ledger = c.get(f"/api/runs/{rid}/ledger").json()
    assert doc["status"] == "stopped" and doc["counts"] == {"done": 0, "failed": 0, "skipped": 0}
    assert ledger["counts"]["problems"] == 4 and doc["problems"] == 4                                          # was 0 beside 4 rows


def test_the_problem_count_equals_the_ledger_for_failures_and_never_reached_pairs_together(client):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp, engines=[{"engine_id": "apibroken"}, {"engine_id": "apifake"}])).json()["id"]
    doc = wait_done(c, rid)
    ledger = c.get(f"/api/runs/{rid}/ledger").json()
    assert doc["problems"] == ledger["counts"]["problems"] == 2                                                 # two failures, nothing unreached
    st = runstate.store()
    st.update_meta(rid, names={"aa": "aa", "bbbb": "bbbb", "extra": "extra"})                                   # a molecule no engine reached
    again = c.get(f"/api/runs/{rid}").json()
    assert again["problems"] == c.get(f"/api/runs/{rid}/ledger").json()["counts"]["problems"] == 4              # extra, for each of the two engines


# ---- F008: the run document is built from SQL, and a progress tick does not rewrite the molecule names -----------------------------------
def _rows(st, rid):
    """A run with every kind of row the document reads: flexibility facts, seeds, invalid scores, several engines."""
    flex = lambda **kw: {"free_bonds": kw.get("free_bonds"), "valid": kw.get("valid", True)}   # noqa: E731
    st.save_result(rid, Result("c", "adg", score=-7.0, extras={"_details": {"seeds": [11, 12]}}), flex=flex(free_bonds=4))
    st.save_result(rid, Result("a", "adg", score=-8.0, extras={"_details": {"seeds": [12, 13]}}), flex=flex(free_bonds=0))
    st.save_result(rid, Result("b", "adg", score=-6.0, extras={"_details": {"seeds": ["x", 11]}}), flex=flex(free_bonds=9, valid=False))
    st.save_result(rid, Result("a", "gnina", score=-5.5), flex=flex(free_bonds=0))
    st.save_result(rid, Result("b", "gnina", error="boom"), flex=flex())
    st.save_result(rid, Result("c", "gnina", score=-4.0, extras={"_details": {"seeds": [99]}}), flex={})


def test_the_digests_the_run_document_reads_equal_what_decoding_every_row_gives(tmp_path):
    st = RunStore(tmp_path / "db.sqlite")
    rid = st.create_run("x", {})
    _rows(st, rid)
    rows = st.results(rid)
    assert st.invalid_count(rid) == sum(1 for r in rows if (r.get("flex") or {}).get("valid") is False) == 1
    assert st.free_bonds(rid) == sorted(int(f) for f in (((r.get("flex") or {}).get("free_bonds")) for r in rows) if isinstance(f, (int, float)))
    reference: dict = {}
    for r in rows:
        for s in ((r.get("meta") or {}).get("seeds") or []):
            if isinstance(s, int) and s not in reference.setdefault(r["engine"], []):
                reference[r["engine"]].append(s)
    assert st.effective_seeds(rid) == reference
    for engine in ("adg", "gnina", "none"):
        first = next((r for r in rows if r["engine"] == engine and r["status"] == "done"), None)
        assert (st.first_done(rid, engine) or {}).get("ligand") == (first or {}).get("ligand")
    assert st.ligands_with_results(rid, "gnina") == {"a", "b", "c"}


def test_the_run_document_does_not_decode_the_result_rows(data, monkeypatch):
    st = runstate.store()
    rid = st.create_run("x", {"engines": [{"engine_id": "adg"}, {"engine_id": "gnina"}]})
    _rows(st, rid)
    st.set_status(rid, "done")

    def forbidden(self, *args, **kwargs):
        raise AssertionError("run_document must not load every result row")

    monkeypatch.setattr(RunStore, "results", forbidden)
    doc = R.run_document(runstate.get_run(rid))
    assert doc["counts"] == {"done": 5, "failed": 1, "skipped": 0} and doc["problems"] == 2          # one failed, one invalid
    assert doc["effective_seeds"] == {"adg": [12, 13, 11], "gnina": [99]}                           # in the order the rows (a, b, c) first show them
    assert doc["banner"]["molecules"] == "free to bend (median 4 free bonds, longest 9); 2 with no bond that can rotate"


def test_the_name_map_has_its_own_row_and_is_not_rewritten_by_a_progress_tick(tmp_path):
    st = RunStore(tmp_path / "db.sqlite")
    rid = st.create_run("big", {})
    names = {f"m{i}": f"molecule number {i}" for i in range(50_000)}
    st.update_meta(rid, names=names, total=len(names), started=1.0)
    raw = sqlite3.connect(tmp_path / "db.sqlite").execute("SELECT meta FROM runs WHERE id=?", (rid,)).fetchone()[0]
    assert "names" not in json.loads(raw) and len(raw) < 1000                                       # the hot document stays small
    assert st.get_run(rid)["meta"]["names"] == names                                                 # readers still find it in `meta`
    assert "names" not in st.get_run(rid, with_names=False)["meta"]
    t0 = time.monotonic()
    for tick in range(1000):
        st.update_meta(rid, engines={"adg": {"state": "running", "done": tick}})
    assert time.monotonic() - t0 < 5.0                                                               # was about 30 ms a tick at this size
    assert st.get_run(rid)["meta"]["names"] == names and st.get_run(rid)["meta"]["engines"]["adg"]["done"] == 999
    st.delete_run(rid)
    assert sqlite3.connect(tmp_path / "db.sqlite").execute("SELECT COUNT(*) FROM run_names").fetchone()[0] == 0


def test_a_run_from_before_keeps_reading_its_inline_names_until_they_are_written_again(tmp_path):
    st = RunStore(tmp_path / "db.sqlite")
    rid = st.create_run("old", {})
    st._exec("UPDATE runs SET meta=? WHERE id=?", (json.dumps({"names": {"a": "A"}, "total": 1}), rid))     # as the old code wrote it
    assert st.get_run(rid)["meta"]["names"] == {"a": "A"}
    st.update_meta(rid, names={"a": "A", "b": "B"})
    raw = json.loads(sqlite3.connect(tmp_path / "db.sqlite").execute("SELECT meta FROM runs WHERE id=?", (rid,)).fetchone()[0])
    assert "names" not in raw and raw["total"] == 1 and st.get_run(rid)["meta"]["names"] == {"a": "A", "b": "B"}


class _Spy:
    """Records what a campaign asks its store to write."""

    def __init__(self, store):
        self.calls, self._store = [], store
        real = store.update_meta

        def update_meta(run_id, **patch):
            self.calls.append(dict(patch))
            return real(run_id, **patch)

        store.update_meta = update_meta


def test_a_per_molecule_engine_writes_its_command_once_and_its_progress_about_once_a_second(tmp_path):
    register(FakeEngine())
    try:
        ligands = [Ligand(f"l{i}") for i in range(40)]
        store, rid, camp, events = make(tmp_path, ligands, [EngineRun("fake", workers=2)])
        spy = _Spy(store)
        t0 = time.monotonic()
        assert camp.run() == "done"
        elapsed = time.monotonic() - t0
        assert sum(1 for c in spy.calls if "commands" in c) == 1                                    # was once per molecule
        progress_writes = sum(1 for c in spy.calls if any("progress" in (doc or {}) for doc in (c.get("engines") or {}).values()))
        assert [e["type"] for e in events].count("engine.progress") >= 40                           # every molecule still reports
        assert progress_writes <= 3 + int(elapsed)                                                  # first, one a second, the end
        final = store.get_run(rid)["meta"]["engines"]["fake"]
        assert final["state"] == "done" and final["progress"]["done"] == 40 and final["done"] == 40       # the end is always written
    finally:
        REGISTRY.pop("fake", None)
