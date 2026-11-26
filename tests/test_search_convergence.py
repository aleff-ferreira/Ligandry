"""A search that stopped at a limit is never reported as a clean result.

AutoDock-GPU's ligand-based budget (about 245,000 evaluations for a molecule of 3 to 6 free bonds) ended all 594 searches of the
MMP-1 audit before AutoStop's convergence test was met, and the screen still read "No problems." The finished line, the report
and the summary now count them, and "Max accuracy" for small molecules runs to AutoStop.
"""

from pathlib import Path

from ligandry.dlg import ended_at_limit
from ligandry.engines import Ligand, Result
from ligandry.engines.autodock_gpu import AutoDockGPU
from ligandry.engines.base import BatchSpec
from ligandry.plan import presets as plan_presets
from ligandry.report import _convergence_note
from ligandry.results import ResultsTable, search_census as table_census, summary
from ligandry.runner import Campaign, EngineRun, search_census
from ligandry.runstore import RunStore

CAP = {"reason": "evaluation_cap", "text": "evaluation limit reached, not converged", "evals_performed": 254_000, "evals_set": 244_898}
AUTOSTOP = {"reason": "autostop", "text": "stopped by AutoStop (the engine's own convergence test)", "evals_performed": 580_000, "evals_set": 2_500_000}


def row(status, stop):
    return {"status": status, "meta": {"stop": stop} if stop is not None else {}}


def test_the_engines_own_words_decide_what_counts_as_a_limit():
    assert ended_at_limit(CAP) is True and ended_at_limit({"reason": "generation_cap"}) is True
    assert ended_at_limit(AUTOSTOP) is False
    assert ended_at_limit({"reason": "unknown"}) is None and ended_at_limit(None) is None and ended_at_limit("autostop") is None


def test_only_finished_searches_the_engine_explained_are_counted():
    rows = [row("done", CAP), row("done", CAP), row("done", AUTOSTOP), row("failed", CAP), row("done", None), row("done", {"reason": "unknown"})]
    assert search_census(rows) == (3, 2)
    assert search_census([row("done", None)]) == (0, 0)                      # an engine that says nothing is never called converged


def finished_campaign(tmp_path, stops, db="db.sqlite"):
    store = RunStore(tmp_path / db)
    rid = store.create_run("t", {"engines": ["autodock-gpu"]})
    for i, stop in enumerate(stops):
        details = {"stop": stop} if stop is not None else {}
        store.save_result(rid, Result(f"m{i}", "autodock-gpu", score=-7.0 - i / 10, extras={"_details": details}))
    campaign = Campaign(store, rid, tmp_path / "rec.pdbqt", [Ligand(f"m{i}") for i in range(len(stops))], [EngineRun("autodock-gpu")],
                        tmp_path, tmp_path / "work")
    return store, rid, campaign


def test_the_finished_line_does_not_say_no_problems_over_searches_that_hit_the_limit(tmp_path):
    store, rid, campaign = finished_campaign(tmp_path, [CAP, CAP, AUTOSTOP])
    line = campaign.summary("done", store.counts(rid))
    assert line.startswith("Finished: 3 of 3 molecules docked by AutoDock-GPU. No failures. 2 of 3 searches ended at the search limit")
    assert "No problems" not in line and "larger search budget" in line
    store.close()


def test_the_finished_line_is_unchanged_when_every_search_converged_or_the_engine_says_nothing(tmp_path):
    store, rid, campaign = finished_campaign(tmp_path, [AUTOSTOP, AUTOSTOP])
    assert campaign.summary("done", store.counts(rid)) == "Finished: 2 of 2 molecules docked by AutoDock-GPU. No problems."
    store.close()
    store, rid, campaign = finished_campaign(tmp_path, [None, None], db="silent.sqlite")
    assert campaign.summary("done", store.counts(rid)).endswith("No problems.")
    store.close()


def test_a_single_unconverged_search_is_singular_and_failures_are_still_counted(tmp_path):
    store, rid, campaign = finished_campaign(tmp_path, [CAP])
    assert "1 of 1 search ended at the search limit" in campaign.summary("done", store.counts(rid))
    store.save_result(rid, Result("bad", "autodock-gpu", error="boom"))
    line = campaign.summary("done", store.counts(rid))
    assert "1 has problems." in line and "No failures" not in line and "1 of 1 search ended" in line
    store.close()


def table(stops):
    run = {"id": "r", "status": "done", "meta": {}, "config": {"engines": ["autodock-gpu"]}}
    results = [{"ligand": f"m{i}", "engine": "autodock-gpu", "status": "done", "score": -7.0 - i / 10,
                "meta": {"stop": stop} if stop is not None else {}} for i, stop in enumerate(stops)]
    return ResultsTable(run, results, (), {})


def test_the_summary_and_the_report_carry_the_same_census():
    t = table([CAP, CAP, AUTOSTOP])
    assert table_census(t) == {"autodock-gpu": {"searched": 3, "not_converged": 2}}
    assert summary(t)["search"] == {"autodock-gpu": {"searched": 3, "not_converged": 2}}
    note = _convergence_note(table_census(t))
    assert "2 of 3 searches ended at the search limit" in note and 'class="warn"' in note
    assert "all 3 searches ended at the engine's convergence test" in _convergence_note(table_census(table([AUTOSTOP] * 3)))
    assert summary(table([None, None]))["search"] == {} and _convergence_note({}) == ""


def test_max_accuracy_for_small_molecules_runs_to_autostop_and_the_others_keep_the_budget():
    small = plan_presets.effective_params("autodock-gpu", "max_accuracy", {}, 173, [3, 5, 6])[0]
    assert small["heuristics"] is False and small["nev"] == 2_500_000 and small["nrun"] == 100 and small["stopstd"] == 0.05
    mid, buckets = plan_presets.effective_params("autodock-gpu", "max_accuracy", {}, 173, [10, 12])
    assert "heuristics" not in mid and mid["heurmax"] == 50_000_000
    assert buckets[0]["params"]["heuristics"] is False and "heuristics" not in buckets[1]["params"]
    assert "heuristics" not in plan_presets.effective_params("autodock-gpu", "balanced", {}, 173, [3, 5, 6])[0]
    assert plan_presets.effective_params("autodock-gpu", "max_accuracy", {"heuristics": True}, 173, [3])[0]["heuristics"] is True   # the person can still override


def test_both_preset_tables_agree_on_the_converged_bucket():
    from ligandry.engines import presets as engine_presets

    ad = next(p for p in engine_presets.PRESETS["autodock-gpu"] if p.id == "max_accuracy")
    assert ad.buckets[0].values == plan_presets.ADG_BUCKETS["max_accuracy"][0][1]


def test_the_converged_command_is_what_the_audit_ran(tmp_path):
    params = plan_presets.effective_params("autodock-gpu", "max_accuracy", {"seed": 173}, 173, [3, 5, 6])[0]
    cmd = AutoDockGPU().build_batch_command(BatchSpec(Path("rec.pdbqt"), [Ligand("a", path=tmp_path / "a.pdbqt")], tmp_path, params=params),
                                            Path("autodock_gpu"))
    pairs = {cmd[i]: cmd[i + 1] for i, token in enumerate(cmd[:-1]) if token.startswith("--")}
    assert pairs["--heuristics"] == "0" and pairs["--nev"] == "2500000" and pairs["--autostop"] == "1"
    assert pairs["--nrun"] == "100" and pairs["--stopstd"] == "0.05" and pairs["--seed"] == "173"
