"""Cluster B1 regression tests: replicate statistics (F016, F003)."""

from __future__ import annotations

from pathlib import Path

import pytest

from ligandry.backends import CancelledError
from ligandry.engines import REGISTRY, register
from ligandry.engines.base import Ligand, Result
from ligandry.replicates import aggregate_runs, score_stats
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore
from test_replicates import _SDF_TEMPLATE, _SeedFakeEngine


# ---- F003: a stopped multi-seed screen saves only the molecules that ran every planned seed --------------------------------------
class _StopsAt:
    """A backend that presses Stop (and cancels the process in flight) at the n-th engine call; every other call succeeds."""
    local = True

    def __init__(self, stop_at=None):
        self.stop_at, self.calls, self.campaign = stop_at, 0, None

    def run(self, cmd, cwd, env, log, cancel, timeout):
        self.calls += 1
        if self.stop_at is not None and self.calls == self.stop_at:
            self.campaign.stop()
            raise CancelledError("cancelled")
        return 0


@pytest.fixture
def seed_screen(tmp_path):
    register(_SeedFakeEngine())
    store = RunStore(tmp_path / "db.sqlite")
    rec = tmp_path / "rec.pdb"
    rec.write_text("ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\nEND\n")
    ligands, audits = [], {}
    for name in ("a", "b", "c"):
        path = tmp_path / f"{name}.sdf"
        path.write_text(_SDF_TEMPLATE.format(name=name, x1=1.0, x2=2.4))
        ligands.append(Ligand(name, smiles="CO", files={"sdf": path}))
        audits[name] = {"free_bonds": 0, "frozen_bonds": 0, "flags": []}
    run_id = store.create_run("ms", {"engines": [{"engine_id": "seedfake_test"}]})

    def campaign(backend):
        camp = Campaign(store, run_id, rec, ligands, [EngineRun("seedfake_test", seeds=[10, 11, 12])], prefix=tmp_path,
                        workdir=tmp_path / "work", backend=backend, audits=audits)
        backend.campaign = camp
        return camp

    yield store, run_id, campaign
    REGISTRY.pop("seedfake_test", None)
    store.close()


def test_a_stop_in_the_second_seed_saves_no_molecule_as_replicated(seed_screen):
    store, run_id, campaign = seed_screen
    backend = _StopsAt(stop_at=5)                       # seed 10: calls 1-3; seed 11: a (4), then b (5) is in flight when Stop is pressed
    assert campaign(backend).run() == "stopped"
    assert store.results(run_id) == []                  # no molecule ran all three seeds: none is stored as done with seeds [10, 11, 12]
    assert store.settled_pairs(run_id) == set()         # so Continue docks every one of them again
    run = store.get_run(run_id)
    assert "by_ligand" not in (run["meta"].get("replicates") or {}).get("seedfake_test", {}) or not run["meta"]["replicates"]["seedfake_test"]["by_ligand"]
    assert run["meta"]["stopped_batch"]["discarded"] == 3 and run["meta"]["stopped_batch"]["kept"] == 0
    assert run["meta"]["stopped_batch"]["seeds_planned"] == 3
    assert "3 of 3 molecules docked" not in run["meta"]["summary"] and "0 of 3 molecules docked" in run["meta"]["summary"]
    assert "had not run all 3 seeds" in run["meta"]["engines"]["seedfake_test"]["message"]


def test_a_stop_in_the_last_seed_keeps_the_molecules_that_had_run_all_of_them_and_continue_does_the_rest(seed_screen):
    store, run_id, campaign = seed_screen
    backend = _StopsAt(stop_at=9)                       # seeds 10 and 11 ran for a, b and c; in seed 12 a (7) and b (8) finish, c (9) is cancelled
    assert campaign(backend).run() == "stopped"
    rows = {r["ligand"]: r for r in store.results(run_id)}
    assert sorted(rows) == ["a", "b"] and all(r["status"] == "done" for r in rows.values())
    for row in rows.values():
        assert row["meta"]["seeds"] == [10, 11, 12] and row["meta"]["replicate_stats"]["n_seeds"] == 3
        assert [s["seed"] for s in row["meta"]["replicate_seeds"]] == [10, 11, 12]
    assert store.settled_pairs(run_id) == {("a", "seedfake_test"), ("b", "seedfake_test")}
    summary = store.get_run(run_id)["meta"]["summary"]
    assert "2 of 3 molecules docked" in summary
    sb = store.get_run(run_id)["meta"]["stopped_batch"]
    assert (sb["kept"], sb["discarded"]) == (2, 1)

    again = _StopsAt()                                  # Continue: only c is docked, with all three seeds
    assert campaign(again).run() == "done"
    assert again.calls == 3
    rows = {r["ligand"]: r for r in store.results(run_id)}
    assert sorted(rows) == ["a", "b", "c"] and rows["c"]["meta"]["replicate_stats"]["n_seeds"] == 3
    assert store.counts(run_id) == {"done": 3, "failed": 0, "skipped": 0}


# ---- F016: seeds whose engine said nothing about convergence are not counted as converged -----------------------------------
def test_score_stats_does_not_call_unexplained_searches_converged():
    silent = score_stats([{"seed": 1, "score": -7.0, "status": "done", "stop": None, "valid": True},
                          {"seed": 2, "score": -7.2, "status": "done", "stop": {"reason": "unknown"}, "valid": True}])
    assert silent["n_seeds"] == 2 and silent["n_converged"] == 0 and silent["n_convergence_unknown"] == 2
    assert silent["convergence_rate"] is None                                        # never measured: no rate, not 100 %
    explained = score_stats([{"seed": 1, "score": -7.0, "status": "done", "stop": {"reason": "autostop"}, "valid": True},
                             {"seed": 2, "score": -7.2, "status": "done", "stop": {"reason": "evaluation_cap"}, "valid": True},
                             {"seed": 3, "score": -7.1, "status": "done", "stop": None, "valid": True}])
    assert explained["n_converged"] == 1 and explained["n_convergence_unknown"] == 1
    assert explained["convergence_rate"] == round(1 / 3, 4)


def test_score_stats_divides_by_the_seeds_that_were_planned_not_only_those_that_ran():
    stats = score_stats([{"seed": 1, "score": -7.0, "status": "done", "stop": {"reason": "autostop"}, "valid": True}], planned=3)
    assert stats["n_seeds"] == 1 and stats["n_planned"] == 3 and stats["n_succeeded"] == 1 and stats["n_converged"] == 1
    assert stats["convergence_rate"] == round(1 / 3, 4)                              # one of the three seeds that were asked for
    assert score_stats([{"seed": 1, "score": -7.0, "status": "done", "stop": {"reason": "autostop"}, "valid": True}])["n_planned"] == 1


def test_aggregate_runs_counts_a_seed_that_never_reached_a_molecule_as_not_converged(tmp_path):
    st = RunStore(tmp_path / "db.sqlite")
    done = {"seeds": [1], "stop": {"reason": "autostop"}}
    first, second, third = (st.create_run(f"seed {i}", {}) for i in (1, 2, 3))
    for rid in (first, second):
        st.save_result(rid, Result("lig", "adg", score=-8.0, extras={"_details": done}))
    st.save_result(third, Result("other", "adg", score=-8.0, extras={"_details": done}))     # the third seed never reached `lig`
    agg = aggregate_runs(st, [first, second, third], engine="adg")
    lig = next(r for r in agg["per_ligand"] if r["ligand"] == "lig")
    assert lig["n_seeds"] == 2 and lig["n_planned"] == 3 and lig["convergence_rate"] == round(2 / 3, 4)
