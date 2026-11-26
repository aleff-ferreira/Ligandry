import sys
import threading
import time
from pathlib import Path

import pytest

from ligandry.backends import Backend, CancelledError, LocalBackend, SSHBackend
from ligandry.consensus import Term, combine
from ligandry.engines import (REGISTRY, BatchEngine, BatchSpec, Engine, EngineStatus, JobSpec, Ligand,
                              Result, register)
from ligandry.runner import BatchPlanner, Campaign, EngineRun, ProgressMeter, sanitize_ligand_names
from ligandry.runstore import RunStore, result_key
from ligandry.runtime import Health


# ---- backends --------------------------------------------------------------------------------
def test_local_backend_streams_output_and_returns_code():
    lines = []
    rc = LocalBackend().run([sys.executable, "-c", "print('a'); print('b'); raise SystemExit(3)"],
                            None, None, lines.append)
    assert rc == 3 and lines == ["a", "b"]


def test_local_backend_cancel_kills_process():
    cancel = threading.Event()
    threading.Timer(0.3, cancel.set).start()
    t0 = time.time()
    with pytest.raises(CancelledError):
        LocalBackend().run([sys.executable, "-c", "import time; time.sleep(30)"], None, None, lambda l: None, cancel)
    assert time.time() - t0 < 6


def test_local_backend_timeout():
    rc = LocalBackend().run([sys.executable, "-c", "import time; time.sleep(30)"], None, None, lambda l: None,
                            timeout=0.3)
    assert rc == 124


def test_ssh_remote_command_is_shell_safe():
    b = SSHBackend("gpu1", "/scratch/ligandry", user="me")
    cmd = b.build_remote_command(["gnina", "-l", "lig; rm -rf ~", "--name", "it's"], Path("/runs/a b"),
                                 {"CUDA_VISIBLE_DEVICES": "0"})
    assert "'lig; rm -rf ~'" in cmd and "'/scratch/ligandry/runs/a b'" in cmd
    assert cmd.startswith("mkdir -p") and "CUDA_VISIBLE_DEVICES=0" in cmd and "it'\"'\"'s" in cmd
    assert b.target == "me@gpu1"


# ---- names -----------------------------------------------------------------------------------
def test_sanitize_names_unique_and_reversible():
    ligs, back = sanitize_ligand_names([Ligand("a b/c"), Ligand("a_b_c"), Ligand("a b/c"), Ligand("../")])
    names = [l.name for l in ligs]
    assert len(set(names)) == 4 and all("/" not in n and " " not in n for n in names)
    assert back[names[0]] == "a b/c" and back[names[3]] == "../"


# ---- store -----------------------------------------------------------------------------------
def test_store_resume_state_and_score_table(tmp_path):
    s = RunStore(tmp_path / "db.sqlite")
    rid = s.create_run("t", {"x": 1})
    s.save_result(rid, Result("A", "e", score=-5.0, extras={"cnn": 0.5, "_details": {"seeds": [1], "stop": {"reason": "autostop"}}}))
    s.save_result(rid, Result("B", "e", error="boom"))
    assert s.done_pairs(rid) == {("A", "e")}
    assert s.score_table(rid) == {"A": {"e.score": -5.0, "e.cnn": 0.5}, "B": {"e.score": None}}   # details stay out
    a = s.results(rid, ligand="A")[0]
    assert a["meta"] == {"seeds": [1], "stop": {"reason": "autostop"}} and a["key"] == result_key(rid, "e", "A")
    assert s.result_by_key(rid, a["key"])["ligand"] == "A" and s.result_by_key(rid, "nope") is None
    s.save_result(rid, Result("B", "e", score=-6.0))              # retry overwrites the failure
    assert s.done_pairs(rid) == {("A", "e"), ("B", "e")}
    assert s.get_run(rid)["config"] == {"x": 1}
    s.mark_skipped(rid, "C", "e", "over the limit for e")
    assert s.counts_by_engine(rid)["e"] == {"done": 2, "failed": 0, "skipped": 1}
    assert s.settled_pairs(rid) == {("A", "e"), ("B", "e"), ("C", "e")} and s.counts(rid)["skipped"] == 1


def test_store_run_document_fields_and_migration(tmp_path):
    import sqlite3
    db = tmp_path / "old.sqlite"
    con = sqlite3.connect(db)                                       # a database from the previous schema
    con.executescript("CREATE TABLE runs (id TEXT PRIMARY KEY, name TEXT, status TEXT, config TEXT, created REAL, finished REAL);"
                      "CREATE TABLE results (run_id TEXT, ligand TEXT, engine TEXT, status TEXT, score REAL, direction TEXT,"
                      " extras TEXT, pose_path TEXT, error TEXT, updated REAL, PRIMARY KEY (run_id, ligand, engine));"
                      "INSERT INTO runs VALUES ('old1', 'legacy', 'running', '{}', 1.0, NULL);")
    con.commit()
    con.close()
    s = RunStore(db)
    old = s.get_run("old1")
    assert old["status"] == "running" and old["paused"] is False and old["meta"] == {} and old["tags"] == []
    assert s.reconcile_interrupted(active=[]) == ["old1"]           # no process owns it any more
    assert s.get_run("old1")["status"] == "interrupted" and s.get_run("old1")["interrupted"] is True
    rid = s.create_run("new", {"a": 1}, plan_id="p1", plan_hash="h", record={"sealed": True}, tags=["x"])
    s.update_meta(rid, engines={"e": {"state": "waiting"}}, seeds={"e": 3})
    s.update_meta(rid, engines={"f": {"state": "running"}})       # nested merge keeps the other engine
    s.set_paused(rid, True)
    s.set_stage(rid, "dock:e")
    doc = s.get_run(rid)
    assert doc["meta"]["engines"] == {"e": {"state": "waiting"}, "f": {"state": "running"}} and doc["meta"]["seeds"] == {"e": 3}
    assert doc["paused"] is True and doc["stage"] == "dock:e" and doc["plan_id"] == "p1" and doc["record"] == {"sealed": True}
    s.patch_run(rid, name="renamed", notes="n", tags=["y"])
    assert [r["name"] for r in s.list_runs(q="renamed")] == ["renamed"] and s.list_runs(tag="y")[0]["notes"] == "n"
    assert s.list_runs(status="interrupted")[0]["id"] == "old1" and s.count_runs() == 2
    assert s.add_notice(rid, {"id": "ADG-BUDGET-CAP", "severity": "heads_up", "subject": {"kind": "ligand", "id": "L"}}, "e") == 1
    assert s.notices(rid, subject_id="L")[0]["id"] == "ADG-BUDGET-CAP" and s.notices(rid, subject_id="M") == []
    s.set_ranking(rid, {"terms": []})
    assert s.get_ranking(rid)["terms"] == [] and s.get_ranking("old1") is None
    s.delete_run(rid)
    assert s.get_run(rid) is None and s.get_ranking(rid) is None


