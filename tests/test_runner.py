import sys
import threading
import time
from pathlib import Path

import pytest

from ligandry.backends import CancelledError, LocalBackend, SSHBackend
from ligandry.consensus import Term, combine
from ligandry.engines import (REGISTRY, BatchEngine, BatchSpec, Engine, EngineStatus, JobSpec, Ligand,
                              Result, register)
from ligandry.runner import Campaign, EngineRun, sanitize_ligand_names
from ligandry.runstore import RunStore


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
    s.save_result(rid, Result("A", "e", score=-5.0, extras={"cnn": 0.5}))
    s.save_result(rid, Result("B", "e", error="boom"))
    assert s.done_pairs(rid) == {("A", "e")}
    assert s.score_table(rid) == {"A": {"e.score": -5.0, "e.cnn": 0.5}, "B": {"e.score": None}}
    s.save_result(rid, Result("B", "e", score=-6.0))              # retry overwrites the failure
    assert s.done_pairs(rid) == {("A", "e"), ("B", "e")}
    assert s.get_run(rid)["config"] == {"x": 1}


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


def test_campaign_runs_failures_do_not_stop_run(tmp_path):
    ligs = [Ligand("l1"), Ligand("l2"), Ligand("bad"), Ligand("l4 x")]
    store, rid, c, events = make(tmp_path, ligs, [EngineRun("fake", workers=3)])
    assert c.run() == "done"
    res = {r["ligand"]: r for r in store.results(rid)}
    assert res["l1"]["score"] == -1.0 and res["l4 x"]["score"] == -4.0   # original name preserved
    assert res["bad"]["status"] == "failed" and "exit 7" in res["bad"]["error"]
    assert store.get_run(rid)["status"] == "done"
    assert [e["type"] for e in events][0] == "run_started" and events[-1]["type"] == "run_finished"
    assert max(e["done"] for e in events if e["type"] == "progress") == 4


def test_campaign_resume_skips_completed_work(tmp_path):
    ligs = [Ligand("l1"), Ligand("l2")]
    store, rid, c, _ = make(tmp_path, ligs, [EngineRun("fake")])
    store.save_result(rid, Result("l1", "fake", score=-99.0))            # pre-existing result
    c.run()
    res = {r["ligand"]: r["score"] for r in store.results(rid)}
    assert res == {"l1": -99.0, "l2": -2.0}                              # l1 not recomputed


def test_campaign_batch_engine_chunks_and_consensus(tmp_path):
    ligs = [Ligand(f"l{i}") for i in range(5)]
    store, rid, c, _ = make(tmp_path, ligs, [EngineRun("fakebatch", batch_size=2), EngineRun("fake")])
    c.run()
    assert FakeBatch.calls == 3                                          # 5 ligands in chunks of 2
    table = store.score_table(rid)
    ranked = combine(table, [Term("fake.score", 0.5), Term("fakebatch.lddt", 0.5, higher_better=True)])
    assert len(ranked) == 5 and ranked[0]["ligand"] == "l4"              # most negative fake score wins


def test_campaign_missing_engine_executable_marks_failed(tmp_path):
    class NoExe(FakeEngine):
        id = "noexe"
        def detect(self, prefix):
            return EngineStatus(False)
    register(NoExe())
    try:
        store, rid, c, _ = make(tmp_path, [Ligand("l1")], [EngineRun("noexe")])
        c.run()
        assert store.results(rid)[0]["error"] == "engine not installed"
    finally:
        REGISTRY.pop("noexe")


def test_campaign_stop(tmp_path):
    class Slow(FakeEngine):
        id = "slow"
        def build_command(self, job, executable):
            return [str(executable), "-c", "import time; time.sleep(30)"]
    register(Slow())
    try:
        store, rid, c, _ = make(tmp_path, [Ligand(f"l{i}") for i in range(4)], [EngineRun("slow", workers=2)])
        threading.Timer(0.5, c.stop).start()
        t0 = time.time()
        assert c.run() == "stopped" and time.time() - t0 < 10
        assert store.get_run(rid)["status"] == "stopped"
    finally:
        REGISTRY.pop("slow")
