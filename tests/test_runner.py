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
    FakeBatch.calls = 0
    yield
    REGISTRY.pop("fake", None)
    REGISTRY.pop("fakebatch", None)


def make(tmp_path, ligands, engines, **kw):
    store = RunStore(tmp_path / "db.sqlite")
    rid = store.create_run("t", {})
    events = []
    c = Campaign(store, rid, tmp_path / "rec.pdb", ligands, engines, tmp_path, tmp_path / "work",
                 on_event=events.append, **kw)
    return store, rid, c, events


def types(events):
    return [e["type"] for e in events]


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
    assert events[-1]["counts"] == {"done": 3, "failed": 1}
    progress = [e for e in events if e["type"] == "engine.progress"]
    assert max(e["done"] for e in progress) == 4 and all(e["source"] == "molecule" for e in progress)
    assert all({"rate", "eta_s", "total"} <= set(e) for e in progress)
    stages = [(e["stage"], e["state"]) for e in events if e["type"] == "run.stage"]
    assert stages[:2] == [("prepare", "running"), ("prepare", "done")] and ("fake", "done") in stages and stages[-1] == ("rank", "done")
    doc = store.get_run(rid)
    assert doc["stage"] == "done" and doc["meta"]["names"]["l4_x"] == "l4 x" and doc["meta"]["expected"] == {"fake": 4}
    assert doc["meta"]["engines"]["fake"]["state"] == "done" and doc["meta"]["engines"]["fake"]["done"] == 3
    assert doc["meta"]["funnel"] == {"input": 4, "prepared": 4, "prep_failed": 0} and "cpu_count" in doc["meta"]["host"]
    assert doc["meta"]["commands"]["fake"][0] == sys.executable
    assert doc["meta"]["seeds"]["fake"] == {"value": None, "source": "engine_has_no_seed_parameter"}
    result_events = [e for e in events if e["type"] == "result"]
    assert {e["status"] for e in result_events} == {"done", "failed"} and all("flex" in e for e in result_events)
    assert [e for e in events if e["type"] == "prep.ligand"][0]["ok"] is True
    assert next(e for e in events if e["type"] == "prep.finished")["by_reason"] == {}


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
        threading.Timer(0.5, c.stop).start()
        t0 = time.time()
        assert c.run() == "stopped" and time.time() - t0 < 10
        assert store.get_run(rid)["status"] == "stopped"
        assert "run.stopping" in types(events) and events[-1]["status"] == "stopped"
        assert store.get_run(rid)["meta"]["stopped_batch"]["discarded"] == 1
    finally:
        REGISTRY.pop("slow")


def test_campaign_pause_is_recorded_and_resume_continues(tmp_path):
    class Slowish(FakeEngine):
        id = "slowish"
        def build_command(self, job, executable):
            return [str(executable), "-c", "import time; time.sleep(0.4); print('SCORE -1')"]
    register(Slowish())
    try:
        store, rid, c, events = make(tmp_path, [Ligand(f"l{i}") for i in range(3)], [EngineRun("slowish")])
        threading.Timer(0.1, c.pause).start()
        worker = threading.Thread(target=c.run)
        worker.start()
        deadline = time.time() + 5
        while time.time() < deadline and not store.get_run(rid)["paused"]:
            time.sleep(0.05)
        assert store.get_run(rid)["paused"] is True and c.paused              # queryable, not inferred from events
        assert "run.pausing" in types(events) and "run.paused" in types(events)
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
        assert Seeded.seen == [seeds["seeded"]["value"]]                   # the engine ran with the recorded seed
        started = next(e for e in events if e["type"] == "engine.started" and e["engine"] == "seeded")
        assert started["seed"] == seeds["seeded"]
        store2, rid2, c2, _ = make(tmp_path / "b", [Ligand("l1")], [EngineRun("seeded", {"seed": 11})])
        c2.run()
        assert store2.get_run(rid2)["meta"]["seeds"]["seeded"] == {"value": 11, "source": "given"}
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
        assert [e["done"] for e in progress] == [1, 2, 3, 4, 5, 6] and all(e["batch"] == 0 for e in progress)
        assert events[-1]["counts"] == {"done": 6, "failed": 0}
        # stop in the middle of a batch: molecules whose output exists are kept, the rest will be redone
        Progressive.delay = 0.3
        store2, rid2, c2, events2 = make(tmp_path / "s", [Ligand(f"m{i}") for i in range(6)], [EngineRun("progressive")])
        threading.Timer(0.8, c2.stop).start()
        assert c2.run() == "stopped"
        kept = store2.counts(rid2)["done"]
        assert 1 <= kept <= 4
        sb = store2.get_run(rid2)["meta"]["stopped_batch"]
        assert sb == {"engine": "progressive", "batch": 0, "kept": kept, "discarded": 6 - kept}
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