def test_screens_are_listed_in_the_order_they_were_made_even_when_the_clock_steps_back(tmp_path, monkeypatch):
    """A WSL2 host steps its wall clock back by seconds when it re-syncs; a screen made after the step still lists first."""
    import types

    from ligandry import runstore
    clock = iter([1000.0, 997.5, 997.6, 1005.0])
    monkeypatch.setattr(runstore, "time", types.SimpleNamespace(time=lambda: next(clock)))
    store = RunStore(tmp_path / "db.sqlite")
    ids = [store.create_run(name, {}) for name in ("a", "b", "c", "d")]
    assert [r["id"] for r in store.list_runs()] == ids[::-1]
    created = [store.get_run(i)["created"] for i in ids]
    assert created == sorted(created) and len(set(created)) == 4 and created[0] == 1000.0 and created[3] == 1005.0
    assert RunStore(tmp_path / "db.sqlite")._last_created == 1005.0       # a restarted server carries on from the newest screen


# ---- campaign with fake engines --------------------------------------------------------------
class FakeEngine(Engine):
    id, name, component = "fake", "Fake", "fake"
    capabilities = frozenset()

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        # the 'score' is derived from the ligand name so results are deterministic
        n = int("".join(c for c in job.ligand.name if c.isdigit()) or 0)
        code = "import sys; print('SCORE', %d); sys.exit(%d)" % (-n, 7 if job.ligand.name == "bad" else 0)
        return [str(executable), "-c", code]

    def parse(self, job, stdout):
        return Result(job.ligand.name, self.id, score=float(stdout.split("SCORE")[1].split()[0]))


class FakeBatch(BatchEngine):
    id, name, component = "fakebatch", "FakeBatch", "fakebatch"
    capabilities = frozenset()
    calls = 0

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        raise NotImplementedError

    def parse(self, job, stdout):
        raise NotImplementedError

    def prepare_batch(self, batch):
        batch.workdir.mkdir(parents=True, exist_ok=True)
        FakeBatch.calls += 1

    def build_batch_command(self, batch, executable):
        return [str(executable), "-c", "print('ok')"]

    def parse_batch(self, batch, stdout):
        return [Result(l.name, self.id, score=1.0, score_direction="higher_better", extras={"lddt": 0.5})
                for l in batch.ligands]


@pytest.fixture(autouse=True)
def fakes():
    register(FakeEngine())
    register(FakeBatch())
    register(Gated())
    register(GatedBatch())
    FakeBatch.calls = 0
    yield
    for engine_id in ("fake", "fakebatch", "gated", "gatedbatch"):
        REGISTRY.pop(engine_id, None)


def make(tmp_path, ligands, engines, **kw):
    store = RunStore(tmp_path / "db.sqlite")
    rid = store.create_run("t", {})
    events = []
    c = Campaign(store, rid, tmp_path / "rec.pdb", ligands, engines, tmp_path, tmp_path / "work",
                 on_event=events.append, **kw)
    return store, rid, c, events


def types(events):
    return [e["type"] for e in events]


