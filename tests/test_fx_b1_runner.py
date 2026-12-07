"""Cluster B1 regression tests for the campaign runner: batches that die (F017, F083), stopped multi-seed screens (F003)
and the cost of bookkeeping (F008)."""

from __future__ import annotations

import pytest

from ligandry.engines import REGISTRY, Result, register
from ligandry.engines.base import Ligand
from ligandry.runner import Campaign, EngineRun
from test_runner import FakeBatch, Gated, make, run_in_thread, types, wait_until


def _dying_command(batch, executable, finished, rc):
    """A process that writes `<name>.done` for the first `finished` molecules of the batch and then exits with `rc`."""
    names = [l.name for l in batch.ligands][:finished]
    code = ("import sys\n"
            f"for name in {names!r}:\n"
            f"    open({str(batch.workdir)!r} + '/' + name + '.done', 'w').write('complete')\n"
            f"sys.exit({rc})")
    return [str(executable), "-c", code]


class DyingBatch(FakeBatch):
    """Can say which molecules it finished (as AutoDock-GPU can: `parse_partial`)."""
    id, name, component = "dyingbatch", "DyingBatch", "dyingbatch"
    finished, rc = 0, 1

    def build_batch_command(self, batch, executable):
        return _dying_command(batch, executable, DyingBatch.finished, DyingBatch.rc)

    def parse_partial(self, batch, log=None):
        return [Result(l.name, self.id, score=-6.0) for l in batch.ligands if (batch.workdir / f"{l.name}.done").exists()]


class DyingPlain(FakeBatch):
    """Cannot say what it finished: no `parse_partial`."""
    id, name, component = "dyingplain", "DyingPlain", "dyingplain"

    def build_batch_command(self, batch, executable):
        return _dying_command(batch, executable, 0, 1)


class Refusing(FakeBatch):
    """Exits 0 at once and refuses every molecule."""
    id, name, component = "refusingbatch", "RefusingBatch", "refusingbatch"

    def parse_batch(self, batch, stdout):
        return [Result(l.name, self.id, error="refused") for l in batch.ligands]


@pytest.fixture(autouse=True)
def engines():
    for engine in (DyingBatch(), DyingPlain(), Refusing(), FakeBatch()):
        register(engine)
    DyingBatch.finished, DyingBatch.rc = 0, 1
    yield
    for engine_id in ("dyingbatch", "dyingplain", "refusingbatch", "fakebatch"):
        REGISTRY.pop(engine_id, None)


def ligands(n):
    return [Ligand(f"m{i}") for i in range(n)]


# ---- F083: a batch whose process dies keeps the molecules the engine had finished ---------------------------------------------
def test_a_batch_that_exits_non_zero_keeps_the_molecules_it_finished_and_fails_the_rest(tmp_path):
    DyingBatch.finished = 3
    store, rid, c, events = make(tmp_path, ligands(5), [EngineRun("dyingbatch", batch_size=5)])
    c.run()
    rows = {r["ligand"]: r for r in store.results(rid)}
    assert [rows[f"m{i}"]["status"] for i in range(5)] == ["done", "done", "done", "failed", "failed"]
    assert rows["m3"]["code"] == "ENGINE_EXIT" and "exit 1" in rows["m3"]["error"]
    assert rows["m0"]["score"] == -6.0 and rows["m0"]["batch"] == 0
    assert [e["status"] for e in events if e["type"] == "result"].count("done") == 3
    assert store.settled_pairs(rid) == {("m0", "dyingbatch"), ("m1", "dyingbatch"), ("m2", "dyingbatch")}     # only the failures are redone


def test_a_batch_that_times_out_keeps_what_was_finished_too(tmp_path):
    DyingBatch.finished, DyingBatch.rc = 2, 124                                # the code the backend answers for a timeout
    store, rid, c, _events = make(tmp_path, ligands(4), [EngineRun("dyingbatch", batch_size=4)])
    c.run()
    assert sorted(r["ligand"] for r in store.results(rid, statuses=["done"])) == ["m0", "m1"]
    assert {r["ligand"]: r["code"] for r in store.results(rid, statuses=["failed"])} == {"m2": "ENGINE_EXIT", "m3": "ENGINE_EXIT"}


def test_an_engine_that_cannot_say_what_it_finished_fails_the_whole_batch_as_before(tmp_path):
    store, rid, c, _events = make(tmp_path, ligands(4), [EngineRun("dyingplain", batch_size=4)])
    c.run()
    assert store.counts(rid) == {"done": 0, "failed": 4, "skipped": 0}


# ---- F017: a batch that failed teaches the planner nothing ---------------------------------------------------------------------
def test_batches_that_die_do_not_make_the_next_batch_huge(tmp_path):
    store, rid, c, _events = make(tmp_path, ligands(40), [EngineRun("dyingplain")])         # adaptive sizes: a pilot of 10
    c.run()
    assert sorted({r["batch"] for r in store.results(rid)}) == [0, 1, 2, 3]               # 4 batches of 10, not 10 and then 30


