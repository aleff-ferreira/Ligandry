"""The engine setting rules are evaluated by the planner (cluster B5: F076).

`ligandry.engines.rules` implements what the contract says the server enforces in `POST /api/plan` (ADG-LS-HEUR, GN-CNN-INVALID,
GN-FLEX-PAIR, ADG-RUNS-LOW, GN-EXH-BOX, GN-CPU-OVERSUB, B2-LIG-SIZE, VG-BOX), but `EnginePlan.rules` was a literal `[]` and nothing
under plan/ called the rules: a plan whose AutoDock-GPU command the engine refuses for the whole batch (`--lsmet sd` with the
automatic budget on) passed planning with no notice. These tests plan with the real adapters of the engines, installed as stand-ins.
"""

import sys
from pathlib import Path

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, EngineStatus
from ligandry.engines.autodock_gpu import AutoDockGPU
from ligandry.engines.boltz2 import Boltz2
from ligandry.engines.gnina import Gnina
from ligandry.engines.vina_gpu import VinaGPU
from ligandry.plan import plan as plan_module
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan
from test_plan import draft_doc, home, supplied  # noqa: F401  (home is a fixture)

STATUS = EngineStatus(True, version="stand-in 1.0", executable=Path(sys.executable))


def stand_in(cls):
    """The real adapter (its id, its schema, its commands) with an executable that exists."""
    return type(f"Installed{cls.__name__}", (cls,), {"detect": lambda self, prefix: STATUS})()


def engines():
    return {"autodock-gpu": stand_in(AutoDockGPU), "gnina": stand_in(Gnina), "vina-gpu": stand_in(VinaGPU), "boltz2": stand_in(Boltz2)}


def plan_of(home, tmp_path, engine_docs, molecules=None, box=(20.0, 20.0, 20.0), **doc):
    files = supplied(tmp_path, molecules or {"a": 3})
    document = draft_doc(tmp_path, files, ("fakepdbqt",), pocket={"center": [0.0, 0.0, 0.0], "size": list(box)},
                         decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, flexibility={"gnina_input": "pdbqt"}, **doc)
    document["engines"] = engine_docs
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines=engines(),
                      resolve_receptor=lambda target: ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64))
    return compute_plan(Draft(**document), ctx)[0], document


def codes(notices):
    return [n.code for n in notices]


# ---- blockers ------------------------------------------------------------------------------------------------------------
def test_a_refinement_only_search_with_the_automatic_budget_on_stops_the_start(home, tmp_path):
    fine, _ = plan_of(home, tmp_path, [{"id": "autodock-gpu"}])
    assert fine.can_start and fine.engines[0].rules == [] and fine.blockers == []
    plan, document = plan_of(home, tmp_path, [{"id": "autodock-gpu", "params": {"lsmet": "sd"}}])
    assert "--lsmet" in plan.engines[0].command and "--heuristics" in plan.engines[0].command       # the command the engine refuses
    assert codes(plan.blockers) == ["ADG-LS-HEUR"] and not plan.can_start and not plan.valid
    assert plan.start_label.startswith("Start blocked:") and "Refinement-only local search" in plan.start_label
    assert codes(plan.engines[0].rules) == ["ADG-LS-HEUR", "ADG-LS-NOT-DOCKING"]                  # blockers first, then the heads-up
    rule = plan.engines[0].rules[0]
    assert rule.code == "ADG-LS-HEUR" and rule.id == "ADG-LS-HEUR:autodock-gpu" and rule.severity == "blocker"
    assert rule.subject.kind == "engine" and rule.subject.id == "autodock-gpu" and rule.cause.startswith("sd only refines")
    assert plan.engines[0].status == "blocked" and plan.engines[0].reason == rule.title
    # the fix is a patch of the draft, in the place the page applies it, and it clears the blocker
    [fix] = rule.fixes
    assert fix.kind == "apply" and fix.patch == [{"op": "add", "path": "/engines/0/params/heuristics", "value": False},
                                                {"op": "add", "path": "/engines/0/params/nev", "value": 2_500_000}]
    document["engines"][0]["params"].update({"heuristics": False, "nev": 2_500_000})
    fixed = compute_plan(Draft(**document), PlanContext(prefix=home, data_dir=home, wait=True, engines=engines(),
                                                        resolve_receptor=lambda t: ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64)))[0]
    assert fixed.blockers == [] and fixed.can_start and "ADG-LS-NOT-DOCKING" in codes(fixed.notices)     # still said: it is a minimiser