def wait_until(what, predicate, timeout=10.0):
    """Poll until `predicate()` is true. The wait is hard and short, so a defect fails the test instead of stalling the
    suite; and what a test waits for is a state of the run (a molecule in flight, a pause reached), never a fixed sleep:
    under load a run can still be preparing after any fixed time."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError(f"timed out after {timeout:g} s waiting for {what}")


def run_in_thread(campaign):
    """Run the campaign in a thread; returns (thread, list that receives the final status)."""
    status = []
    thread = threading.Thread(target=lambda: status.append(campaign.run()), daemon=True)
    thread.start()
    return thread, status


class Gated(FakeEngine):
    """A molecule finishes when the test creates its gate file, so a test decides what is in flight and when it ends."""
    id = "gated"
    gates = Path(".")

    def build_command(self, job, executable):
        code = ("import os, time\n"
                f"gate = {str(Gated.gates / job.ligand.name)!r}\n"
                "while not os.path.exists(gate):\n    time.sleep(0.01)\n"
                "print('SCORE -1')")
        return [str(executable), "-c", code]


class GatedBatch(FakeBatch):
    """A batch engine whose every batch ends when the test creates the gate file."""
    id, name, component = "gatedbatch", "GatedBatch", "gatedbatch"
    gate = Path(".")

    def build_batch_command(self, batch, executable):
        code = ("import os, time\n"
                f"gate = {str(GatedBatch.gate)!r}\n"
                "while not os.path.exists(gate):\n    time.sleep(0.01)\n"
                "print('ok')")
        return [str(executable), "-c", code]


def test_campaign_runs_failures_do_not_stop_run(tmp_path):
    ligs = [Ligand("l1"), Ligand("l2"), Ligand("bad"), Ligand("l4 x")]
    store, rid, c, events = make(tmp_path, ligs, [EngineRun("fake", workers=3)])
    assert c.run() == "done"
    res = {r["ligand"]: r for r in store.results(rid)}
    assert res["l1"]["score"] == -1.0 and res["l4 x"]["score"] == -4.0   # original name preserved
    assert res["bad"]["status"] == "failed" and "exit 7" in res["bad"]["error"] and res["bad"]["code"] == "ENGINE_EXIT"
    assert store.get_run(rid)["status"] == "done"
    assert types(events)[0] == "run.started" and events[-1]["type"] == "run.finished"
    assert events[0]["expected"] == {"fake": 4} and events[0]["total"] == 4
    # API_CONTRACT 11.2: `run.finished.counts` is the funnel (a molecule lands in one bucket); the pair counts the first
    # stream carried stay available as `pairs`. This asserted the pair counts under `counts`, which the web client rejects.
    assert events[-1]["counts"] == {"input": 4, "prepared": 4, "prep_failed": 0, "docked": 3, "failed": 1, "skipped": 0, "not_attempted": 0}
    assert events[-1]["pairs"] == {"done": 3, "failed": 1, "skipped": 0}
    assert {e["source"] for e in events if e["type"] == "prep.ligand"} == {"structure_3d"}      # no audit, no SMILES: a structure file
    progress = [e for e in events if e["type"] == "engine.progress"]
    assert max(e["done"] for e in progress) == 4 and all(e["source"] == "per_ligand" for e in progress)
    assert all({"rate", "eta_s", "total"} <= set(e) for e in progress)
    stages = [(e["stage"], e["engine"], e["state"]) for e in events if e["type"] == "run.stage"]
    assert stages[:2] == [("prep", None, "running"), ("prep", None, "done")] and ("engine", "fake", "done") in stages
    assert stages[-2:] == [("rank", None, "done"), ("finished", None, "done")]
    doc = store.get_run(rid)
    assert doc["stage"] == "finished" and doc["meta"]["names"]["l4_x"] == "l4 x" and doc["meta"]["expected"] == {"fake": 4}
    assert doc["meta"]["engines"]["fake"]["state"] == "done" and doc["meta"]["engines"]["fake"]["done"] == 3
    assert doc["meta"]["funnel"] == {"input": 4, "prepared": 4, "prep_failed": 0, "docked": 3, "failed": 1, "skipped": 0,
                                     "not_attempted": 0} and "cpu_count" in doc["meta"]["host"]
    assert doc["meta"]["commands"]["fake"][0] == sys.executable
    assert doc["meta"]["seeds"]["fake"] == {"value": None, "source": "engine_has_no_seed_parameter", "planned": []}
    result_events = [e for e in events if e["type"] == "result"]
    assert {e["status"] for e in result_events} == {"done", "failed"} and all("flex" in e for e in result_events)
    assert [e for e in events if e["type"] == "prep.ligand"][0]["ok"] is True
    assert next(e for e in events if e["type"] == "prep.finished")["by_reason"] == []


def test_prep_events_say_where_each_molecule_came_from_and_the_stream_obeys_the_event_contract(tmp_path):
    ligs = [Ligand("a", smiles="CC"), Ligand("b", sequence="GG"), Ligand("c")] + pdbqt_ligands(tmp_path, {"d": 2})
    store, rid, c, events = make(tmp_path, ligs, [EngineRun("fake")])
    c.run()
    source = {e["name"]: e["source"] for e in events if e["type"] == "prep.ligand"}
    assert source == {"a": "smiles", "b": "sequence", "c": "structure_3d", "d": "supplied_pdbqt"}   # a FlexAudit source kind, never null
    finished = events[-1]
    assert finished["type"] == "run.finished" and set(finished["counts"]) == {"input", "prepared", "prep_failed", "docked", "failed",
                                                                              "skipped", "not_attempted"}
    assert all(isinstance(v, int) for v in finished["counts"].values())
    # every event carries its run id and the engine of a stage event is a string or null (11.2)
    assert all(e["run_id"] == rid for e in events)


def test_campaign_resume_skips_completed_work(tmp_path):
    ligs = [Ligand("l1"), Ligand("l2")]
    store, rid, c, _ = make(tmp_path, ligs, [EngineRun("fake")])
    store.save_result(rid, Result("l1", "fake", score=-99.0))            # pre-existing result
    c.run()
    res = {r["ligand"]: r["score"] for r in store.results(rid)}
    assert res == {"l1": -99.0, "l2": -2.0}                              # l1 not recomputed


def test_campaign_batch_engine_chunks_and_consensus(tmp_path):
    ligs = [Ligand(f"l{i}") for i in range(5)]
    store, rid, c, events = make(tmp_path, ligs, [EngineRun("fakebatch", batch_size=2), EngineRun("fake")])
    c.run()
    assert FakeBatch.calls == 3                                          # 5 ligands in chunks of 2
    table = store.score_table(rid)
    ranked = combine(table, [Term("fake.score", 0.5), Term("fakebatch.lddt", 0.5, higher_better=True)])
    assert len(ranked) == 5 and ranked[0]["ligand"] == "l4"              # most negative fake score wins
    batches = store.get_run(rid)["meta"]["engines"]["fakebatch"]["batches"]
    assert batches["done"] == 3 and batches["planned"] == 3
    assert [r["batch"] for r in store.results(rid, engine="fakebatch")] == [0, 0, 1, 1, 2]


def test_campaign_missing_engine_executable_marks_failed(tmp_path):
    class NoExe(FakeEngine):
        id = "noexe"
        def detect(self, prefix):
            return EngineStatus(False)
    register(NoExe())
    try:
        store, rid, c, _ = make(tmp_path, [Ligand("l1")], [EngineRun("noexe")])
        c.run()
        row = store.results(rid)[0]
        assert row["error"] == "engine not installed" and row["code"] == "ENGINE_NOT_INSTALLED"
    finally:
        REGISTRY.pop("noexe")


def test_campaign_stop(tmp_path):
    class Slow(FakeEngine):
        id = "slow"
        def build_command(self, job, executable):
            return [str(executable), "-c", "import time; time.sleep(30)"]
    register(Slow())
    try:
        store, rid, c, events = make(tmp_path, [Ligand(f"l{i}") for i in range(4)], [EngineRun("slow", workers=2)])
        t0 = time.time()
        thread, status = run_in_thread(c)
        # stop with both workers' molecules in flight (a fixed timer cannot promise that: under load the run may still be
        # preparing, with nothing in flight and nothing to discard)
        wait_until("two molecules in flight", lambda: (c.discarding() or {}).get("ligands") == 2)
        answer = c.stop()
        thread.join(timeout=10)
        assert not thread.is_alive() and status == ["stopped"] and time.time() - t0 < 10
        assert store.get_run(rid)["status"] == "stopped"
        assert answer["discarding"] == {"engine": "slow", "batch": None, "ligands": 2}       # API_CONTRACT 8.6
        assert "run.stopping" in types(events) and events[-1]["status"] == "stopped"
        stopping = next(e for e in events if e["type"] == "run.stopping")
        assert stopping["discarding"] == {"engine": "slow", "batch": None, "ligands": 2} and stopping["keep_partial"] is True
        assert types(events).index("run.started") < types(events).index("run.stopping") < types(events).index("run.finished")
        # the stop records what it discarded: both molecules in flight (the old single slot said 1 whatever the workers)
        sb = store.get_run(rid)["meta"]["stopped_batch"]
        assert sb == {"engine": "slow", "batch": None, "kept": 0, "discarded": 2, "keep_partial": True}
        assert store.counts(rid) == {"done": 0, "failed": 0, "skipped": 0}
        fin = next(e for e in events if e["type"] == "engine.finished")
        assert fin["status"] == "stopped" and "2 molecule(s)" in fin["message"] and "redone on resume" in fin["message"]
        assert store.get_run(rid)["meta"]["engines"]["slow"]["progress"]["done"] == 0       # a cancelled molecule is not progress
        assert store.get_run(rid)["paused"] is False and store.get_run(rid)["meta"]["stopping"] is False
    finally:
        REGISTRY.pop("slow")


def test_a_stop_asked_before_anything_is_in_flight_discards_nothing_and_says_so(tmp_path):
    store, rid, c, events = make(tmp_path, [Ligand("l1"), Ligand("l2")], [EngineRun("fake")])
    answer = c.stop()                                    # before run() began: nothing in flight, nothing yet prepared
    assert answer["discarding"] is None and c.stop()["discarding"] is None and events == []   # asking twice changes nothing
    assert c.run() == "stopped"
    assert types(events)[:2] == ["run.started", "run.stopping"]       # held until the run was announced (API_CONTRACT 11.2)
    assert types(events).count("run.stopping") == 1
    assert next(e for e in events if e["type"] == "run.stopping")["discarding"] is None
    doc = store.get_run(rid)
    assert doc["status"] == "stopped" and doc["meta"]["stopped_batch"] is None and doc["paused"] is False
    assert store.results(rid) == [] and not any(t.startswith(("prep.", "engine.")) for t in types(events))   # nothing prepared or run
    assert events[-1]["type"] == "run.finished" and events[-1]["status"] == "stopped"


def test_a_stop_while_paused_ends_the_run_and_clears_the_pause(tmp_path):
    Gated.gates = tmp_path / "gates"
    Gated.gates.mkdir()
    store, rid, c, events = make(tmp_path, [Ligand(f"l{i}") for i in range(3)], [EngineRun("gated")])
    thread, status = run_in_thread(c)
    wait_until("a molecule in flight", lambda: c.discarding() is not None)
    c.pause()
    (Gated.gates / "l0").touch()
    wait_until("the pause to be reached", lambda: store.get_run(rid)["paused"] and "run.paused" in types(events))
    assert c.discarding() is None                                      # paused between molecules: nothing in flight
    answer = c.stop()
    thread.join(timeout=10)
    assert not thread.is_alive() and status == ["stopped"] and answer["discarding"] is None
    doc = store.get_run(rid)
    assert doc["paused"] is False and doc["meta"]["pausing"] is None and doc["meta"]["stopped_batch"] is None
    assert store.counts(rid)["done"] == 1 and next(e for e in events if e["type"] == "run.stopping")["discarding"] is None


def test_campaign_pause_is_recorded_and_resume_continues(tmp_path):
    class Slowish(FakeEngine):
        id = "slowish"
        def build_command(self, job, executable):
            return [str(executable), "-c", "import time; time.sleep(0.4); print('SCORE -1')"]
    register(Slowish())
    try:
        store, rid, c, events = make(tmp_path, [Ligand(f"l{i}") for i in range(3)], [EngineRun("slowish")])
        threading.Timer(0.1, c.pause).start()                # may land before the run has even announced itself
        worker = threading.Thread(target=c.run)
        worker.start()
        # The document is stored first and `run.paused` follows (the page reads the document when it hears the event, so
        # the event must never be the first to tell): wait for both, a flag alone is a race with the emit.
        wait_until("the pause to be reached", lambda: store.get_run(rid)["paused"] and "run.paused" in types(events))
        assert store.get_run(rid)["paused"] is True and c.paused              # queryable, not inferred from events
        assert "run.pausing" in types(events) and "run.paused" in types(events)
        order = types(events)
        assert order.index("run.started") < order.index("run.pausing") < order.index("run.paused")    # API_CONTRACT 11.2
        done_while_paused = store.counts(rid)["done"]
        time.sleep(0.6)
        assert store.counts(rid)["done"] == done_while_paused               # nothing new started while paused
        c.resume()
        worker.join(timeout=10)
        assert store.get_run(rid)["status"] == "done" and store.get_run(rid)["paused"] is False
        assert types(events).index("run.resumed") > types(events).index("run.paused")
        assert store.counts(rid)["done"] == 3
    finally:
        REGISTRY.pop("slowish")


def test_a_pause_asked_before_the_run_started_keeps_the_stream_in_order(tmp_path):
    Gated.gates = tmp_path / "gates"
    Gated.gates.mkdir()
    store, rid, c, events = make(tmp_path, [Ligand("l0"), Ligand("l1")], [EngineRun("gated")])
    snapshots = []
    c.on_event = lambda e: (events.append(e), snapshots.append(store.get_run(rid)["meta"].get("pausing"))
                            if e["type"] == "run.pausing" else None)
    answer = c.pause()                                   # nothing exists yet: the run has still to prepare its molecules
    assert answer == {"waiting_for": "the molecules to be prepared", "eta_s": None} and events == []     # nothing may precede run.started
    thread, status = run_in_thread(c)
    wait_until("the pause to be reached", lambda: store.get_run(rid)["paused"] and "run.paused" in types(events))
    order = types(events)
    assert order[:2] == ["run.started", "run.pausing"] and order.index("run.paused") > 1
    pausing = events[1]
    assert pausing["reason"] == "user" and pausing["waiting_for"] == {"engine": "gated", "batch": None, "ligand": None}   # an EngineId, never null
    assert snapshots == [{"waiting_for": "the molecules to be prepared", "eta_s": None}]     # the document said so when the event went out
    assert store.get_run(rid)["meta"]["pausing"] is None and store.counts(rid)["done"] == 0   # reached before any molecule started
    assert c.discarding() is None
    c.resume()
    wait_until("the first molecule", lambda: c.discarding() is not None)
    for name in ("l0", "l1"):
        (Gated.gates / name).touch()
    thread.join(timeout=10)
    assert status == ["done"] and store.counts(rid)["done"] == 2
    final = types(events)
    assert final.index("run.resumed") > final.index("run.paused") and final.count("run.pausing") == 1


def test_a_pause_with_several_workers_is_reached_when_the_last_molecule_in_flight_ends(tmp_path):
    Gated.gates = tmp_path / "gates"
    Gated.gates.mkdir()
    store, rid, c, events = make(tmp_path, [Ligand(f"l{i}") for i in range(4)], [EngineRun("gated", workers=2)])
    thread, status = run_in_thread(c)
    wait_until("two molecules in flight", lambda: (c.discarding() or {}).get("ligands") == 2)
    answer = c.pause()
    assert answer["waiting_for"] == "gated: 2 molecules"               # the engine's name first, then what it is working on
    (Gated.gates / "l0").touch()                                       # one of the two ends; the other is still in flight
    wait_until("the first molecule to be saved", lambda: store.counts(rid)["done"] == 1)
    time.sleep(0.4)                                                    # long enough for a worker to wrongly announce the pause
    assert store.get_run(rid)["paused"] is False and "run.paused" not in types(events)
    assert store.get_run(rid)["meta"]["pausing"] == {"waiting_for": "gated: 2 molecules", "eta_s": None}   # still pausing, as asked
    (Gated.gates / "l1").touch()
    wait_until("the pause to be reached", lambda: store.get_run(rid)["paused"] and "run.paused" in types(events))
    assert store.counts(rid)["done"] == 2 and c.discarding() is None   # both finished, no third was started
    paused_at = types(events).index("run.paused")
    assert "result" not in types(events)[paused_at:]                   # no result arrives while the page says Paused
    time.sleep(0.3)
    assert store.counts(rid)["done"] == 2
    c.resume()
    for name in ("l2", "l3"):
        (Gated.gates / name).touch()
    thread.join(timeout=10)
    assert status == ["done"] and store.counts(rid)["done"] == 4


def test_the_answers_name_the_engine_and_the_batch_in_flight(tmp_path):
    GatedBatch.gate = tmp_path / "batch.gate"
    store, rid, c, events = make(tmp_path, [Ligand(f"l{i}") for i in range(5)], [EngineRun("gatedbatch", batch_size=2)])
    assert c.waiting_for == "the molecules to be prepared"             # before the engine stage: what the run is doing
    thread, status = run_in_thread(c)
    wait_until("the first batch in flight", lambda: c.discarding() is not None)
    assert c.discarding() == {"engine": "gatedbatch", "batch": 0, "ligands": 2}
    assert c.pause() == {"waiting_for": "gatedbatch: batch 1 of 3", "eta_s": None}
    GatedBatch.gate.touch()                                            # the first batch ends and the pause is reached
    wait_until("the pause to be reached", lambda: store.get_run(rid)["paused"] and "run.paused" in types(events))
    assert store.counts(rid)["done"] == 2 and c.discarding() is None and c.waiting_for == "gatedbatch: the next batch"
    pausing = next(e for e in events if e["type"] == "run.pausing")
    assert pausing["waiting_for"] == {"engine": "gatedbatch", "batch": 0, "ligand": None}
    c.stop()
    thread.join(timeout=10)
    assert status == ["stopped"] and store.get_run(rid)["meta"]["stopped_batch"] is None   # paused between batches: nothing lost


# ---- seeds, skips, flexibility ---------------------------------------------------------------
class Seeded(FakeEngine):
    id = "seeded"
    seen = []

    def schema(self):
        return {"type": "object", "properties": {"seed": {"type": "integer"}}}

    def build_command(self, job, executable):
        Seeded.seen.append(job.params.get("seed"))
        return [str(executable), "-c", "print('SCORE -1')"]


def test_seeds_are_concrete_and_recorded_even_when_omitted(tmp_path):
    register(Seeded())
    Seeded.seen = []
    try:
        store, rid, c, events = make(tmp_path, [Ligand("l1")], [EngineRun("seeded"), EngineRun("fake")])
        c.run()
        seeds = store.get_run(rid)["meta"]["seeds"]
        assert seeds["seeded"]["source"] == "generated" and isinstance(seeds["seeded"]["value"], int)
        assert seeds["seeded"]["planned"] == [seeds["seeded"]["value"]]          # the seed that ran is the one planned
        assert Seeded.seen == [seeds["seeded"]["value"]]                   # the engine ran with the recorded seed
        started = next(e for e in events if e["type"] == "engine.started" and e["engine"] == "seeded")
        assert started["seed"] == seeds["seeded"]
        store2, rid2, c2, _ = make(tmp_path / "b", [Ligand("l1")], [EngineRun("seeded", {"seed": 11})])
        c2.run()
        assert store2.get_run(rid2)["meta"]["seeds"]["seeded"] == {"value": 11, "source": "given", "planned": [11]}
    finally:
        REGISTRY.pop("seeded", None)


def test_skips_chosen_by_the_user_are_visible_rows_not_counts(tmp_path):
    store, rid, c, events = make(tmp_path, [Ligand("l1"), Ligand("l2")], [EngineRun("fake", skip={"l2": "62 free bonds > the limit"})])
    c.run()
    rows = {r["ligand"]: r for r in store.results(rid)}
    assert rows["l2"]["status"] == "skipped" and rows["l2"]["code"] == "SKIPPED_BY_CHOICE" and "62" in rows["l2"]["error"]
    assert events[0]["expected"] == {"fake": 1}
    assert store.get_run(rid)["meta"]["engines"]["fake"].items() >= {"skipped": 1, "done": 1}.items()


class Reports(BatchEngine):
    """A batch engine that reads PDBQT files and 'confirms' a torsion count, like AutoDock-GPU's DLG header."""
    id, name, component = "reports", "Reports", "reports"
    capabilities = frozenset()
    ligand_formats = ("pdbqt",)
    confirm = {}
    chunks = []

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        raise NotImplementedError

    def parse(self, job, stdout):
        raise NotImplementedError

    def prepare_batch(self, batch):
        batch.workdir.mkdir(parents=True, exist_ok=True)
        Reports.chunks.append([l.name for l in batch.ligands])

    def build_batch_command(self, batch, executable):
        return [str(executable), "-c", "print('ok')"]

    def parse_batch(self, batch, stdout):
        return [Result(l.name, self.id, score=-1.0, extras={"rotatable_bonds": float(Reports.confirm.get(l.name, 0))})
                for l in batch.ligands]


