"""Seeds: the draft's conformer and selection seeds reach the run as written (cluster B4 of the December 2026 review; F064, F065)."""

import random
import threading

import pytest

from ligandry.engines import Ligand
from ligandry.plan import planner
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, compute_plan, resolve_molecules
from ligandry.runner import Campaign
from test_plan import FakePdbqt, client, draft_doc, home, plan_of, supplied  # noqa: F401  (home and client are fixtures)


# ---- F065: 0 is a seed like any other -------------------------------------------------------------------------------------------
def test_a_conformer_seed_of_zero_is_the_seed_the_run_prepares_with(home, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), ("fakepdbqt",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    doc["molecules"].update(shape="rebuild_all", shape_seed=0)
    plan, _, private = compute_plan(Draft(**doc), PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()}))
    assert private["seed"] == 0 and plan.molecules.shape_seed == 0
    assert planner.run_config(plan.model_dump(), private, doc)["conformer_seed"] == 0                 # it was 42 here: not the seed that was audited


def test_the_conformer_seed_falls_back_only_when_nothing_is_set():
    plan_doc = {"plan_id": "p", "molecules": {"shape_seed": 31415}, "engines": []}
    assert planner.run_config(plan_doc, {"seed": 0})["conformer_seed"] == 0
    assert planner.run_config({**plan_doc, "molecules": {"shape_seed": 0}}, {})["conformer_seed"] == 0
    assert planner.run_config(plan_doc, {})["conformer_seed"] == 31415
    assert planner.run_config({"plan_id": "p", "engines": []}, {})["conformer_seed"] == 42
    assert planner.conformer_seed_of(None, None) == 42 and planner.conformer_seed_of(None, 0) == 0 and planner.conformer_seed_of(0, 5) == 0


def test_a_seed_of_zero_reaches_the_launch_of_a_screen(client, tmp_path, monkeypatch):
    from ligandry.api.runs import RunIn, _config_from_plan
    from ligandry.api.plan import plans

    captured, done = {}, threading.Event()

    def fake_run(self):
        captured["seed"] = self.conformer_seed
        done.set()

    monkeypatch.setattr(Campaign, "run", fake_run)
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 3}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    doc["molecules"].update(shape="rebuild_all", shape_seed=0)
    plan = plan_of(client, doc)
    config = _config_from_plan(plan, plans().private(plan["plan_id"]), [], RunIn(plan_id=plan["plan_id"]))
    assert config["conformer_seed"] == 0
    assert client.post("/api/runs", json={"plan_id": plan["plan_id"]}).status_code == 201
    assert done.wait(20) and captured["seed"] == 0


def test_a_random_selection_with_seed_zero_is_drawn_with_seed_zero(home, tmp_path):
    names = [f"m{i:02d}" for i in range(20)]
    doc = draft_doc(tmp_path, [{"name": n, "smiles": "CCO"} for n in names], ("fakepdbqt",))
    drawn = {seed: sorted(random.Random(seed).sample(sorted(names), 3)) for seed in (0, 7)}
    assert drawn[0] != drawn[7]                                                                        # the two seeds draw different molecules from these
    ligands_in = [Ligand(n, "CCO") for n in names]

    def chosen(seed):
        doc["molecules"]["selection"] = {"kind": "random", "n": 3, "seed": seed}
        ctx = PlanContext(prefix=home, data_dir=home, engines={"fakepdbqt": FakePdbqt()}, load_library=lambda _: (list(ligands_in), "sha", "set"))
        doc["molecules"]["library_id"] = "0123456789ab"
        doc["molecules"].pop("ligands", None)
        ligands, *_ = resolve_molecules(Draft(**doc), ctx)
        return [l.name for l in ligands]

    def expected(seed):
        return sorted(l.name for l in random.Random(seed).sample(ligands_in, 3))

    assert chosen(0) == expected(0) and chosen(0) != chosen(7)
    assert chosen(None) == expected(7)                                                                # no seed at all: the default
