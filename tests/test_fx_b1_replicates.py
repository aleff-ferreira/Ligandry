"""Cluster B1 regression tests: replicate statistics (F016, F003)."""

from __future__ import annotations

from ligandry.engines.base import Result
from ligandry.replicates import aggregate_runs, score_stats
from ligandry.runstore import RunStore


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