def pdbqt_ligands(tmp_path, counts):
    out = []
    for name, n in counts.items():
        p = tmp_path / "in" / f"{name}.pdbqt"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("ROOT\nATOM 1\nENDROOT\n" + "".join(f"BRANCH 1 {i}\nENDBRANCH 1 {i}\n" for i in range(2, n + 2)) + f"TORSDOF {n}\n")
        out.append(Ligand(name, path=p))
    return out


def test_batches_are_bucketed_by_free_bonds_and_engine_counts_are_checked(tmp_path):
    register(Reports())
    Reports.chunks, Reports.confirm = [], {"a": 3, "b": 12, "c": 30, "d": 30, "e": 7}
    try:
        ligs = pdbqt_ligands(tmp_path, {"a": 3, "b": 12, "c": 30, "d": 30, "e": 7})
        store, rid, c, events = make(tmp_path, ligs, [EngineRun("reports", batch_size=10)])
        assert c.run() == "done"
        assert Reports.chunks == [["a", "e"], ["b"], ["c", "d"]]              # bands: up to 8, 9-15, 25+
        rows = {r["ligand"]: r for r in store.results(rid)}
        assert rows["a"]["flex"]["free_bonds"] == 3 and rows["a"]["flex"]["engine_confirmed"] == {"value": 3, "basis": "engine"}
        assert rows["a"]["flex"]["valid"] is True and rows["a"]["flex"]["flags"] == ["SUPPLIED_FILE_UNAUDITED"]
        assert store.get_run(rid)["meta"]["engines"]["reports"]["batches"]["buckets"] == {"0": 2, "1": 1, "3": 2}
        prep = {e["name"]: e["free_bonds"] for e in events if e["type"] == "prep.ligand"}
        assert prep == {"a": 3, "b": 12, "c": 30, "d": 30, "e": 7}
        # a count the engine reported that differs from what was written invalidates the score (ENGINE_DISAGREES)
        Reports.confirm["b"] = 11
        store2, rid2, c2, events2 = make(tmp_path / "two", pdbqt_ligands(tmp_path / "two", {"b": 12}), [EngineRun("reports")])
        c2.run()
        b = store2.results(rid2)[0]
        assert b["flex"]["valid"] is False and "ENGINE_DISAGREES" in b["flex"]["flags"] and b["status"] == "done"
        assert store2.score_table(rid2) == {"b": {"reports.score": None}}         # absent from any ranking
        notice = next(e for e in events2 if e["type"] == "notice")
        assert notice["id"] == "ENGINE_DISAGREES" and "11" in notice["text"] and "12" in notice["text"]
    finally:
        REGISTRY.pop("reports", None)