def test_the_fix_of_a_rule_addresses_the_engine_by_its_place_in_the_draft(home, tmp_path):
    plan, _ = plan_of(home, tmp_path, [{"id": "vina-gpu", "use": False}, {"id": "autodock-gpu", "params": {"lsmet": "fire"}}])
    rule = next(n for n in plan.engines[0].rules if n.code == "ADG-LS-HEUR")
    assert plan.engines[0].id == "autodock-gpu" and rule.fixes[0].patch[0]["path"] == "/engines/1/params/heuristics"


def test_gnina_settings_it_would_stop_at(home, tmp_path):
    plan, _ = plan_of(home, tmp_path, [{"id": "gnina", "params": {"cnn_scoring": "metrics_rescore", "flexdist": 4.0}}])
    assert sorted(codes(plan.blockers)) == ["GN-CNN-INVALID", "GN-FLEX-PAIR"] and not plan.can_start
    assert sorted(codes(plan.engines[0].rules)) == ["GN-CNN-INVALID", "GN-FLEX-PAIR"]
    invalid = next(n for n in plan.blockers if n.code == "GN-CNN-INVALID")
    assert "metrics_rescore" in invalid.title and invalid.fixes[0].patch == [
        {"op": "add", "path": "/engines/0/params/cnn_scoring", "value": "rescore"}]
    only_one = next(n for n in plan.blockers if n.code == "GN-FLEX-PAIR")
    assert only_one.fixes[0].kind == "navigate" and only_one.fixes[0].patch is None


def test_vina_gpu_over_its_box_limit_is_a_blocker_with_the_boxs_own_fix(home, tmp_path):
    plan, _ = plan_of(home, tmp_path, [{"id": "vina-gpu"}], box=(120.0, 20.0, 20.0))
    assert "VG-BOX" in codes(plan.blockers) and not plan.can_start
    box_rule = next(n for n in plan.engines[0].rules if n.code == "VG-BOX")
    assert box_rule.fixes[0].kind == "navigate" and box_rule.fixes[0].to == "pocket"
    assert "VG-BOX" not in codes(plan_of(home, tmp_path, [{"id": "vina-gpu"}], box=(60.0, 20.0, 20.0))[0].blockers)


# ---- heads-ups -------------------------------------------------------------------------------------------------------------
def test_few_runs_for_flexible_molecules_is_a_heads_up_in_the_engine_and_in_the_plan(home, tmp_path):
    plan, _ = plan_of(home, tmp_path, [{"id": "autodock-gpu", "params": {"nrun": 5}}], molecules={"a": 12, "b": 3})
    assert plan.can_start and plan.blockers == []                                      # a heads-up does not stop the start
    [rule] = plan.engines[0].rules
    assert rule.code == "ADG-RUNS-LOW" and rule.severity == "heads_up" and rule.group == "ADG-RUNS-LOW"
    assert "1 molecule has 10 or more free bonds" in rule.cause and "at 5 runs" in rule.cause       # one molecule is "1 molecule has", not "1 molecules have"
    assert rule.fixes[0].patch == [{"op": "add", "path": "/engines/0/params/nrun", "value": 50}]
    assert "ADG-RUNS-LOW" in codes(plan.notices)
    for params, molecules in (({"nrun": 50}, {"a": 12, "b": 3}), ({"nrun": 5}, {"b": 3})):
        quiet, _ = plan_of(home, tmp_path, [{"id": "autodock-gpu", "params": params}], molecules=molecules)
        assert "ADG-RUNS-LOW" not in codes(quiet.notices) and quiet.engines[0].rules == []


def test_more_processor_threads_than_the_computer_has(home, tmp_path, monkeypatch):
    monkeypatch.setattr(plan_module.os, "cpu_count", lambda: 8)
    plan, _ = plan_of(home, tmp_path, [{"id": "gnina", "workers": 4, "params": {"cpu": 4}}])
    rule = next(n for n in plan.engines[0].rules if n.code == "GN-CPU-OVERSUB")
    assert rule.severity == "heads_up" and "4 GNINA processes with 4 threads each would share 8 cores" in rule.cause
    assert rule.fixes[0].patch == [{"op": "add", "path": "/engines/0/params/cpu", "value": 2}]
    monkeypatch.setattr(plan_module.os, "cpu_count", lambda: None)                   # a host that does not say: the rule stays silent
    assert "GN-CPU-OVERSUB" not in codes(plan_of(home, tmp_path, [{"id": "gnina", "workers": 4, "params": {"cpu": 4}}])[0].notices)