def test_batches_where_the_engine_refused_every_molecule_do_not_set_the_rate_either(tmp_path):
    store, rid, c, _events = make(tmp_path, ligands(40), [EngineRun("refusingbatch")])
    c.run()
    assert sorted({r["batch"] for r in store.results(rid)}) == [0, 1, 2, 3]


def test_batches_that_worked_still_grow_the_next_batch(tmp_path):
    store, rid, c, _events = make(tmp_path, ligands(40), [EngineRun("fakebatch")])
    c.run()
    batches = [r["batch"] for r in store.results(rid)]
    assert batches.count(0) == 10 and batches.count(1) == 30                      # a pilot of 10, then the rest in one batch


# ---- F005, F209: how long a screen worked, measured by Ligandry with a monotonic clock ---------------------------------------------
class Clock:
    """A monotonic clock the test moves by hand."""

    def __init__(self, t):
        self.t = float(t)

    def __call__(self):
        return self.t


@pytest.fixture
def gated(tmp_path):
    register(Gated())
    Gated.gates = tmp_path / "gates"
    Gated.gates.mkdir()
    yield Gated.gates
    REGISTRY.pop("gated", None)


def _again(store, rid, tmp_path, ligs, **kw):
    events = []
    camp = Campaign(store, rid, tmp_path / "rec.pdb", ligs, [EngineRun("gated")], tmp_path, tmp_path / "work", on_event=events.append, **kw)
    return camp, events


def test_active_time_leaves_out_a_pause_and_does_not_follow_the_wall_clock(tmp_path, gated):
    store, rid, c, events = make(tmp_path, ligands(2), [EngineRun("gated")])
    clock = Clock(100.0)
    c._clock = clock
    thread, status = run_in_thread(c)
    wait_until("a molecule in flight", lambda: c.discarding() is not None)
    clock.t = 110.0                                                            # ten seconds of work so far
    c.pause()
    (gated / "m0").touch()
    wait_until("the pause to be reached", lambda: store.get_run(rid)["paused"] and "run.paused" in types(events))
    clock.t = 170.0                                                            # a minute paused
    assert c.active_seconds() == 10.0                                          # a paused screen does not run on
    c.resume()
    clock.t = 175.0
    (gated / "m1").touch()
    thread.join(timeout=10)
    assert status == ["done"]
    assert store.get_run(rid)["meta"]["active_s"] == 15.0                      # 75 s on the clock, 60 of them paused
    wall = store.get_run(rid)
    assert wall["finished"] - wall["started"] < 30                             # the wall clock saw a short run; the figure is not its difference


def test_a_continued_screen_adds_its_new_work_to_the_old_and_not_the_downtime(tmp_path, gated):
    ligs = ligands(2)
    store, rid, c, events = make(tmp_path, ligs, [EngineRun("gated")])
    (gated / "m0").touch()
    (gated / "m1").touch()
    c._clock = Clock(100.0)
    assert c.run() == "done"
    assert store.get_run(rid)["meta"]["active_s"] == 0.0
    store.update_meta(rid, active_s=15.0)                                      # what the first session measured
    second, _events = _again(store, rid, tmp_path, ligs)
    second._clock = Clock(900000.0)                                            # two days later
    assert second.run() == "done"
    assert store.get_run(rid)["meta"]["active_s"] == 15.0                      # nothing new was docked: no new work, and no downtime
    assert store.get_run(rid)["finished"] > store.get_run(rid)["started"]


def test_a_screen_from_before_active_time_was_measured_starts_from_its_own_timestamps(tmp_path, gated):
    ligs = ligands(1)
    store, rid, c, _events = make(tmp_path, ligs, [EngineRun("gated")])
    (gated / "m0").touch()
    store.set_status(rid, "running", when=1000.0)
    store.set_status(rid, "stopped", when=1100.0)                              # a first session of 100 s, before `active_s` existed
    second, _ = _again(store, rid, tmp_path, ligs)
    second._clock = Clock(5.0)
    assert second.run() == "done"
    assert store.get_run(rid)["meta"]["active_s"] == 100.0


def test_active_time_is_live_while_the_campaign_runs_and_stored_when_it_ends(tmp_path, gated):
    store, rid, c, events = make(tmp_path, ligands(1), [EngineRun("gated")])
    clock = Clock(50.0)
    c._clock = clock
    thread, status = run_in_thread(c)
    wait_until("a molecule in flight", lambda: c.discarding() is not None)
    clock.t = 62.5
    assert c.active_seconds() == 12.5
    (gated / "m0").touch()
    thread.join(timeout=10)
    assert store.get_run(rid)["meta"]["active_s"] == 12.5