def test_audit_from_the_plan_fills_the_flex_fields(tmp_path):
    register(Reports())
    Reports.chunks, Reports.confirm = [], {"a": 3}
    try:
        audit = {"options": {"mode": "flexible"}, "options_hash": "abc", "flags": ["HIGH_TORSIONS"],
                 "counts": {"rdkit_strict": 4}, "penalty_kcal": {"per_free_bond": 0.2983, "total": 0.9},
                 "bonds": [{"a": 1, "b": 2, "state": "frozen", "reason": "user"}]}
        store, rid, c, _ = make(tmp_path, pdbqt_ligands(tmp_path, {"a": 3}), [EngineRun("reports")], audits={"a": audit})
        c.run()
        flex = store.results(rid)[0]["flex"]
        assert flex["rdkit"] == 4 and flex["frozen_by_user"] == 1 and flex["flags"] == ["HIGH_TORSIONS"]
        assert flex["options_hash"] == "abc" and flex["basis"] == "audit" and flex["penalty_per_free_bond"] == 0.2983
    finally:
        REGISTRY.pop("reports", None)


class Progressive(BatchEngine):
    """A batch engine whose process prints one line per finished molecule and can be stopped mid-batch."""
    id, name, component = "progressive", "Progressive", "progressive"
    capabilities = frozenset()
    stop_keeps_partial = True
    delay = 0.05

    class Reader:
        def __init__(self):
            self.finished = []

        def feed(self, line):
            if line.startswith("done "):
                self.finished.append(line.split()[1])
                return [type("Ev", (), {"kind": "finished", "ligand": line.split()[1], "seconds": 0.1, "notice": None})()]
            return []

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        raise NotImplementedError

    def parse(self, job, stdout):
        raise NotImplementedError

    def log_reader(self):
        return Progressive.Reader()

    def prepare_batch(self, batch):
        batch.workdir.mkdir(parents=True, exist_ok=True)
        (batch.workdir / "names.txt").write_text("\n".join(l.name for l in batch.ligands))

    def build_batch_command(self, batch, executable):
        code = ("import sys, time; names = open('names.txt').read().split()\n"
                "for n in names:\n"
                f"    time.sleep({Progressive.delay}); open(n + '.out', 'w').write('score -2\\n'); print('done ' + n, flush=True)\n")
        return [str(executable), "-c", code]

    def working_directory(self, job, executable):
        return job.workdir

    def parse_batch(self, batch, stdout, log=None):
        return self.parse_partial(batch, log) + [Result(l.name, self.id, error="no output") for l in batch.ligands
                                                 if not (batch.workdir / f"{l.name}.out").exists()]

    def parse_partial(self, batch, log=None):
        return [Result(l.name, self.id, score=-2.0) for l in batch.ligands if (batch.workdir / f"{l.name}.out").exists()]