def test_a_large_box_with_low_exhaustiveness(home, tmp_path):
    plan, _ = plan_of(home, tmp_path, [{"id": "gnina", "params": {"exhaustiveness": 4}}], box=(40.0, 40.0, 40.0))
    rule = next(n for n in plan.engines[0].rules if n.code == "GN-EXH-BOX")
    assert rule.fixes[0].patch == [{"op": "add", "path": "/engines/0/params/exhaustiveness", "value": 16}]


def test_boltz_affinity_size_rule_reads_the_audited_heavy_atoms(home, tmp_path, monkeypatch):
    """The audit's `heavy_atoms` (hydrogens removed) is what Boltz counts against its limit of 128 and its 56 of training (F082)."""
    real = plan_module.cached_audits

    def with_heavy_atoms(*args, **kwargs):
        return {name: {**doc, "counts": {**doc["counts"], "heavy_atoms": 130 if name == "a" else 60}} for name, doc in real(*args, **kwargs).items()}

    monkeypatch.setattr(plan_module, "cached_audits", with_heavy_atoms)
    plan, _ = plan_of(home, tmp_path, [{"id": "autodock-gpu"}, {"id": "boltz2", "params": {"msa": "empty"}}], molecules={"a": 3, "b": 3})
    boltz = next(e for e in plan.engines if e.id == "boltz2")
    [rule] = [n for n in boltz.rules if n.code == "B2-LIG-SIZE"]
    assert rule.severity == "blocker" and "128 heavy atoms" in rule.title and "B2-LIG-SIZE" in codes(plan.blockers)
    assert not plan.can_start
    plan, _ = plan_of(home, tmp_path, [{"id": "autodock-gpu"}, {"id": "boltz2", "params": {"msa": "empty", "predict_affinity": False}}],
                      molecules={"a": 3, "b": 3})
    assert "B2-LIG-SIZE" not in codes(plan.blockers) and "B2-LIG-SIZE" not in codes(plan.notices)


# ---- what is not the plan's -------------------------------------------------------------------------------------------------
def test_the_notices_that_hold_whatever_the_settings_are_stay_the_cards(home, tmp_path):
    plan, _ = plan_of(home, tmp_path, [{"id": "autodock-gpu", "params": {"nrun": 5}}, {"id": "gnina"}], molecules={"a": 12})
    assert codes(plan.notices).count("X-REC-RIGID") == 1                                # the plan's own, once
    for engine in plan.engines:
        assert not {"X-REC-RIGID", "GN-RANK"} & set(codes(engine.rules))


def test_a_value_a_rule_cannot_read_does_not_break_the_plan(home, tmp_path):
    """`int('high')` and a list used as a dictionary key raise inside a rule: the rule says nothing (the parameter check reports it)."""
    plan, _ = plan_of(home, tmp_path, [{"id": "gnina", "workers": 2, "params": {"exhaustiveness": "high", "cnn_scoring": ["x"], "cpu": "many"}}])
    assert plan.engines[0].params["exhaustiveness"] == "high"                            # still the person's value; the planner did not crash
    assert not {"GN-EXH-BOX", "GN-CNN-SLOW", "GN-CPU-OVERSUB"} & set(codes(plan.engines[0].rules))


# ---- the start is refused ---------------------------------------------------------------------------------------------------
def test_a_plan_with_a_rule_blocker_cannot_be_started_through_the_api(home, tmp_path, monkeypatch):
    for engine_id, engine in engines().items():
        monkeypatch.setitem(REGISTRY, engine_id, engine)
    client = make_client(app)
    files = supplied(tmp_path, {"a": 3})
    document = draft_doc(tmp_path, files, ("fakepdbqt",), pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]},
                         decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    document["engines"] = [{"id": "autodock-gpu", "params": {"lsmet": "sd"}}]
    r = client.post("/api/plan", json={"draft": document, "wait": True})
    assert r.status_code == 200, r.text
    body = r.json()
    assert [b["code"] for b in body["blockers"]] == ["ADG-LS-HEUR"] and body["can_start"] is False
    assert [n["code"] for n in body["engines"][0]["rules"]] == ["ADG-LS-HEUR", "ADG-LS-NOT-DOCKING"]
    started = client.post("/api/runs", json={"plan_id": body["plan_id"]})
    assert started.status_code == 409, started.text
    refused = started.json()["error"]
    assert refused["code"] == "PLAN_INVALID" and "Refinement-only local search" in refused["cause"]