def test_per_molecule_progress_from_the_engine_log_and_stop_keeps_finished_molecules(tmp_path):
    register(Progressive())
    Progressive.delay = 0.05
    try:
        store, rid, c, events = make(tmp_path, [Ligand(f"m{i}") for i in range(6)], [EngineRun("progressive")])
        assert c.run() == "done"
        progress = [e for e in events if e["type"] == "engine.progress" and e["source"] == "engine_log"]
        assert [e["done"] for e in progress] == [1, 2, 3, 4, 5, 6] and all(e["batch"]["index"] == 0 for e in progress)
        assert all(e["batch"]["count"] == 6 and e["batch"]["started_at"] for e in progress)      # contract 11.2 `batch`
        assert events[-1]["counts"]["docked"] == 6 and events[-1]["pairs"] == {"done": 6, "failed": 0, "skipped": 0}      # funnel, then pairs
        # stop in the middle of a batch: molecules whose output exists are kept, the rest will be redone
        Progressive.delay = 0.2
        store2, rid2, c2, events2 = make(tmp_path / "s", [Ligand(f"m{i}") for i in range(6)], [EngineRun("progressive")])
        c2.on_event = lambda e: (events2.append(e), c2.stop() if e.get("type") == "engine.progress" and e.get("done") == 2 else None)
        assert c2.run() == "stopped"
        kept = store2.counts(rid2)["done"]
        assert 1 <= kept <= 4
        sb = store2.get_run(rid2)["meta"]["stopped_batch"]
        assert sb == {"engine": "progressive", "batch": 0, "kept": kept, "discarded": 6 - kept, "keep_partial": True}
        fin = next(e for e in events2 if e["type"] == "engine.finished")
        assert fin["status"] == "stopped" and f"kept {kept} finished" in fin["message"]
        # resume: only the discarded molecules run again, and finished ones are not redone
        Progressive.delay = 0.01
        c3 = Campaign(store2, rid2, tmp_path / "rec.pdb", [Ligand(f"m{i}") for i in range(6)], [EngineRun("progressive")],
                      tmp_path, tmp_path / "s" / "work")
        assert c3.run() == "done" and store2.counts(rid2)["done"] == 6
    finally:
        REGISTRY.pop("progressive", None)


def test_batch_sizes_come_from_the_estimate_or_a_pilot_batch():
    assert BatchPlanner(180.0, None, fixed=2).size(0, 5) == 2
    adaptive = BatchPlanner(180.0, None, fixed=None)
    assert adaptive.size(0, 500) == 10                                   # pilot batch when nothing is known
    adaptive.observe(0, 10, 9.0)                                         # 0.9 s per molecule -> 200 per 3 minutes
    assert adaptive.size(0, 500) == 200 and adaptive.size(1, 500) == 200  # other buckets borrow the rate
    adaptive.observe(1, 20, 600.0)                                       # 30 s per molecule in a floppier bucket
    assert adaptive.size(1, 500) == 10 and adaptive.size(0, 500) == 200  # each bucket keeps its own rate
    assert adaptive.size(2, 500) == 10                                   # an unmeasured bucket borrows the latest
    assert adaptive.size(0, 7) == 7                                      # never more than what is left
    estimated = BatchPlanner(180.0, 0.3, fixed=None)
    assert estimated.size(0, 10000) == 600 and BatchPlanner(180.0, 0.001, None).size(0, 10 ** 6) == 1000


def test_progress_meter_rate_and_eta_come_from_timestamps_only():
    m = ProgressMeter(100)
    assert m.payload()["rate"] is None and m.payload()["eta_s"] is None
    for _ in range(5):
        m.add(1)
    p = m.payload()
    assert p["done"] == 5 and p["rate"] is not None and p["rate"] > 0 and p["eta_s"] is None    # too few samples
    for _ in range(20):
        m.add(1)
    p = m.payload()
    assert p["done"] == 25 and p["eta_s"] is not None and p["eta_s"] >= 0


def test_campaign_batch_engine_with_fixed_size_uses_the_legacy_chunking(tmp_path):
    ligs = [Ligand(f"l{i}") for i in range(25)]
    store, rid, c, events = make(tmp_path, ligs, [EngineRun("fakebatch")])      # no batch_size: adaptive, pilot of 10
    c.run()
    batches = [r["batch"] for r in store.results(rid)]
    assert FakeBatch.calls == 2 and batches.count(0) == 10 and batches.count(1) == 15    # a pilot of 10, then the rest


# ---- engine environment and start-up preflight -----------------------------------------------
class EnvEngine(FakeEngine):
    """Needs a variable in its environment (like GNINA's LD_LIBRARY_PATH) and records health probes."""
    id = "envengine"
    probes = 0
    healthy = Health(True)

    def environment(self, prefix):
        return {"LIGANDRY_T": "42"}

    def health(self, prefix, executable=None):
        EnvEngine.probes += 1
        return EnvEngine.healthy

    def build_command(self, job, executable):
        return [str(executable), "-c", "import os; print('SCORE', -int(os.environ['LIGANDRY_T']))"]


@pytest.fixture
def env_engine():
    EnvEngine.probes, EnvEngine.healthy = 0, Health(True, version="EnvEngine 9.1")
    register(EnvEngine())
    yield EnvEngine
    REGISTRY.pop("envengine", None)


def test_campaign_passes_engine_environment_to_the_process(tmp_path, env_engine):
    store, rid, c, _ = make(tmp_path, [Ligand("l1")], [EngineRun("envengine")])
    c.run()
    assert store.results(rid)[0]["score"] == -42.0 and env_engine.probes == 1
    assert store.get_run(rid)["meta"]["versions"]["envengine"] == "EnvEngine 9.1"      # the probe's version line is recorded


def test_campaign_preflight_fails_once_with_a_diagnosis(tmp_path, env_engine):
    env_engine.healthy = Health(False, "missing shared libraries: libcudnn.so.9", ["libcudnn.so.9"])
    ligs = [Ligand(f"l{i}") for i in range(3)]
    store, rid, c, events = make(tmp_path, ligs, [EngineRun("envengine"), EngineRun("fake")])
    assert c.run() == "done"                                   # the next engine still runs
    by_engine = {}
    for r in store.results(rid):
        by_engine.setdefault(r["engine"], []).append(r)
    assert all(r["status"] == "failed" and "engine not runnable: missing shared libraries: libcudnn.so.9" in r["error"]
               and r["code"] == "ENGINE_UNHEALTHY" for r in by_engine["envengine"]) and len(by_engine["envengine"]) == 3
    assert all(r["status"] == "done" for r in by_engine["fake"])
    assert not (tmp_path / "work" / "envengine").exists()      # no per-ligand process was ever started
    fin = next(e for e in events if e["type"] == "engine.finished" and e["engine"] == "envengine")
    assert fin["status"] == "unhealthy" and "libcudnn.so.9" in fin["message"]


def test_campaign_does_not_probe_an_engine_with_nothing_left_to_do(tmp_path, env_engine):
    store, rid, c, events = make(tmp_path, [Ligand("l1")], [EngineRun("envengine")])
    store.save_result(rid, Result("l1", "envengine", score=-1.0))
    assert c.run() == "done" and env_engine.probes == 0
    assert [e["status"] for e in events if e["type"] == "engine.finished"] == ["done"]


class FakeRemote(Backend):
    """Stands in for SSH: not local, so the local install prefix says nothing about where the command runs."""
    name, local = "fakeremote", False
    envs = []

    def run(self, cmd, cwd, env, log, cancel=None, timeout=None):
        FakeRemote.envs.append(env)
        return LocalBackend().run(cmd, cwd, env, log, cancel, timeout)


def test_non_local_backend_gets_no_local_probe_or_environment(tmp_path, env_engine):
    env_engine.healthy = Health(False, "would fail locally")   # irrelevant: the engine does not run here
    FakeRemote.envs = []
    store, rid, c, _ = make(tmp_path, [Ligand("l1")], [EngineRun("fake")], backend=FakeRemote())
    c.run()
    assert FakeRemote.envs == [None] and store.results(rid)[0]["status"] == "done"
    assert env_engine.probes == 0


def test_controls_first_runs_and_emits_stage_before_library(tmp_path, monkeypatch):
    # Per-ligand engine: verify controls execute before library molecules and emit `run.stage(stage="controls_first")`
    order_per_lig = []
    orig_build = FakeEngine.build_command

    def tracking_build(self, job, executable):
        order_per_lig.append(job.ligand.name)
        return orig_build(self, job, executable)

    monkeypatch.setattr(FakeEngine, "build_command", tracking_build)
    ligs = [Ligand("lib_10"), Ligand("ctrl_pos_1"), Ligand("lib_20"), Ligand("ctrl_neg_9")]
    store = RunStore(tmp_path / "db1.sqlite")
    rid = store.create_run("cf-perlig", {})
    events = []
    c = Campaign(
        store,
        rid,
        tmp_path / "rec.pdb",
        ligs,
        [EngineRun("fake", workers=1)],
        prefix=tmp_path,
        workdir=tmp_path / "w1",
        on_event=events.append,
        controls=["ctrl_pos_1", "ctrl_neg_9"],
        controls_first=True,
        control_roles={"ctrl_pos_1": "control_binder", "ctrl_neg_9": "control_nonbinder"},
    )
    (tmp_path / "rec.pdb").write_text("")
    assert c.run() == "done"
    # Controls must run before any library molecule
    assert set(order_per_lig[:2]) == {"ctrl_pos_1", "ctrl_neg_9"}
    assert set(order_per_lig[2:]) == {"lib_10", "lib_20"}
    cf_stage = next(e for e in events if e["type"] == "run.stage" and e.get("stage") == "controls_first" and e.get("state") in ("done", "failed"))
    cf_running = next(e for e in events if e["type"] == "run.stage" and e.get("stage") == "controls_first" and e.get("state") == "running")
    assert cf_running["engine"] == "fake" and cf_running["counts"] == {"done": 0, "total": 2}
    # ctrl_pos_1 scores -1, ctrl_neg_9 scores -9 -> under lower_better, binder is worse than nonbinder -> roc_auc=0.0 <= 0.5
    assert cf_stage["controls_passed"] is False and cf_stage["state"] == "failed" and cf_stage["roc_auc"] == 0.0
    # Verify event ordering: controls_first stage event comes before library result events
    cf_idx = events.index(cf_stage)
    lib_res_indices = [i for i, e in enumerate(events) if e["type"] == "result" and e["ligand"].startswith("lib_")]
    ctrl_res_indices = [i for i, e in enumerate(events) if e["type"] == "result" and e["ligand"].startswith("ctrl_")]
    assert max(ctrl_res_indices) < cf_idx < min(lib_res_indices)
    meta_cf = store.get_run(rid)["meta"]["controls_first"]
    assert meta_cf["enabled"] is True and meta_cf["passed"] is False and meta_cf["roc_auc"] == 0.0 and meta_cf["controls_total"] == 2

    # BatchEngine: verify controls execute in separate Phase 1 batch before Phase 2 library batch
    batch_groups = []
    orig_prep_batch = FakeBatch.prepare_batch

    def tracking_prep_batch(self, batch):
        batch_groups.append([l.name for l in batch.ligands])
        return orig_prep_batch(self, batch)

    monkeypatch.setattr(FakeBatch, "prepare_batch", tracking_prep_batch)
    store2 = RunStore(tmp_path / "db2.sqlite")
    rid2 = store2.create_run("cf-batch", {})
    events2 = []
    c2 = Campaign(
        store2,
        rid2,
        tmp_path / "rec.pdb",
        [Ligand("lib_a"), Ligand("ctrl_b"), Ligand("lib_c")],
        [EngineRun("fakebatch")],
        prefix=tmp_path,
        workdir=tmp_path / "w2",
        on_event=events2.append,
        controls=["ctrl_b"],
        controls_first=True,
    )
    assert c2.run() == "done"
    assert batch_groups == [["ctrl_b"], ["lib_a", "lib_c"]]
    cf_running2 = next(e for e in events2 if e["type"] == "run.stage" and e.get("stage") == "controls_first" and e.get("state") == "running")
    assert cf_running2["engine"] == "fakebatch" and cf_running2["counts"] == {"done": 0, "total": 1}
    cf_stage2 = next(e for e in events2 if e["type"] == "run.stage" and e.get("stage") == "controls_first" and e.get("state") in ("done", "failed"))
    assert cf_stage2["controls_passed"] is True and cf_stage2["state"] == "done"


def test_controls_first_multi_engine_preserves_failure_across_engines(tmp_path):
    class SecondPassEngine(FakeEngine):
        id = "fake2"

        def build_command(self, job, executable):
            score = -9.0 if job.ligand.name.startswith("ctrl_pos") else -1.0
            return [str(executable), "-c", f"print('SCORE', {score})"]

    register(SecondPassEngine())
    try:
        ligs = [Ligand("lib_10"), Ligand("ctrl_pos_1"), Ligand("ctrl_neg_9")]
        store = RunStore(tmp_path / "db_multi.sqlite")
        rid = store.create_run("cf-multi", {})
        events = []
        (tmp_path / "rec.pdb").write_text("")
        c = Campaign(
            store,
            rid,
            tmp_path / "rec.pdb",
            ligs,
            [EngineRun("fake", workers=1), EngineRun("fake2", workers=1)],
            prefix=tmp_path,
            workdir=tmp_path / "w_multi",
            on_event=events.append,
            controls=["ctrl_pos_1", "ctrl_neg_9"],
            controls_first=True,
            control_roles={"ctrl_pos_1": "control_binder", "ctrl_neg_9": "control_nonbinder"},
        )
        assert c.run() == "done"
        meta_cf = store.get_run(rid)["meta"]["controls_first"]
        # fake failed controls (roc_auc=0.0) while fake2 passed (roc_auc=1.0): aggregated passed MUST remain False!
        assert meta_cf["passed"] is False
        assert meta_cf["roc_auc"] == 0.0
        assert meta_cf["by_engine"]["fake"]["passed"] is False
        assert meta_cf["by_engine"]["fake2"]["passed"] is True
        cf_done_events = [e for e in events if e["type"] == "run.stage" and e.get("stage") == "controls_first" and e.get("state") in ("done", "failed")]
        assert [(e["engine"], e["controls_passed"]) for e in cf_done_events] == [("fake", False), ("fake2", True)]
    finally:
        REGISTRY.pop("fake2", None)
